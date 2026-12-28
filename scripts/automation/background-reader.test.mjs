import assert from "node:assert/strict";
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { EventEmitter, once } from "node:events";
import { backgroundOptions, backgroundServer, checkEnrollment, readWithDirectoryDeadline } from "./background-reader.mjs";

const omahaJob = {purpose:"OUTDOOR_DIRECTORY",directory:"omaha",courseKey:"directory:omaha",
  id:"temporary-id",bookingUrl:"https://parks.omaha.gov/golf-course/"};
test("only a 403 on the exact top-level city document can report a denied read",async()=>{
  const context=new EventEmitter();
  const doc={method:()=>"GET",isNavigationRequest:()=>true,redirectedFrom:()=>null,
    resourceType:()=>"document",frame:()=>({parentFrame:()=>null})};
  const response={status:()=>403,url:()=>omahaJob.bookingUrl,request:()=>doc};
  const send=patch=>context.emit("response",{...response,...patch});
  const missed=await readWithDirectoryDeadline(context,omahaJob,()=>{
    for(const patch of [{url:()=>omahaJob.bookingUrl+"?token=bad"},{status:()=>200},
      {request:()=>({...doc,redirectedFrom:()=>({})})},{request:()=>({...doc,frame:()=>({parentFrame:()=>({})})})},
      {request:()=>({...doc,isNavigationRequest:()=>false})},{request:()=>{throw Error("detached");}}]) send(patch);
    return new Promise(()=>{});
  },10);
  assert.equal(missed.readFailure,"NO_RESULT");
  const result=await readWithDirectoryDeadline(context,omahaJob,()=>{
    send({}); return new Promise(()=>{});
  });
  assert.deepEqual(result,{purpose:"OUTDOOR_DIRECTORY",directory:"omaha",jobId:"temporary-id",
    observedAt:result.observedAt,readerVersion:"directory-v1",paused:false,entries:[],readFailure:"HTTP_403"});
  assert.equal(context.listenerCount("response"),0);
});

test("successful reads and unrelated jobs retain their own results and deadlines",async()=>{
  const context=new EventEmitter();
  const result={paused:true};
  assert.equal(await readWithDirectoryDeadline(context,omahaJob,async()=>result),result);
  for(const patch of [{directory:"other"},{courseKey:"other"},{purpose:"ALERT_CHECK"},{bookingUrl:"https://example.org/"}])
    assert.equal(await readWithDirectoryDeadline(context,{...omahaJob,...patch},async()=>{
      assert.equal(context.listenerCount("response"),0); return result;
    }),result);
  await assert.rejects(readWithDirectoryDeadline(context,omahaJob,()=>{throw Error("no browser");}));
  assert.equal(context.listenerCount("response"),0);
});

const directory = "tools/local-chrome-reader";
const installed = Object.fromEntries(readdirSync(directory)
  .filter(file => /\.(js|html)$/.test(file) || file === "manifest.json")
  .map(file => [file, createHash("sha256").update(
    readFileSync(join(directory, file), "utf8").replaceAll("\r\n", "\n")
  ).digest("hex")]));

test("uses isolated headless Chromium and the existing reader only", () => {
  const options = backgroundOptions({SystemRoot:"Windows", LOCAL_READER_DEVICE_TOKEN:"private", DATABASE_URL:"private"});
  assert.equal(options.headless, true);
  assert.equal(options.chromiumSandbox, true);
  assert.equal(options.acceptDownloads, false);
  assert.deepEqual(options.env, {SystemRoot:"Windows"});
  assert.deepEqual(options.args.map(arg => arg.replaceAll("\\","/")), [
    "--disable-extensions-except=C:/dev/TeeTimeAI/tools/local-chrome-reader",
    "--load-extension=C:/dev/TeeTimeAI/tools/local-chrome-reader",
  ]);
});

test("starts only with the enrolled reader, including all packaged content scripts", () => {
  assert.equal(checkEnrollment(directory, installed), JSON.parse(readFileSync(join(directory,"manifest.json"),"utf8")).version);
  assert.throws(() => checkEnrollment(directory, {...installed, "background.js":"changed"}));
  const missing = {...installed};
  delete missing["chronogolf-reader.js"];
  assert.throws(() => checkEnrollment(directory, missing));
  assert.throws(() => checkEnrollment(directory, {...installed, "../bad.js":"unknown"}));
});

test("requires the local extension, rejects stale work and rejoins one read per observation", async () => {
  const key = randomBytes(32).toString("hex");
  const sign = data => createHmac("sha256", key).update(data).digest("hex");
  let reads = 0;
  const server = backgroundServer(key, () => "test", async () => {
    reads++;
    return { status: "NO_AVAILABILITY", slots: [] };
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const url = "http://127.0.0.1:" + server.address().port + "/read";
  const origin = "chrome-extension://haiifpkpedmfbjdakfaanockdnebbpjn";
  const request = async (payload, from = origin, valid = true) => {
    const nonce = payload.nonce ?? randomUUID();
    const body = JSON.stringify({ ...payload, nonce });
    const response = await fetch(url, { method: "POST", headers: {origin:from}, body:
      JSON.stringify({body,signature:valid ? sign("request\n" + body) : "0".repeat(64)}) });
    if (!response.ok) return response.status;
    const reply = await response.json();
    assert.equal(reply.signature, sign("response\n" + nonce + "\n" + reply.body));
    return JSON.parse(reply.body);
  };
  const until = new Date(Date.now() + 60000).toISOString();
  const job = { id:randomUUID(), leaseExpiresAt:until, expiresAt:until };
  try {
    const ready = {ready:true,nonce:randomUUID()};
    assert.equal(await request(ready,"https://example.com"),403);
    assert.equal(await request(ready,origin,false),403);
    assert.deepEqual(await request(ready),{version:"test"});
    assert.equal(await request(ready),403);
    assert.equal(await request({job:{...job,leaseToken:"private"}}),403);
    assert.equal(await request({job:{...job,deviceToken:"private"}}),403);
    assert.equal(await request({job:{...job,expiresAt:new Date(0).toISOString()}}),403);
    const result = await request({job});
    assert.equal(result.id,job.id);
    assert.equal(result.result.status,"NO_AVAILABILITY");
    assert.deepEqual(await request({job}),result);
    assert.equal(await request({job:{...job,players:3}}),403);
    assert.equal(reads,1);
  } finally { server.close(); }
});

test("two frozen browsers are stopped at their deadlines and subsequent work can run", async () => {
  const key = randomBytes(32).toString("hex");
  let active = 0, started = 0, stopped = 0, max = 0;
  const busy = Promise.withResolvers();
  const server = backgroundServer(key, () => "test", async (job, signal) => {
    max = Math.max(++active, max);
    try {
      if (++started > 2) return {status:"NO_AVAILABILITY", slots:[]};
      if (active === 2) busy.resolve();
      await once(signal, "abort");
      stopped++;
      throw Error("Browser stopped");
    } finally { active--; }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const request = async job => {
    const body = JSON.stringify({job, nonce:randomUUID()});
    const signature = createHmac("sha256", key).update("request\n"+body).digest("hex");
    const response = await fetch("http://127.0.0.1:"+server.address().port+"/read", {
      method:"POST", headers:{origin:"chrome-extension://haiifpkpedmfbjdakfaanockdnebbpjn"},
      body:JSON.stringify({body,signature}),
    });
    if (!response.ok) return response.status;
    return JSON.parse((await response.json()).body);
  };
  const soon = new Date(Date.now()+850).toISOString();
  const later = new Date(Date.now()+60000).toISOString();
  const job = {id:randomUUID(),expiresAt:later,leaseExpiresAt:later};
  try {
    const frozen = Promise.all([
      request({...job,id:randomUUID(),expiresAt:soon}),
      request({...job,id:randomUUID(),leaseExpiresAt:soon}),
    ]);
    await Promise.race([busy.promise, frozen]);
    assert.equal(await request(job),403);
    const results = await frozen;
    assert.equal(results.filter(r=>r.failed).length,2);
    assert.equal(stopped,2);
    assert.equal((await request(job)).result.status,"NO_AVAILABILITY");
    assert.equal(max,2);
    assert.equal(active,0);
  } finally { server.close(); }
});
