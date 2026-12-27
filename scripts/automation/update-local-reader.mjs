// Installed as a fixed per-user helper. No backend credentials, npm installs,
// branch changes or remote scripts. Only bounded, existing extension files.
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, renameSync, lstatSync, existsSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";

const repo = "C:/dev/TeeTimeAI";
const prefix = "tools/local-chrome-reader/";
const directory = join(repo, prefix);
const addition="noteefy-reader.js";
const migrate=process.argv[2]==="--approve-noteefy";
const approveSheets=process.argv[2]==="--approve-public-sheets";
const sheetFile="public-sheet-reader.js";
const files = ["background.js","chronogolf-reader.js","content.js","cps-reader.js",
  "ezlinks-reader.js","membersports-reader.js","official-source-content.js",
  "official-source-reader.js","options.html","options.js","prophet-reader.js",
  "teeitup-reader.js","tenfore-reader.js","webtrac-reader.js",addition,sheetFile,"manifest.json"];
const state = fileURLToPath(new URL("./installed-reader.json", import.meta.url));
const marker = join(directory, "update-request.json");
const read = path => readFileSync(path, "utf8");
const hash = text => createHash("sha256").update(text.replaceAll("\r\n","\n")).digest("hex");
const digests = values => Object.fromEntries(files.filter(f=>values[f]!==null).map(f => [f,hash(values[f])]));
const getFiles = fn => Object.fromEntries(files.map(f=>[f,fn(f)]));
const installed = () => getFiles(f=>{
  const path = join(directory,f);
  if (migrate && f===addition && !existsSync(path)) return null;
  if (approveSheets && f===sheetFile && !existsSync(path)) return null;
  if (!lstatSync(path).isFile()) throw Error("Unexpected file type");
  return read(path);
});
function atomic(path, value) {
  const temp = path+"."+randomBytes(8).toString("hex")+".tmp";
  writeFileSync(temp,value,{flag:"wx"});
  try { renameSync(temp,path); } finally { if (existsSync(temp)) unlinkSync(temp); }
}
function git(...args) {
  return execFileSync("git",["-C",repo,...args],{encoding:"utf8",windowsHide:true,
    timeout:25000,env:{...process.env,GIT_TERMINAL_PROMPT:"0",GCM_INTERACTIVE:"Never"}});
}
export function validateRelease(oldManifest, nextManifest, version, approve=false) {
  const {version:before,...original} = oldManifest;
  const {version:after,...next} = nextManifest;
  if(before==="1.13.38" && version==="1.13.39") {
    original.host_permissions=[...["https://parks.omaha.gov/*","https://www.golfnow.com/*"],...original.host_permissions];
    original.content_scripts=[...[{"matches":["https://parks.omaha.gov/golf-course/"],"js":["official-source-content.js"],"run_at":"document_idle"},{"matches":["https://www.golfnow.com/tee-times/facility/15905-lakeside-village-golf-athletic-club/search"],"js":["public-sheet-reader.js","content.js"],"run_at":"document_idle"}],...original.content_scripts];
  }
  if(before==="1.13.37" && version==="1.13.38" &&
      original.host_permissions.includes("https://*.myvscloud.com/*")) {
    original.content_scripts=[{
      matches:["https://nmalbuquerqueweb.myvscloud.com/webtrac/web/splash.html*"],
      js:["official-source-content.js"],run_at:"document_idle"
    },...original.content_scripts];
  }
  if (approve==="public-sheets" && before==="1.13.30" && version==="1.13.31") {
    original.host_permissions=[...original.host_permissions,...["https://valorclubs.com/*","https://www.golfrev.com/*","https://moorheadgolf.activityreg.com/*"]];
    original.content_scripts=[...original.content_scripts,{
      matches:["https://valorclubs.com/A_master/ui/publicteetime/dashboard.aspx*","https://www.golfrev.com/go/tee_times/*","https://moorheadgolf.activityreg.com/teeTimes*"],js:[sheetFile,"content.js"],run_at:"document_idle"
    }];
  }
  if (approve===true && before==="1.13.27" && version==="1.13.28") {
    original.host_permissions=[...original.host_permissions,"https://booking.noteefy.app/*"];
    original.content_scripts=[...original.content_scripts,{
      matches:["https://booking.noteefy.app/e/*"],js:[addition,"content.js"],run_at:"document_idle"
    }];
  }
  if (!isDeepStrictEqual(original,next) || after !== version ||
      !/^\d+\.\d+\.\d+$/.test(after) || after.localeCompare(before,"en",{numeric:true})<=0)
    throw Error("Manual manifest review required");
}
function install(before, after) {
  if (!isDeepStrictEqual(installed(),before)) throw Error("Installed files changed");
  const changed = [];
  try {
    for (const f of files) {
      if (before[f]===null) writeFileSync(join(directory,f),after[f],{flag:"wx"});
      else if (hash(before[f])===hash(after[f])) continue;
      else atomic(join(directory,f),after[f]);
      changed.push(f);
    }
    if (!isDeepStrictEqual(digests(installed()),digests(after))) throw Error("Incomplete install");
    atomic(state,JSON.stringify(digests(after)));
  } catch (error) {
    for (const f of changed.reverse()) {
      if (before[f]===null) unlinkSync(join(directory,f));
      else atomic(join(directory,f),before[f]);
    }
    throw error;
  }
}
async function offer(version, commitInstall) {
  const nonce=randomBytes(24).toString("hex");
  const until=Date.now()+240000;
  await new Promise((resolve,reject)=>{
    const server=createServer({requestTimeout:5000,headersTimeout:5000},async (req,res)=>{
      if (req.method!=="POST" || req.url!=="/reader-idle" ||
          req.headers.origin!=="chrome-extension://haiifpkpedmfbjdakfaanockdnebbpjn" ||
          req.headers["content-length"]!=="48") return res.writeHead(403).end();
      let body="";
      try { for await (const chunk of req) body+=chunk; } catch { return; }
      if (body!==nonce || Date.now()>=until || !server.listening || req.aborted)
        return res.writeHead(403).end();
      server.close();
      try {
        commitInstall();
        res.writeHead(204).end();
        resolve();
      } catch (error) { res.writeHead(409).end(); reject(error); }
    });
    server.once("error",reject);
    server.listen(4317,"127.0.0.1",()=>{
      try { atomic(marker,JSON.stringify({nonce,until,version})); }
      catch (error) { server.close(); reject(error); }
    });
    const timer=setTimeout(()=>{server.close();reject(Error("Reader busy or offline"));},240000);
    timer.unref();
  });
}
export function newerReaderAvailable(current, offered) {
  if (![current, offered].every(v => typeof v === "string" && /^\d+\.\d+\.\d+$/.test(v))) {
    throw Error("Invalid release");
  }
  return offered.localeCompare(current, "en", { numeric: true }) > 0;
}
async function main() {
  const before=installed();
  if (process.argv[2]==="--enroll") {
    writeFileSync(state,JSON.stringify(digests(before)),{flag:"wx"});
    atomic(marker,"{}");
    return;
  }
  if (!isDeepStrictEqual(JSON.parse(read(state)),digests(before))) throw Error("Local changes preserved");
  const response=await fetch("https://teetimespot.com/api/local-reader/release",
    {redirect:"error",signal:AbortSignal.timeout(10000)});
  if (!response.ok) throw Error("Release unavailable");
  const {commit,version}=await response.json();
  const manifest=JSON.parse(before["manifest.json"]);
  // A reviewed local installation can be ahead of the published build.
  // Don't attempt a downgrade or fetch Git for a non-update.
  if (!newerReaderAvailable(manifest.version, version)) return;
  if (!/^[a-f0-9]{40}$/.test(commit) || !/^\d+\.\d+\.\d+$/.test(version)) throw Error("Invalid release");
  const origin="https://github.com/DerekPaulHoffman/TeeTimeAI.git";
  if (git("remote","get-url","origin").trim()!==origin) throw Error("Unexpected repository");
  // Windows Git 2.28 does not support --no-write-fetch-head.
  git("fetch","--no-tags","origin","main");
  if (git("rev-parse","origin/main").trim()!==commit) throw Error("Awaiting production main");
  const after=getFiles(f=>git("show",commit+":"+prefix+f));
  if (migrate && (manifest.version!=="1.13.27" || version!=="1.13.28" || before[addition]!==null))
    throw Error("Unexpected Noteefy migration");
  if (approveSheets && (manifest.version!=="1.13.30" || version!=="1.13.31" || before[sheetFile]!==null))
    throw Error("Unexpected public sheet migration");
  validateRelease(manifest,JSON.parse(after["manifest.json"]),version,approveSheets?"public-sheets":migrate);
  for (const f of files.filter(f=>f.endsWith(".js"))) {
    if (before[f]===null || hash(before[f])!==hash(after[f]))
      execFileSync(process.execPath,["--check"],{input:after[f],windowsHide:true,timeout:5000});
  }
  await offer(version,()=>install(before,after));
  console.log("Installed reader",version);
}
if (process.argv[1]===fileURLToPath(import.meta.url)) {
  main().catch(error=>{ console.error(error.message.split("\n")[0]); process.exitCode=1; });
}
