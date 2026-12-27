import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { newerReaderAvailable, validateRelease } from "./update-local-reader.mjs";

test("an enrolled local reader waits for a newer release without downgrading", () => {
  assert.equal(newerReaderAvailable("1.13.53", "1.13.52"), false);
  assert.equal(newerReaderAvailable("1.13.53", "1.13.53"), false);
  assert.equal(newerReaderAvailable("1.13.53", "1.13.54"), true);
  assert.equal(newerReaderAvailable("1.13.9", "1.13.10"), true);
  assert.throws(() => newerReaderAvailable("1.13.53", "invalid"));
});

test("only the three approved public sheets can be added",()=>{
  const next=JSON.parse(readFileSync("tools/local-chrome-reader/manifest.json","utf8"));
  next.version="1.13.31";
  const base=structuredClone(next);
  base.version="1.13.30";
  base.host_permissions.splice(-3);
  base.content_scripts.pop();
  assert.throws(()=>validateRelease(base,next,next.version));
  validateRelease(base,next,next.version,"public-sheets");
  next.host_permissions.push("https://*.example.com/*");
  assert.throws(()=>validateRelease(base,next,next.version,"public-sheets"));
});

test("the one-time site approval accepts only the exact Noteefy change",()=>{
  const next=JSON.parse(readFileSync("tools/local-chrome-reader/manifest.json","utf8"));
  next.version="1.13.28";
  next.host_permissions.splice(-3);
  next.content_scripts.pop();
  const base=structuredClone(next);
  base.version="1.13.27";
  base.host_permissions=base.host_permissions.filter(h=>!h.includes("noteefy"));
  base.content_scripts=base.content_scripts.filter(s=>!s.js.includes("noteefy-reader.js"));
  assert.throws(()=>validateRelease(base,next,next.version));
  validateRelease(base,next,next.version,true);
  assert.throws(()=>validateRelease(base,{...next,permissions:["cookies"]},next.version,true));
});

test("only a version bump with unchanged permissions and entrypoints is unattended",()=>{
  const base={version:"1.2.3",permissions:["tabs"]};
  const next={...base,version:"1.2.10"};
  validateRelease(base,next,next.version);
  assert.throws(()=>validateRelease(next,base,base.version));
  assert.throws(()=>validateRelease(base,{...next,permissions:["cookies"]},next.version));
  assert.throws(()=>validateRelease(base,next,"1.2.11"));
});

test("drains both slots and durable and in-flight results before one idle reload", async()=>{
  const source=readFileSync("tools/local-chrome-reader/background.js","utf8");
  const logic=source.slice(source.indexOf("async function updateWhenIdle"),source.indexOf("async function poll()"));
  const pendingResultSubmissions=new Map();
  let installed="1.2.3", sent=0, reloads=0, jobs={};
  const request={version:"1.2.4",nonce:"a".repeat(48),until:Date.now()+120000};
  const check=runInNewContext(logic+"\nupdateWhenIdle",{
    pendingResultSubmissions,readPendingJobsSnapshot:async()=>jobs,AbortSignal,
    chrome:{runtime:{getURL:f=>f,getManifest:()=>({version:"1.2.3"}),reload:()=>reloads++}},
    fetch:async (file,opts)=>{
      if(opts.method==="POST"){
        assert.equal(opts.body,request.nonce);
        assert.equal(opts.credentials,"omit");
        sent++;installed=request.version;
        if(sent===2) throw Error("Lost installer reply");
      }
      return {json:async()=>file==="manifest.json"?{version:installed}:request};
    }
  });
  assert.equal(await check({1:{},2:{}}),true);
  assert.equal(await check({1:{result:{}}}),true);
  pendingResultSubmissions.set("job",{});
  assert.equal(await check({}),true);
  assert.equal(sent,0);
  pendingResultSubmissions.clear();
  request.until=Date.now()-1;
  assert.equal(await check({}),false);
  assert.equal(sent,0);
  request.until=Date.now()+120000;
  assert.equal(await check({}),true);
  assert.equal(sent,1);
  assert.equal(reloads,1);
  // A timed-out reply after installation must still respect work that
  // appeared during the handshake and finish on the next idle poll.
  installed="1.2.3";
  jobs={2:{result:{}}};
  assert.equal(await check({}),true);
  assert.equal(reloads,1);
  jobs={};
  assert.equal(await check({}),true);
  assert.equal(sent,2);
  assert.equal(reloads,2);
});
