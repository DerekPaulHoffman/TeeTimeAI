import test from "node:test";
import assert from "node:assert/strict";
import { createCourseDiscoverySupervisor } from "../course-discovery-supervisor.mjs";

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
