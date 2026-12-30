import test from "node:test";
import assert from "node:assert/strict";
import { createCourseDiscoverySupervisor } from "../course-discovery-supervisor.mjs";

function calendarHarness(nextCalendar, read, onEvent) {
  let clock = Date.now(), drain = null;
  const seen = [], wakes = new Map();
  const supervisor = createCourseDiscoverySupervisor({
    runtimeVersion: "a".repeat(40), now: () => clock, readDrain: () => drain,
    timers: {
      setInterval: () => 1, clearInterval: () => {},
      setTimeout: (fn, delay) => { wakes.set(fn, delay); return fn; },
      clearTimeout: (fn) => wakes.delete(fn),
    },
    client: {
      nextExecution: async () => { seen.push("alerts"); return { job: null }; },
      next: async () => { seen.push("discovery"); return { job: null }; },
      nextCalendar: async () => { seen.push("calendar"); return nextCalendar(); },
      calendarResult: async job => seen.push("saved " + job)
    },
    executeRecipe: async () => assert.fail("no work"),
    readCalendar: read ?? (async job => { seen.push("read " + job); return {}; }),
    onEvent,
  });
  async function wake() {
    const [[fn,delay]] = [...wakes];
    clock += delay;
    wakes.delete(fn);
    fn();
    await new Promise(resolve => setImmediate(resolve));
  }
  return {sup:supervisor,seen,wakes,wake,drain:()=>{ drain = {nonce:"update"}; }};
}

test("reports closed timing stages only after delivery without copying reader data",async()=>{
  const events = [];
  const h = calendarHarness(() => ({job:{key:"mullys",leaseToken:"private"}}), async (_job,_signal,progress) => {
    progress("LAUNCH"); progress("RELAUNCH"); progress("NAVIGATION"); progress("private");
    return {failure:"PAGE",detail:"private"};
  }, event => events.push(event));
  await h.sup.start();
  await new Promise(resolve => setImmediate(resolve));
  const saved = events.filter(e => e.event === "calendar_reported");
  assert.equal(saved.length,1);
  assert.equal(saved[0].calendar,"mullys");
  assert.equal(saved[0].phase,"NAVIGATION");
  assert.deepEqual(saved[0].times,{LAUNCH:0,RELAUNCH:0,NAVIGATION:0});
  assert.equal(saved[0].outcome,"PAGE");
  assert.ok(!JSON.stringify(saved).includes("private"));
  await h.sup.stop();
});

test("the next healthy refresh wakes behind alerts and needs a real server claim",async()=>{
  let n=0;
  const h=calendarHarness(()=>++n===1?{job:null,calendarDueInMs:12750}:{job:"reserved"});
  await h.sup.start();
  assert.deepEqual([...h.wakes.values()],[12750]);
  assert.deepEqual(h.seen,["alerts","discovery","calendar"]);
  await h.wake();
  assert.deepEqual(h.seen.slice(3),["alerts","calendar","read reserved","saved reserved"]);
  await h.sup.stop();
});

test("a due hint cannot interrupt drain or create a fast retry loop",async()=>{
  const h=calendarHarness(()=>({job:null,calendarDueInMs:1}));
  await h.sup.start();
  assert.deepEqual([...h.wakes.values()],[5250]);
  h.drain();
  await h.wake();
  assert.deepEqual(h.seen,["alerts","discovery","calendar"]);
  await h.sup.stop();
  for(const calendarDueInMs of [undefined, -1, 0, 45001, "3000", NaN, 1.5]){
    const old=calendarHarness(()=>({job:null,calendarDueInMs}));
    await old.sup.start();
    assert.equal(old.wakes.size,0);
    await old.sup.stop();
  }
});

test("a history collision gets two short retries behind alerts without launching discovery",async()=>{
  const h = calendarHarness(()=>({job:null,retryCalendar:true}));
  await h.sup.start();
  await h.wake();
  await h.wake();
  assert.deepEqual(h.seen,["alerts","discovery","calendar","alerts","calendar","alerts","calendar"]);
  assert.equal(h.wakes.size,0);
  await h.sup.stop();
});

test("a signed result frees the background slot promptly, and a drain cancels catch-up",async()=>{
  let jobs=0;
  const h=calendarHarness(()=>++jobs===1?{job:"A"}:{job:null});
  await h.sup.start();
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(h.seen.slice(-2),["read A","saved A"]);
  assert.equal(h.sup.activeCount,0);
  assert.deepEqual([...h.wakes.values()],[5250]);
  h.drain();
  await h.wake();
  assert.equal(jobs,1);
  await h.sup.stop();
});

test("an in-flight claim finishes when an update arrives while waiting for the server",async()=>{
  const h = calendarHarness(()=>{ h.drain(); return {job:"reserved"}; });
  await h.sup.start();
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(h.seen.slice(-2),["read reserved","saved reserved"]);
  assert.equal(h.sup.activeCount,0);
  assert.equal(h.wakes.size,0);
  await h.sup.stop();
});

test("idle calendar reads share supervisor capacity and honor a drain", async () => {
  let drain = null,
    jobs = 0,
    done,
    clock = Date.now();
  const received = [];
  const supervisor = createCourseDiscoverySupervisor({
    runtimeVersion: "a".repeat(40),
    now: () => clock,
    readDrain: () => drain,
    client: {
      next: async () => ({ job: null }),
      nextCalendar: async () => ({ job: ++jobs }),
      calendarResult: async (job, result) => received.push([job, result]),
    },
    readCalendar: () =>
      new Promise((resolve) => {
        done = resolve;
      }),
  });
  await supervisor.tick();
  assert.equal(supervisor.activeCount, 1);
  clock += 30000;
  await supervisor.tick();
  assert.equal(jobs, 1);
  drain = { nonce: "upgrade" };
  done({ failure: "PAGE" });
  await new Promise((resolve) => setImmediate(resolve));
  await supervisor.tick();
  assert.deepEqual(received, [[1, { failure: "PAGE" }]]);
  assert.equal(jobs, 1);
  assert.equal(supervisor.activeCount, 0);
  await supervisor.stop();
});
