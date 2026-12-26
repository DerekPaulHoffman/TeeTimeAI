import { createHash, randomUUID } from "node:crypto";
import { spawn, execFileSync } from "node:child_process";
import { appendFileSync, closeSync, openSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { COURSE_SUPPORT_WORKER_MODEL, courseSupportWorkerRuntimeEnvironment, resolveCourseSupportWorkerRuntime } from "./course-support-worker-runtime.mjs";
import { courseBrowserTool, createCourseBrowserBridge } from "./course-support-browser-bridge.mjs";
import { resolveAstraClient } from "./course-model-client.mjs";

export const WORKER_PERMISSION_PROFILE = ":danger-full-access";
export const WORKER_RPC_TIMEOUT_MS = 40_000;
export const WORKER_TURN_TIMEOUT_MS = 24 * 60 * 60_000;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const VERIFIED_WORKER_CLI_VERSIONS = new Set(["codex-cli 0.160.0", "codex-cli 0.160.1"]);

function failure(code) { return Object.assign(new Error(code), { code }); }
function safeIoCode(error) {
  return ["EACCES", "EBUSY", "EPERM", "ENOENT", "ENOSPC", "EIO"].includes(error?.code) ? error.code : undefined;
}
export function retainPrimaryFailure(primary, secondary, field = "diagnosticWriteFailureCode") {
  try { if (primary && typeof primary === "object") primary[field] = safeIoCode(secondary) ?? "UNCLASSIFIED"; }
  catch { /* A diagnostic cannot replace the original failure. */ }
  return primary;
}
function absoluteFile(path) {
  if (typeof path !== "string" || !isAbsolute(path) || !statSync(path).isFile()) throw failure("ABSOLUTE_FILE_REQUIRED");
  return realpathSync(path);
}
function samePath(a, b) {
  const normalize = (path) => process.platform === "win32" ? resolve(path).toLowerCase() : resolve(path);
  return normalize(a) === normalize(b);
}
export function privateWrite(path, value, exclusive = false, dependencies = {}) {
  const text = `${JSON.stringify(value, null, 2)}\n`;
  if (exclusive) return writeFileSync(path, text, { flag: "wx", mode: 0o600 });
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`;
  writeFileSync(temporary, text, { flag: "wx", mode: 0o600 });
  const replace = dependencies.rename ?? renameSync;
  const sleep = dependencies.sleep ?? ((ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms));
  const platform = dependencies.platform ?? process.platform;
  try {
    for (let attempt = 0; attempt < 4; attempt += 1) {
      try { replace(temporary, path); return; }
      catch (error) {
        if (platform !== "win32" || !["EACCES", "EBUSY", "EPERM"].includes(error.code) || attempt === 3) throw error;
        sleep(10 * (attempt + 1));
      }
    }
  } catch (error) {
    try { (dependencies.remove ?? unlinkSync)(temporary); }
    catch (cleanupError) { retainPrimaryFailure(error, cleanupError, "cleanupCauseCode"); }
    throw error;
  }
}

export function assertFullAccessAcknowledgement(result, cwd) {
  if (result?.approvalPolicy !== "never" || result?.sandbox?.type !== "dangerFullAccess" ||
      result?.activePermissionProfile?.id !== WORKER_PERMISSION_PROFILE ||
      !samePath(result.cwd ?? "", cwd)) throw failure("FULL_ACCESS_NOT_ACKNOWLEDGED");
  return result;
}

async function requireChatGptSignIn(client) {
  const account = await client.request("account/read", { refreshToken: false });
  if (account?.account?.type !== "chatgpt") throw failure("EXISTING_CHATGPT_SIGN_IN_REQUIRED");
}
function requireWorkerModelAcknowledgement(result) {
  if (result?.model !== COURSE_SUPPORT_WORKER_MODEL) throw failure("WORKER_MODEL_NOT_ACKNOWLEDGED");
}

export function assertUnusedWorkerThread(thread, expectedId, historyMode) {
  if (!thread || thread.id !== expectedId || !UUID.test(thread.id) || thread.ephemeral !== false ||
      thread.historyMode !== historyMode || !Array.isArray(thread.turns) || thread.turns.length !== 0 ||
      (thread.status?.type !== "idle" && thread.status?.type !== "notLoaded")) {
    throw failure("PREPARED_THREAD_IS_NOT_UNUSED");
  }
}

export function assertOwnedWorkerCheckout(cwd, root = ROOT, git = execFileSync, { allowDetached = false, boundDesktop = null } = {}) {
  if (!isAbsolute(cwd)) throw failure("ABSOLUTE_WORKER_CHECKOUT_REQUIRED");
  const read = (checkout, args) => git("git", args, {
    cwd: checkout, encoding: "utf8", windowsHide: true, timeout: WORKER_RPC_TIMEOUT_MS,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
  }).trim();
  const canonical = realpathSync(cwd);
  const top = read(canonical, ["rev-parse", "--show-toplevel"]);
  const branch = read(canonical, ["branch", "--show-current"]);
  const baseSha = read(canonical, ["rev-parse", "HEAD"]);
  const currentMain = read(canonical, ["rev-parse", "origin/main"]);
  const common = realpathSync(resolve(canonical, read(canonical, ["rev-parse", "--git-common-dir"])));
  const rootCommon = realpathSync(resolve(root, read(root, ["rev-parse", "--git-common-dir"])));
  const gitDir = realpathSync(read(canonical, ["rev-parse", "--absolute-git-dir"]));
  // Only the post-bind Desktop handoff supplies this receipt, after checking
  // its prepared child. Never switch the worker to the newer shared ref.
  const acceptsBoundBase = () => {
    const receipt = boundDesktop;
    if (allowDetached || receipt?.schemaVersion !== 1 || receipt.mode !== "OUTDOOR" ||
        receipt.executionMode !== "DESKTOP" || receipt.status !== "DESKTOP_READY" ||
        !UUID.test(receipt.childThreadId ?? "") || !UUID.test(receipt.parentThreadId ?? "") ||
        receipt.childThreadId === receipt.parentThreadId || samePath(canonical, root) ||
        !/^course-assignment-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(receipt.assignmentRef ?? "") ||
        branch !== `automation/course-support-${receipt.assignmentRef.slice("course-assignment-".length)}` ||
        receipt.workerBranch !== branch || receipt.baseSha !== baseSha || !/^[a-f0-9]{40}$/.test(currentMain) ||
        !isAbsolute(receipt.workerCheckout ?? "") || !samePath(receipt.workerCheckout, canonical) ||
        !isAbsolute(receipt.selectedCheckout ?? "") || !samePath(receipt.selectedCheckout, root)) return false;
    try {
      return read(canonical, ["merge-base", "--is-ancestor", baseSha, currentMain]) === "" &&
        read(canonical, ["rev-parse", "HEAD"]) === baseSha && read(canonical, ["branch", "--show-current"]) === branch &&
        read(canonical, ["rev-parse", "origin/main"]) === currentMain && read(canonical, ["status", "--porcelain"]) === "";
    }
    catch { return false; }
  };
  if (!samePath(canonical, top) || !samePath(common, rootCommon) || samePath(common, gitDir) ||
      (!/^automation\/course-support-[a-z0-9][a-z0-9-]*$/.test(branch) && !(allowDetached && branch === "")) || !/^[a-f0-9]{40}$/i.test(baseSha) ||
      read(canonical, ["status", "--porcelain"]) || (baseSha !== currentMain && !acceptsBoundBase())) {
    throw failure("OWNED_CLEAN_LINKED_WORKTREE_REQUIRED");
  }
  return { cwd: canonical, branch, baseSha };
}

/** Name only a clean detached managed checkout; never rename or adopt an
 * existing task branch. The assignment supplies a deterministic unique name. */
export function prepareCourseSupportWorkerBranch(cwd, root, assignmentRef, git = execFileSync) {
  if (!/^course-assignment-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(assignmentRef ?? "")) throw failure("RESERVED_ASSIGNMENT_REQUIRED");
  const before = assertOwnedWorkerCheckout(cwd, root, git, { allowDetached: true });
  if (before.branch) throw failure("DETACHED_WORKER_CHECKOUT_REQUIRED");
  const branch = `automation/course-support-${assignmentRef.slice("course-assignment-".length)}`;
  git("git", ["switch", "-c", branch], { cwd: before.cwd, encoding: "utf8", windowsHide: true, timeout: WORKER_RPC_TIMEOUT_MS });
  const owned = assertOwnedWorkerCheckout(cwd, root, git);
  if (owned.branch !== branch || owned.baseSha !== before.baseSha) throw failure("WORKER_BRANCH_PREPARATION_CHANGED");
  return owned;
}

export function readWorkerCliVersion(cliPath, execute = execFileSync) {
  const version = execute(absoluteFile(cliPath), ["--version"], {
    encoding: "utf8", windowsHide: true, timeout: WORKER_RPC_TIMEOUT_MS,
  }).trim();
  if (!VERIFIED_WORKER_CLI_VERSIONS.has(version)) throw failure("UNVERIFIED_CODEX_CLI_VERSION");
  return version;
}

export function isApprovalRequest(message) {
  return typeof message?.method === "string" &&
    /requestApproval|execCommandApproval|applyPatchApproval|mcpServer\/elicitation\/request/.test(message.method);
}

export function courseSupportWorkerAppServerEnvironment(cwd, environment = process.env, runtime = resolveCourseSupportWorkerRuntime({ environment })) {
  const result = courseSupportWorkerRuntimeEnvironment(runtime, cwd, environment);
  // Codex reads its normal auth/config from these home locations. Product keys
  // remain absent; explicit production wrappers obtain them only after bootstrap.
  for (const key of ["CODEX_HOME", "HOME", "HOMEDRIVE", "HOMEPATH", "USER", "LOGNAME", "LANG", "LC_ALL", "TZ"]) {
    if (typeof environment[key] === "string") result[key] = environment[key];
  }
  // The server supplies each worker's actual native identity itself.
  delete result.CODEX_THREAD_ID;
  // This setting belongs only to Vercel invocations, not Codex or its strict
  // read-only observer. Production/setup helpers reconstruct it when needed.
  delete result.VERCEL_CLI_USE_NATIVE_BINARY;
  return result;
}

export function createWorkerAppServer({ cliPath, cwd, eventPath, stderrPath, onMessage = () => {}, onFailure = () => {}, onToolCall, spawnProcess = spawn, timeoutMs = WORKER_RPC_TIMEOUT_MS, environment = courseSupportWorkerAppServerEnvironment(cwd) }) {
  const child = spawnProcess(cliPath, ["app-server", "--stdio"], {
    cwd, env: environment, windowsHide: true, shell: false, stdio: ["pipe", "pipe", "pipe"],
  });
  const pending = new Map();
  let sequence = 0;
  let stopped = false;
  let closing = false;
  let terminalError = null;
  const rejectPending = (error) => {
    for (const request of pending.values()) { clearTimeout(request.timer); request.reject(error); }
    pending.clear();
  };
  const fail = (error) => {
    terminalError ??= error;
    rejectPending(terminalError);
    if (!closing) onFailure(terminalError);
  };
  child.on("error", () => fail(failure("APP_SERVER_PROCESS_FAILED")));
  child.on("close", () => { stopped = true; fail(failure("APP_SERVER_CLOSED")); });
  child.stdin.on("error", () => fail(failure("APP_SERVER_INPUT_FAILED")));
  child.stderr.on("data", (chunk) => {
    try { appendFileSync(stderrPath, chunk, { mode: 0o600 }); }
    catch (error) { fail(Object.assign(failure("PRIVATE_EVENT_LOG_FAILED"), { causeCode: safeIoCode(error) })); }
  });
  const reader = createInterface({ input: child.stdout });
  reader.on("line", (line) => {
    let message;
    try { message = JSON.parse(line); }
    catch { fail(failure("INVALID_APP_SERVER_MESSAGE")); return; }
    if (!message || typeof message !== "object" || Array.isArray(message)) {
      fail(failure("INVALID_APP_SERVER_MESSAGE")); return;
    }
    try { appendFileSync(eventPath, `${JSON.stringify(message)}\n`, { mode: 0o600 }); }
    catch (error) { fail(Object.assign(failure("PRIVATE_EVENT_LOG_FAILED"), { causeCode: safeIoCode(error) })); return; }
    try { onMessage(message); }
    catch (error) { fail(error?.code === "WORKER_RECEIPT_WRITE_FAILED" ? error : failure("APP_SERVER_EVENT_HANDLER_FAILED")); return; }
    if (isApprovalRequest(message)) { fail(failure("UNEXPECTED_APPROVAL_REQUEST")); return; }
    if (message.method == null && pending.has(message.id)) {
      const request = pending.get(message.id);
      pending.delete(message.id); clearTimeout(request.timer);
      if (message.error) request.reject(Object.assign(failure("APP_SERVER_RPC_REJECTED"), { rpcCode: message.error.code }));
      else request.resolve(message.result);
    } else if (message.method === "item/tool/call" && message.id != null && onToolCall) {
      Promise.resolve(onToolCall(message.params)).then(result => {
        if (!stopped) child.stdin.write(`${JSON.stringify({ id: message.id, result })}\n`);
      }).catch(() => fail(failure("WORKER_BROWSER_TOOL_FAILED")));
    } else if (message.method && message.id != null && !isApprovalRequest(message)) {
      child.stdin.write(`${JSON.stringify({ id: message.id, error: { code: -32601, message: "This worker launcher does not implement client-side tools." } })}\n`);
    }
  });
  return {
    pid: child.pid,
    notify(method, params) {
      if (terminalError) throw terminalError;
      child.stdin.write(`${JSON.stringify({ method, params })}\n`);
    },
    request(method, params) {
      if (stopped) return Promise.reject(failure("APP_SERVER_CLOSED"));
      if (terminalError && method !== "turn/interrupt") return Promise.reject(terminalError);
      const id = ++sequence;
      return new Promise((resolveRequest, reject) => {
        const timer = setTimeout(() => { pending.delete(id); reject(failure("APP_SERVER_RPC_TIMEOUT")); }, timeoutMs);
        pending.set(id, { resolve: resolveRequest, reject, timer });
        child.stdin.write(`${JSON.stringify({ id, method, params })}\n`);
      });
    },
    async close() {
      closing = true;
      reader.close(); child.stdin.end();
      if (!stopped) await new Promise((resolveClose) => {
        const timer = setTimeout(() => { child.kill(); resolveClose(); }, 3_000);
        child.once("close", () => { clearTimeout(timer); resolveClose(); });
      });
    },
  };
}

async function initialize(client, cwd) {
  await client.request("initialize", {
    clientInfo: { name: "course_support_worker_launcher", version: "1.0" },
    capabilities: { experimentalApi: true },
  });
  client.notify("initialized", {});
  const profiles = await client.request("permissionProfile/list", { cwd });
  if (!profiles?.data?.some((profile) => profile.id === WORKER_PERMISSION_PROFILE && profile.allowed === true)) {
    throw failure("FULL_ACCESS_PROFILE_NOT_ALLOWED");
  }
}

async function readUnusedThread(client, receipt) {
  const read = await client.request("thread/read", { threadId: receipt.threadId, includeTurns: false });
  assertUnusedWorkerThread(read.thread, receipt.threadId, receipt.historyMode);
  const page = await client.request("thread/turns/list", { threadId: receipt.threadId, limit: 1, itemsView: "notLoaded" });
  if (!Array.isArray(page?.data) || page.data.length !== 0 || page.nextCursor != null) {
    throw failure("PREPARED_THREAD_IS_NOT_UNUSED");
  }
}

export async function prepareCourseSupportWorker(options) {
  // Installed 0.160 cannot page a cold empty paginated thread: it reports a
  // missing source rollout. Legacy is the compatibility default and still needs
  // live cold-start verification; explicit paginated attempts never auto-replace.
  const { receiptPath, title, historyMode = "legacy", clientFactory = createWorkerAppServer,
    inspectCheckout = assertOwnedWorkerCheckout, inspectCli = readWorkerCliVersion,
    writeReceipt = privateWrite } = options;
  if (typeof receiptPath !== "string" || !isAbsolute(receiptPath) || !["legacy", "paginated"].includes(historyMode)) throw failure("INVALID_PREPARE_OPTIONS");
  const cliPath = absoluteFile(options.cliPath);
  const checkout = inspectCheckout(options.cwd);
  const cliVersion = inspectCli(cliPath);
  const receipt = {
    schemaVersion: 1, status: "PREPARING", threadId: null, ...checkout, cliPath, cliVersion,
    historyMode, eventPath: `${receiptPath}.events.private.jsonl`, stderrPath: `${receiptPath}.stderr.private.log`,
    createdAt: new Date().toISOString(), launcherPid: process.pid, nativeCreationPossible: false,
    approvalRequests: 0, nativeIdentityVerified: false,
  };
  writeReceipt(receiptPath, receipt, true);
  let client;
  let approvalSeen = false;
  let transportFailure = null;
  try {
    client = clientFactory({ ...receipt, onFailure(error) { transportFailure = error; }, onMessage(message) {
      if (isApprovalRequest(message)) { approvalSeen = true; receipt.approvalRequests += 1; }
    } });
    receipt.serverPid = client.pid; writeReceipt(receiptPath, receipt);
    await initialize(client, checkout.cwd);
    await requireChatGptSignIn(client);
    if (transportFailure) throw transportFailure;
    if (approvalSeen) throw failure("UNEXPECTED_APPROVAL_REQUEST");
    receipt.status = "CREATING"; receipt.nativeCreationPossible = true; writeReceipt(receiptPath, receipt);
    const started = await client.request("thread/start", {
      model: COURSE_SUPPORT_WORKER_MODEL, cwd: checkout.cwd, ephemeral: false, historyMode, approvalPolicy: "never",
      permissions: WORKER_PERMISSION_PROFILE, runtimeWorkspaceRoots: [checkout.cwd],
      threadSource: "agent_created_thread",
      dynamicTools: options.enableResearchBridge === false ? [] : [courseBrowserTool],
    });
    if (UUID.test(started?.thread?.id ?? "")) receipt.threadId = started.thread.id;
    writeReceipt(receiptPath, receipt);
    assertFullAccessAcknowledgement(started, checkout.cwd);
    requireWorkerModelAcknowledgement(started);
    assertUnusedWorkerThread(started.thread, receipt.threadId, historyMode);
    if (transportFailure) throw transportFailure;
    if (approvalSeen) throw failure("UNEXPECTED_APPROVAL_REQUEST");
    if (title) await client.request("thread/name/set", { threadId: receipt.threadId, name: title });
    if (transportFailure) throw transportFailure;
    if (approvalSeen) throw failure("UNEXPECTED_APPROVAL_REQUEST");
    receipt.status = "PREPARED";
    receipt.model = COURSE_SUPPORT_WORKER_MODEL; receipt.authentication = "ChatGPT";
    receipt.approvalPolicy = started.approvalPolicy;
    receipt.sandbox = started.sandbox;
    receipt.activePermissionProfile = started.activePermissionProfile;
    receipt.source = started.thread.source;
    writeReceipt(receiptPath, receipt);
    return { outcome: "prepared", threadId: receipt.threadId, receiptPath };
  } catch (error) {
    receipt.status = receipt.nativeCreationPossible ? "CREATION_UNKNOWN" : "FAILED_BEFORE_CREATION";
    receipt.failureCode = error.code ?? "WORKER_PREPARATION_FAILED";
    if (error.causeCode) receipt.failureCauseCode = error.causeCode;
    try { writeReceipt(receiptPath, receipt); }
    catch (diagnosticError) { retainPrimaryFailure(error, diagnosticError); }
    throw error;
  } finally { await client?.close(); }
}

export function buildWorkerFirstTurnPrompt(prompt, threadId, nodePath) {
  if (!UUID.test(threadId) || !isAbsolute(nodePath) || !prompt.trim()) throw failure("INVALID_FIRST_TURN_INPUT");
  const script = `const actual=process.env.CODEX_THREAD_ID;const expected=${JSON.stringify(threadId)};console.log(JSON.stringify({courseWorkerNativeIdentity:{present:Boolean(actual),matchesExpected:actual===expected}}));if(actual!==expected)process.exitCode=76;`;
  const quote = process.platform === "win32" ? (value) => `'${value.replaceAll("'", "''")}'` : (value) => `'${value.replaceAll("'", "'\\''")}'`;
  const command = `${process.platform === "win32" ? "& " : ""}${quote(nodePath)} -e ${quote(script)}`;
  return `Before any file write, provider operation, or production command, run this exact read-only native identity check as your first shell command:\n${command}\nStop immediately if it exits nonzero or matchesExpected is false. Never assign, replace, or fabricate CODEX_THREAD_ID. Complete every binding and ownership check required by the authorized instructions below before any provider or production operation. Do not send email. Use only ${COURSE_SUPPORT_WORKER_MODEL} through the existing ChatGPT sign-in. This replaces any earlier model selection for this assignment.\n\n${prompt}`;
}

export function hasNativeIdentityProof(message) {
  if (message?.method !== "item/completed" || message.params?.item?.type !== "commandExecution") return null;
  for (const line of (message.params.item.aggregatedOutput ?? "").split(/\r?\n/u)) {
    try {
      const proof = JSON.parse(line).courseWorkerNativeIdentity;
      if (proof) return message.params.item.exitCode === 0 && proof.present === true && proof.matchesExpected === true;
    } catch { /* Other command output is not identity proof. */ }
  }
  return null;
}

export async function runPreparedCourseSupportWorker(options) {
  const { receiptPath, promptPath, clientFactory = createWorkerAppServer,
    inspectCheckout = assertOwnedWorkerCheckout, inspectCli = readWorkerCliVersion,
    turnTimeoutMs = WORKER_TURN_TIMEOUT_MS, nodePath = process.execPath,
    writeReceipt = privateWrite } = options;
  const receipt = JSON.parse(readFileSync(absoluteFile(receiptPath), "utf8"));
  if (receipt.schemaVersion !== 1 || receipt.status !== "PREPARED" || !UUID.test(receipt.threadId ?? "") ||
      receipt.model !== COURSE_SUPPORT_WORKER_MODEL || receipt.authentication !== "ChatGPT" ||
      !["legacy", "paginated"].includes(receipt.historyMode) || receipt.nativeIdentityVerified !== false ||
      receipt.turnId != null || receipt.approvalRequests !== 0) throw failure("UNUSED_PREPARED_RECEIPT_REQUIRED");
  assertFullAccessAcknowledgement(receipt, receipt.cwd);
  const checkout = inspectCheckout(receipt.cwd);
  if (checkout.branch !== receipt.branch || checkout.baseSha !== receipt.baseSha ||
      inspectCli(receipt.cliPath) !== receipt.cliVersion) throw failure("WORKER_RECEIPT_RUNTIME_CHANGED");
  const prompt = readFileSync(absoluteFile(promptPath), "utf8");
  const firstPrompt = buildWorkerFirstTurnPrompt(prompt, receipt.threadId, absoluteFile(nodePath));
  if (Buffer.byteLength(firstPrompt) > 256_000 || !Number.isSafeInteger(turnTimeoutMs) ||
      turnTimeoutMs < 1 || turnTimeoutMs > WORKER_TURN_TIMEOUT_MS) {
    throw failure("INVALID_FIRST_TURN_LIMITS");
  }
  // Preserve the exact preparation CLI and receipt. The model turn needs
  // the same signed Desktop client used for public discovery.
  const turnClient = process.platform === "win32" && clientFactory === createWorkerAppServer ? resolveAstraClient() : null;
  if (turnClient) receipt.turnCliVersion = turnClient.version;
  const marker = openSync(`${receiptPath}.first-turn-started`, "wx", 0o600); closeSync(marker);
  receipt.status = "RUN_PREPARING"; receipt.launcherPid = process.pid;
  receipt.promptSha256 = createHash("sha256").update(prompt).digest("hex");
  writeReceipt(receiptPath, receipt);
  let client;
  let fatal = null;
  let completed = null;
  let wake;
  const completion = new Promise((resolveCompletion) => { wake = resolveCompletion; });
  const interrupt = async () => {
    if (receipt.turnId) await client?.request("turn/interrupt", { threadId: receipt.threadId, turnId: receipt.turnId }).catch(() => {});
  };
  const timer = setTimeout(() => { fatal = failure("WORKER_TURN_TIMEOUT"); wake(); }, turnTimeoutMs);
  const browserBridge = createCourseBrowserBridge({ cwd: receipt.cwd, threadId: receipt.threadId,
    nativeIdentityVerified: () => receipt.nativeIdentityVerified === true && !fatal });
  try {
    client = clientFactory({ ...receipt, cliPath: turnClient?.path ?? receipt.cliPath, onToolCall(params) {
      if (params?.threadId !== receipt.threadId || params?.turnId !== receipt.turnId || params?.tool !== courseBrowserTool.name) {
        return { success: false, contentItems: [{ type: "inputText", text: "Browser call does not match the original native worker." }] };
      }
      return browserBridge.call(params.arguments);
    }, onFailure(error) { fatal ??= error; wake(); }, onMessage(message) {
      let changed = false;
      if (isApprovalRequest(message)) {
        receipt.approvalRequests += 1; fatal = failure("UNEXPECTED_APPROVAL_REQUEST"); wake(); changed = true;
      }
      if (message.method === "model/rerouted" && message.params?.threadId === receipt.threadId) {
        fatal ??= failure("WORKER_MODEL_REROUTED"); wake();
      }
      if (message.method === "turn/started" && message.params?.threadId === receipt.threadId) {
        receipt.turnId = message.params.turn.id; receipt.status = "RUNNING"; changed = true;
      }
      const identity = message.params?.threadId === receipt.threadId && message.params?.turnId === receipt.turnId
        ? hasNativeIdentityProof(message) : null;
      if (identity === true && !receipt.nativeIdentityVerified) { receipt.nativeIdentityVerified = true; changed = true; }
      if (identity === false) { fatal = failure("NATIVE_THREAD_IDENTITY_MISMATCH"); wake(); }
      if (message.method === "turn/completed" && message.params?.threadId === receipt.threadId &&
          message.params?.turn?.id === receipt.turnId) {
        completed = message.params.turn; wake();
      }
      if (changed) {
        try { writeReceipt(receiptPath, receipt); }
        catch (error) { throw Object.assign(failure("WORKER_RECEIPT_WRITE_FAILED"), { causeCode: safeIoCode(error) }); }
      }
    } });
    receipt.serverPid = client.pid; writeReceipt(receiptPath, receipt);
    await initialize(client, receipt.cwd);
    await requireChatGptSignIn(client);
    await readUnusedThread(client, receipt);
    const resumed = await client.request("thread/resume", {
      model: COURSE_SUPPORT_WORKER_MODEL, threadId: receipt.threadId, cwd: receipt.cwd, approvalPolicy: "never",
      permissions: WORKER_PERMISSION_PROFILE, runtimeWorkspaceRoots: [receipt.cwd],
    });
    assertFullAccessAcknowledgement(resumed, receipt.cwd);
    requireWorkerModelAcknowledgement(resumed);
    assertUnusedWorkerThread(resumed.thread, receipt.threadId, receipt.historyMode);
    await readUnusedThread(client, receipt);
    if (fatal) throw fatal;
    receipt.status = "TURN_STARTING"; writeReceipt(receiptPath, receipt);
    const started = await client.request("turn/start", {
      model: COURSE_SUPPORT_WORKER_MODEL, threadId: receipt.threadId, input: [{ type: "text", text: firstPrompt }],
      cwd: receipt.cwd, approvalPolicy: "never", permissions: WORKER_PERMISSION_PROFILE,
      runtimeWorkspaceRoots: [receipt.cwd], turnTrigger: "course_support_assigned_worker",
    });
    if (typeof started?.turn?.id !== "string" || !started.turn.id ||
        (receipt.turnId && receipt.turnId !== started.turn.id)) throw failure("WORKER_TURN_ID_NOT_ACKNOWLEDGED");
    receipt.turnId = started.turn.id; writeReceipt(receiptPath, receipt);
    await completion;
    if (fatal) throw fatal;
    if (!receipt.nativeIdentityVerified) throw failure("NATIVE_THREAD_IDENTITY_NOT_PROVED");
    receipt.status = completed?.status === "completed" ? "COMPLETED" : "TURN_FAILED";
    receipt.turnStatus = completed?.status ?? "unknown";
    receipt.completedAt = new Date().toISOString(); writeReceipt(receiptPath, receipt);
    if (receipt.status !== "COMPLETED") throw failure("WORKER_TURN_DID_NOT_COMPLETE");
    return { outcome: "completed", nativeIdentityVerified: true, approvalRequests: receipt.approvalRequests };
  } catch (error) {
    await interrupt(); receipt.status = "STOPPED"; receipt.failureCode = error.code ?? "WORKER_LAUNCH_FAILED";
    if (error.causeCode) receipt.failureCauseCode = error.causeCode;
    try { writeReceipt(receiptPath, receipt); }
    catch (diagnosticError) { retainPrimaryFailure(error, diagnosticError); }
    throw error;
  } finally { clearTimeout(timer); await browserBridge.close(); await client?.close(); }
}

export function readWorkerLauncherArguments(args) {
  const [command, ...rest] = args;
  if (!["prepare", "run"].includes(command)) throw failure("USE_PREPARE_OR_RUN");
  const values = new Set(command === "prepare" ? ["--codex", "--cwd", "--receipt", "--title", "--history-mode"]
    : ["--receipt", "--prompt-file", "--node", "--turn-timeout-ms"]);
  const options = {};
  for (let index = 0; index < rest.length; index += 2) {
    const key = rest[index]; const value = rest[index + 1];
    if (!values.has(key) || !value || value.startsWith("--") || key in options) throw failure("INVALID_LAUNCHER_ARGUMENTS");
    options[key] = value;
  }
  if (!options["--receipt"] || (command === "prepare" && (!options["--codex"] || !options["--cwd"])) ||
      (command === "run" && !options["--prompt-file"])) throw failure("REQUIRED_LAUNCHER_ARGUMENT_MISSING");
  const timeoutText = options["--turn-timeout-ms"];
  const turnTimeoutMs = timeoutText == null ? undefined : Number(timeoutText);
  if (timeoutText != null && (!/^\d+$/.test(timeoutText) || !Number.isSafeInteger(turnTimeoutMs) ||
      turnTimeoutMs < 1 || turnTimeoutMs > WORKER_TURN_TIMEOUT_MS)) throw failure("INVALID_FIRST_TURN_LIMITS");
  return { command, cliPath: options["--codex"], cwd: options["--cwd"], receiptPath: options["--receipt"],
    title: options["--title"], historyMode: options["--history-mode"], promptPath: options["--prompt-file"], nodePath: options["--node"], turnTimeoutMs };
}

if (process.argv[1] && samePath(fileURLToPath(import.meta.url), process.argv[1])) {
  const main = async () => {
    const options = readWorkerLauncherArguments(process.argv.slice(2));
    const result = options.command === "prepare" ? await prepareCourseSupportWorker(options) : await runPreparedCourseSupportWorker(options);
    process.stdout.write(`${JSON.stringify(result)}\n`);
  };
  main().catch((error) => {
    process.stderr.write(`${error.code ?? "WORKER_LAUNCH_FAILED"}; preserve the receipt and do not create a replacement automatically.\n`);
    process.exitCode = 1;
  });
}
