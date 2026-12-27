// Installed alongside update-local-reader.mjs on the Windows reader host.
// Chromium owns a separate profile. Never start, attach to or copy desktop Chrome.
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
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

// The browser is disposable and unpaired. Its packaged content scripts can
// render public courses, but it has no credentials for any production API.
export async function renderCourse(job, directory = reader, expectedOrigin = origin) {
  const { chromium } = createRequire(root + "/package.json")("playwright");
  const context = await chromium.launchPersistentContext("", backgroundOptions(process.env, directory));
  try {
    const worker = context.serviceWorkers()[0] ??
      await context.waitForEvent("serviceworker", {timeout: 8000});
    if (worker.url() !== expectedOrigin + "/background.js") throw Error("Unexpected extension");
    return await worker.evaluate(input => globalThis.readIsolatedCourse(input), job);
  } finally {
    await context.close();
  }
}

function sign(key, data) {
  return createHmac("sha256", key).update(data).digest("hex");
}

export function backgroundServer(key, version, render = renderCourse, extensionOrigin = origin) {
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
      if (ready === true) return send({version: version()});
      const until = Math.min(Date.parse(job.leaseExpiresAt), Date.parse(job.expiresAt));
      if (!/^[a-f0-9-]{36}$/.test(job.id) || "leaseToken" in job || "deviceToken" in job ||
          !(until > now && until <= now + 300000)) return reject();
      let read = reads.get(job.id);
      if (!read) {
        if ([...reads.values()].filter(entry => !entry.settled).length >= 2) return reject();
        version(); // Recheck enrolled files before launching each new browser.
        read = { until, json: JSON.stringify(job), settled: false };
        reads.set(job.id, read);
        read.result = Promise.resolve().then(() => render(job))
          .then(result => ({id: job.id, result}), () => ({id: job.id, failed: true}))
          .finally(() => { read.settled = true; });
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

if (process.argv[1] === fileURLToPath(import.meta.url)) run();
