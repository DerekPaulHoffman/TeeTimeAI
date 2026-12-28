// Installed alongside update-local-reader.mjs on the Windows reader host.
// Chromium owns a separate profile. Never start, attach to or copy desktop Chrome.
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { execFile, fork } from "node:child_process";
import { lstatSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

const extensionId = "haiifpkpedmfbjdakfaanockdnebbpjn";
const origin = "chrome-extension://" + extensionId;
const root = "C:/dev/TeeTimeAI";
const reader = join(root, "tools/local-chrome-reader");
const readJson = file => JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));

export function checkEnrollment(directory, enrolled) {
  const names = Object.keys(enrolled);
  if (!names.includes("manifest.json") || !names.includes("background.js")) {
    throw Error("Missing enrollment");
  }
  for (const name of names) {
    if (!/^[a-z-]+\.(js|json|html)$/.test(name)) throw Error("Invalid file");
    const path = join(directory, name);
    if (!lstatSync(path).isFile()) throw Error("Invalid file");
    const content = readFileSync(path, "utf8").replaceAll("\r\n", "\n");
    if (createHash("sha256").update(content).digest("hex") !== enrolled[name]) {
      throw Error("Reader files changed");
    }
  }
  const manifest = readJson(join(directory, "manifest.json"));
  const scripts = manifest.content_scripts.flatMap(entry => entry.js);
  if (manifest.background.service_worker !== "background.js" ||
      manifest.options_page !== "options.html" ||
      ![...scripts, "options.html", "options.js"].every(name => names.includes(name))) {
    throw Error("Reader package incomplete");
  }
  return manifest.version;
}

export function backgroundOptions(env, directory = reader) {
  // The extension needs the full Chromium build, not the headless shell.
  return {
    channel: "chromium",
    headless: true,
    chromiumSandbox: true,
    acceptDownloads: false,
    ignoreDefaultArgs: ["--disable-extensions"],
    args: ["--disable-extensions-except=" + directory, "--load-extension=" + directory],
    env: Object.fromEntries(Object.entries(env).filter(([key]) =>
      /^(systemroot|windir|temp|tmp|path|programfiles|userprofile|appdata|localappdata|comspec)$/i.test(key))),
  };
}

// This one public directory feeds several courses. HTTP errors can leave
// Chrome without a content script. Report only the main document status,
// never the response body, headers, redirect target or any browsing data.
export async function readWithDirectoryDeadline(context, job, read, timeout = 32000) {
  const url = "https://parks.omaha.gov/golf-course/";
  if (job.purpose !== "OUTDOOR_DIRECTORY" || job.directory !== "omaha" ||
      job.courseKey !== "directory:omaha" || job.bookingUrl !== url) return read();
  let timer, listener;
  const failure = new Promise(resolve => {
    const finish = readFailure => resolve({
      purpose: "OUTDOOR_DIRECTORY", directory: "omaha", jobId: job.id, readerVersion: "directory-v1",
      observedAt: new Date().toISOString(), paused: false, entries: [], readFailure
    });
    listener = response => {
      try {
        if (response.status() !== 403 || response.url() !== url) return;
        const req = response.request();
        if (req.method() === "GET" && req.isNavigationRequest() && !req.redirectedFrom() &&
            req.resourceType() === "document" && req.frame().parentFrame() === null) finish("HTTP_403");
      } catch { /* A detached document cannot attest to the directory. */ }
    };
    context.on("response", listener);
    timer = setTimeout(() => finish("NO_RESULT"), timeout);
  });
  try { return await Promise.race([failure, read()]); }
  finally {
    clearTimeout(timer);
    context.off("response", listener);
  }
}

// The browser is disposable and unpaired. Its packaged content scripts can
// render public courses, but it has no credentials for any production API.
export async function renderCourse(job, directory = reader, expectedOrigin = origin) {
  const { chromium } = createRequire(root + "/package.json")("playwright");
  const context = await chromium.launchPersistentContext("", backgroundOptions(process.env, directory));
  try {
    const worker = context.serviceWorkers()[0] ??
      await context.waitForEvent("serviceworker", {timeout: 8000});
    if (worker.url() !== expectedOrigin + "/background.js") throw Error("Unexpected extension");
    return await readWithDirectoryDeadline(context, job, () =>
      worker.evaluate(input => globalThis.readIsolatedCourse(input), job));
  } finally {
    await context.close();
  }
}

function sign(key, data) {
  return createHmac("sha256", key).update(data).digest("hex");
}

// One disposable process owns one browser. Its IPC message contains only the
// public observation. A stuck launch, evaluation or close cannot outlive the
// lease or occupy a second slot while its process tree is draining.
function renderInChild(job, signal) {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const child = fork(fileURLToPath(import.meta.url), ["--render"], {
      execArgv: [], windowsHide: true, stdio: ["ignore", "ignore", "ignore", "ipc"],
      env: backgroundOptions(process.env).env,
    });
    let reply;
    const stop = () => {
      if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
      // Only the private child created above and its disposable Chromium.
      // Never address a browser by name, desktop session or a supplied PID.
      execFile(join(process.env.SystemRoot, "System32", "taskkill.exe"),
        ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, timeout: 5000 },
        error => { if (error && child.exitCode === null && child.signalCode === null) child.kill(); });
    };
    signal.addEventListener("abort", stop, { once: true });
    child.once("message", message => { reply = message; });
    child.once("error", () => { if (!child.pid) reject(Error("Reader unavailable")); });
    child.once("exit", code => {
      signal.removeEventListener("abort", stop);
      if (!signal.aborted && code === 0 && reply?.result) resolve(reply.result);
      else reject(Error("Reader stopped"));
    });
    child.send(job);
  });
}

export function backgroundServer(key, version, render = renderInChild, extensionOrigin = origin) {
  const reads = new Map();
  const seen = new Map();
  return createServer({ requestTimeout: 5000, headersTimeout: 5000 }, async (req, res) => {
    const reject = () => res.writeHead(403).end();
    if (req.headers.origin !== extensionOrigin || req.url !== "/read" || req.method !== "POST" ||
        !Number.isInteger(Number(req.headers["content-length"])) ||
        Number(req.headers["content-length"]) > 65536) return reject();
    try {
      let text = "";
      for await (const chunk of req) text += chunk;
      const { body, signature } = JSON.parse(text);
      if (typeof body !== "string" || typeof signature !== "string" || !/^[0-9a-f]{64}$/.test(signature) ||
          !timingSafeEqual(Buffer.from(signature), Buffer.from(sign(key, "request\n" + body)))) return reject();
      const { nonce, ready, job } = JSON.parse(body);
      const now = Date.now();
      for (const [id, until] of seen) if (until <= now) seen.delete(id);
      for (const [id, read] of reads) if (read.until <= now && read.settled) reads.delete(id);
      if (!/^[a-f0-9-]{36}$/.test(nonce) || seen.has(nonce)) return reject();
      seen.set(nonce, now + 300000);
      const send = value => {
        const result = JSON.stringify(value);
        res.writeHead(200, {
          "access-control-allow-origin": extensionOrigin, "content-type": "application/json",
          "cache-control": "no-store"
        }).end(JSON.stringify({body: result, signature: sign(key, "response\n" + nonce + "\n" + result)}));
      };
      const active = [...reads.values()].filter(entry => !entry.settled);
      if (ready === true) {
        // Let existing observations rejoin while they are valid, but never
        // claim another job when an expired process still needs cleanup.
        if (active.some(entry => entry.until <= now)) return reject();
        return send({version: version()});
      }
      const until = Math.min(Date.parse(job.leaseExpiresAt), Date.parse(job.expiresAt));
      if (!/^[a-f0-9-]{36}$/.test(job.id) || "leaseToken" in job || "deviceToken" in job ||
          !(until > now && until <= now + 300000)) return reject();
      let read = reads.get(job.id);
      if (!read) {
        if (active.length >= 2) return reject();
        version(); // Recheck enrolled files before launching each new browser.
        read = { until, json: JSON.stringify(job), settled: false };
        reads.set(job.id, read);
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), Math.max(0, until - Date.now()));
        read.result = Promise.resolve().then(() => render(job, controller.signal))
          .then(result => Date.now() < until ? {id: job.id, result} : {id: job.id, failed: true},
            () => ({id: job.id, failed: true}))
          .finally(() => { clearTimeout(timer); read.settled = true; });
      }
      if (read.json !== JSON.stringify(job)) return reject();
      // Complete each response well before Chrome suspends the service worker.
      // A retry with the same observation ID rejoins the same in-flight read.
      return send(await Promise.race([read.result, delay(12000, {pending: true}, {ref: false})]));
    } catch { return reject(); }
  });
}

function run() {
  if (process.platform !== "win32" || process.argv.length !== 2) throw Error("Invalid host");
  const key = randomBytes(32).toString("hex");
  const enrolled = new URL("./installed-reader.json", import.meta.url);
  const version = () => checkEnrollment(reader, readJson(enrolled));
  version();
  const server = backgroundServer(key, version);
  server.listen(4318, "127.0.0.1", () => {
    const marker = join(reader, "background-reader.json");
    const temp = marker + "." + randomBytes(8).toString("hex") + ".tmp";
    writeFileSync(temp, JSON.stringify({ key }), {flag: "wx"});
    renameSync(temp, marker);
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv[2] === "--render" && process.send && process.platform === "win32") {
    process.once("message", async job => {
      try {
        const result = await renderCourse(job);
        process.send({result}, error => process.exit(error ? 1 : 0));
      } catch { process.exit(1); }
    });
  } else run();
}
