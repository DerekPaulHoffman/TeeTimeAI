import test from 'node:test';
import assert from 'node:assert/strict';
import { createRuntimeDrainReader } from '../course-discovery-runtime-drain.mjs';
import { createCourseDiscoverySupervisor, DISCOVERY_POLL_MS, DISCOVERY_SUPERVISOR_WATCHDOG_MS } from '../course-discovery-supervisor.mjs';

const nonce = '12345678-1234-4234-8234-123456789abc', oldSha = 'a'.repeat(40), newSha = 'b'.repeat(40);
const clock = Date.parse('2026-11-18T12:00:00.000Z');
const request = { schemaVersion: 1, purpose: 'UPGRADE_READER_RUNTIME', nonce, fromRuntimeVersion: oldSha,
  targetRuntimeVersion: newSha, issuedAt: new Date(clock).toISOString(), expiresAt: new Date(clock + 180000).toISOString() };
function reader(value, runtimeVersion = oldSha, changes = {}, now = () => clock) {
  const raw = typeof value === 'string' ? value : JSON.stringify(value);
  return createRuntimeDrainReader({ path: 'private-fixture', runtimeVersion, now,
    read: () => raw, stat: () => ({ isFile: () => true, isSymbolicLink: () => false, size: Buffer.byteLength(raw), ...changes }) });
}

test('honors only the exact expiring request on its old or target runtime', () => {
  assert.deepEqual(reader(request)(), { nonce });
  assert.deepEqual(reader(request, newSha)(), { nonce });
  assert.equal(reader(request, 'c'.repeat(40))(), null);
  assert.equal(reader({ ...request, expiresAt: new Date(clock).toISOString() })(), null);
  assert.equal(reader({ ...request, expiresAt: new Date(clock + 180001).toISOString() })(), null);
  assert.equal(reader({ ...request, nonce: 'unknown' })(), null);
  assert.equal(reader({ ...request, extra: 'not-permitted' })(), null);
  assert.equal(reader('invalid')(), null);
  assert.equal(reader(request, oldSha, { isSymbolicLink: () => true })(), null);
  assert.equal(reader(request, oldSha, { size: 4097 })(), null);
});

test('draining prevents both warm and cold admission and model preparation', async () => {
  let drain = { nonce }, cold = 0, warm = 0, prepared = 0;
  const events = [];
  const supervisor = createCourseDiscoverySupervisor({ runtimeVersion: oldSha, mode: 'STAGEHAND_SOL', readDrain: () => drain,
    client: { nextExecution: async () => { warm++; return { job: null }; }, next: async () => { cold++; return { job: null }; } },
    executeRecipe: async () => { throw Error('no execution'); }, prepareWorker: async () => { prepared++; },
    startWorker: async () => { throw Error('no worker'); }, onEvent: e => events.push(e) });
  await supervisor.tick();
  assert.equal(cold, 0); assert.equal(warm, 0); assert.equal(prepared, 0);
  assert.deepEqual(events.at(-1), { event: 'poll_completed', active: 0, observedAt: events.at(-1).observedAt,
    runtimeVersion: oldSha, workerMode: 'STAGEHAND_SOL', model: 'gpt-6.3-astra', drainNonce: nonce, drained: true });
  drain = null;
  await supervisor.tick();
  assert.equal(cold, 1); assert.equal(warm, 1); assert.equal(prepared, 1);
  assert.equal(events.at(-1).drainNonce, undefined);
  await supervisor.stop();
});

test('draining waits for an existing operation without aborting or failing it', async () => {
  let drain = null, admitted = false, finish, signal, claims = 0, failures = 0, done;
  const pending = new Promise(resolve => { finish = resolve; });
  const finished = new Promise(resolve => { done = resolve; });
  const events = [], now = Date.now();
  const job = { id: 'fixture-job', leaseToken: 'fixture-lease-token-long', attempts: 1,
    firstPickedUpAt: new Date(now).toISOString(), deadlineAt: new Date(now + 900000).toISOString(),
    leaseExpiresAt: new Date(now + 90000).toISOString(), request: { identity: {}, target: {}, input: {} } };
  const timers = new Map();
  const supervisor = createCourseDiscoverySupervisor({ readDrain: () => drain,
    timers: { setInterval: () => 1, clearInterval: () => {},
      setTimeout: (fn, ms) => { timers.set(fn, ms); return fn; }, clearTimeout: fn => timers.delete(fn) },
    client: { next: async () => { claims++; if (admitted) return { job: null }; admitted = true; return { job }; },
      fail: async () => { failures++; } },
    startWorker: async options => { signal = options.signal; return pending; },
    onEvent: e => { events.push(e); if (e.event === 'activated') done(); } });
  await supervisor.start();
  const originalClaims = claims;
  drain = { nonce };
  await supervisor.tick();
  assert.equal(claims, originalClaims); assert.equal(supervisor.activeCount, 1);
  assert.equal(events.at(-1).drained, false); assert.equal(signal.aborted, false);
  assert.ok([...timers.values()].every(ms => ms >= DISCOVERY_POLL_MS), 'no early poll during a live lease');
  finish({ outcome: 'activated' });
  await finished;
  await supervisor.tick();
  assert.equal(supervisor.activeCount, 0); assert.equal(events.at(-1).drained, true);
  assert.equal(timers.size, 1, 'only the first idle observation may start the timer');
  assert.equal(failures, 0);
  await supervisor.stop();
});

function drainHarness() {
  let time = clock, current = request, calls = 0, polls = 0;
  const timers = new Map(), intervals = new Map(), events = [];
  const noWork = async () => { calls++; return { job: null }; };
  const sup = createCourseDiscoverySupervisor({
    now: () => time, runtimeVersion: oldSha, onEvent: event => events.push(event),
    readDrain: () => { polls++; return reader(current, oldSha, {}, () => time)(); },
    client: { nextExecution: noWork, next: noWork, nextCalendar: noWork },
    prepareWorker: noWork, readCalendar: noWork, executeRecipe: noWork,
    timers: {
      setTimeout: (fn, ms) => { timers.set(fn, ms); return fn; },
      clearTimeout: fn => timers.delete(fn),
      setInterval: (fn, ms) => { intervals.set(fn, ms); return fn; },
      clearInterval: fn => intervals.delete(fn),
    },
  });
  return {
    sup, events, timers, intervals, calls: () => calls, polls: () => polls,
    setRequest(value) { current = value; },
    async fire(fn, elapsed) {
      timers.delete(fn);
      time += elapsed;
      fn();
      await new Promise(resolve => setImmediate(resolve));
    },
    get wake() { return [...timers].find(([, ms]) => ms < DISCOVERY_POLL_MS); },
    get ordinary() { return [...intervals].find(([, ms]) => ms === DISCOVERY_POLL_MS); },
    get acknowledgments() { return events.filter(event => event.event === 'poll_completed' && event.drained); },
  };
}

test('one independent idle drain poll per nonce leaves the ordinary cadence unchanged', async () => {
  const h = drainHarness();
  await h.sup.tick();
  assert.equal(h.timers.size, 0, 'one-shot inspections must not schedule another poll');
  h.events.length = 0;
  await h.sup.start();
  const ordinary = h.ordinary, wake = h.wake, reads = h.polls();
  assert.ok(wake && wake[1] > 0 && wake[1] < DISCOVERY_POLL_MS);
  await h.fire(...wake);
  assert.ok(h.polls() > reads);
  assert.deepEqual(h.acknowledgments.map(e => [e.drainNonce, e.active, Date.parse(e.observedAt)]),
    [[nonce, 0, clock], [nonce, 0, clock + wake[1]]]);
  assert.equal(h.timers.size, 0);
  assert.deepEqual(h.ordinary, ordinary);
  await h.fire(ordinary[0], DISCOVERY_POLL_MS - wake[1]);
  assert.equal(h.acknowledgments.length, 3);
  assert.equal(h.timers.size, 0);
  assert.equal(h.calls(), 0);
  h.setRequest(null);
  await h.fire(...ordinary);
  assert.equal(h.calls(), 4, 'ordinary polls must resume admission');
  await h.sup.stop();
});

test('an expired or replaced request cannot turn the extra poll into a job claim or an acknowledgment', async () => {
  const expiring = { ...request, expiresAt: new Date(clock + 1).toISOString() };
  const replacement = { ...request, nonce: '87654321-4321-4321-8321-abcdef012345' };
  for (const [initial, next] of [[request, null], [expiring, expiring], [request, replacement]]) {
    const h = drainHarness();
    h.setRequest(initial);
    await h.sup.start();
    h.setRequest(next);
    await h.fire(...h.wake);
    assert.equal(h.calls(), 0);
    assert.equal(h.acknowledgments.length, 1);
    assert.equal(h.timers.size, 0);
    await h.sup.stop();
  }
});

test('another poll, shutdown, or a watchdog supersedes a pending idle check', async () => {
  for (const reason of ['poll', 'stop', 'watchdog']) {
    const h = drainHarness();
    await h.sup.start();
    const wake = h.wake;
    if (reason === 'stop') await h.sup.stop();
    else if (reason === 'poll') await h.sup.tick();
    else {
      const pending = h.sup.tick();
      const watchdog = [...h.timers].find(([, ms]) => ms === DISCOVERY_SUPERVISOR_WATCHDOG_MS);
      watchdog[0]();
      await pending;
    }
    assert.equal(h.timers.size, 0);
    const count = h.events.length;
    await h.fire(...wake);
    assert.equal(h.events.length, count);
    assert.equal(h.calls(), 0);
    await h.sup.stop();
  }
});
