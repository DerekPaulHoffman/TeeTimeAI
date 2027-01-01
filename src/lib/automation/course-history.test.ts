// @vitest-environment node
import { createHash } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  simulatorCalendar: { findMany: vi.fn(), findUnique: vi.fn() }, localReaderAgent: { findMany: vi.fn() }, claim: vi.fn(),
  course: { findMany: vi.fn(), findFirst: vi.fn() },
  courseAvailabilityDay: { findMany: vi.fn(), findFirst: vi.fn(), findUnique: vi.fn(), updateMany: vi.fn(), createMany: vi.fn() },
  localReaderJob: { findMany: vi.fn(), findFirst: vi.fn() }, queue: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: { ...mocks, $transaction: async (run: (tx: unknown) => unknown) => run(mocks) } }));
vi.mock("./provider-request-lease", () => ({ tryBackgroundProviderRead: mocks.claim, claimProviderSlot: vi.fn() }));
vi.mock("./course-history-reader", async importOriginal => ({
  ...await importOriginal<typeof import("./course-history-reader")>(), queueHistoryRead: mocks.queue,
}));
vi.mock("./provider-capabilities", async importOriginal => ({
  ...await importOriginal<typeof import("./provider-capabilities")>(),
  resolveProviderCapability: () => ({ isRunnable: true, providerFamilyKey: "CHRONOGOLF" }), classifyProviderFailure: vi.fn(),
}));
vi.mock("./course-provider-read", () => ({ fetchCourseTeeSheet: vi.fn() }));
import { collectCourseHistory } from "./course-history";
import { fetchCourseTeeSheet } from "./course-provider-read";

const now = new Date("2030-01-02T15:06:00Z");
const link = "https://www.chronogolf.com/club/sample-golf-club";
const course = { id: "a", name: "Sample Club", updatedAt: now, timeZone: "America/New_York",
  monitoringMode: "AUTOMATIC", detectedBookingUrl: link, monitoringStatus: { revision: 1 },
  bookingWindowDaysAhead: 1, bookingMetadata: { clubId: 123, courseIds: ["abc"], bookingBaseUrl: link } };
const hash = createHash("sha256").update(JSON.stringify([
  "rendered-pair-v1", "CHRONOGOLF", link, course.bookingMetadata, course.timeZone,
])).digest("hex");
const row = { courseId: "a", playDate: new Date("2030-01-02"), providerFamily: "CHRONOGOLF", sourceHash: hash,
  lastAttemptAt: new Date(+now - 36 * 60_000), nextCheckAt: new Date(+now - 1),
  outcome: "READER_TIMEOUT", failures: 1, observations: [], successfulReads: 0, cooldownUntil: null };
const job = { courseId: "a", targetDate: "2030-01-02", purpose: "COURSE_HISTORY", teeSearchId: null,
  players: 2, jobExpiresAt: new Date(+row.lastAttemptAt + 300_000), status: "EXPIRED", sourceContext: {
    family: "CHRONOGOLF", sourceHash: hash, queuedAt: row.lastAttemptAt.toISOString(),
    updatedAt: now.toISOString(), revision: 1, interval: 10,
  } };

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(now);
  mocks.claim.mockImplementation(async (_: string, run: () => unknown) => ({ acquired: true, value: await run() }));
  mocks.simulatorCalendar.findMany.mockResolvedValue([]);
  mocks.localReaderAgent.findMany.mockResolvedValue([]);
  mocks.course.findMany.mockResolvedValue([{ ...course, availabilityDays: [row] }]);
  mocks.course.findFirst.mockResolvedValue({ id: "a" });
  mocks.courseAvailabilityDay.findMany.mockResolvedValue([]);
  mocks.courseAvailabilityDay.findFirst.mockResolvedValue(null);
  mocks.courseAvailabilityDay.findUnique.mockImplementation(async ({ where }) =>
    +where.courseId_playDate.playDate === +row.playDate ? row : null);
  mocks.courseAvailabilityDay.updateMany.mockResolvedValue({ count: 1 });
  mocks.courseAvailabilityDay.createMany.mockResolvedValue({ count: 1 });
  mocks.localReaderJob.findMany.mockResolvedValue([job]);
  mocks.queue.mockResolvedValue(true);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

const refreshing = { offeringId: "final", leaseStartedAt: new Date(+now - 5_000), leaseExpiresAt: new Date(+now + 75_000) };

it.each([
  ["first second of the refresh", -1, -1, 79, 11, 13],
  ["still live after twelve seconds", -5, -5, 75, 9, 13],
  ["about to start", null, 5, 85, 17, 18],
  ["replaced lease", -2, 2, 82, 16, 8],
  ["short remaining lease", -1, -1, 10, 10, 10],
  ["still busy", -1, -1, 79, 26, 18],
] as const)("checks the isolated calendar again before giving up a whole cycle (%s)",
  async (_, first, active, expires, free, attempt) => {
    vi.useRealTimers(); vi.useFakeTimers(); vi.setSystemTime(now);
    vi.stubEnv("SIMULATOR_MODE_ENABLED", "true");
    const at = (seconds: number) => new Date(+now + seconds * 1000);
    mocks.simulatorCalendar.findMany.mockResolvedValue([first === null
      ? { offeringId: "final", leaseStartedAt: null, leaseExpiresAt: null, nextCheckAt: at(active) }
      : { ...refreshing, leaseStartedAt: at(first), leaseExpiresAt: at(expires) }]);
    mocks.simulatorCalendar.findUnique.mockImplementation(async () => Date.now() < +at(free)
      ? { leaseStartedAt: at(active), leaseExpiresAt: at(expires) } : null);
    mocks.claim.mockImplementation(async (_: string, run: () => unknown) =>
      Date.now() >= +at(free) ? { acquired: true, value: await run() } : { acquired: false });
    const tick = collectCourseHistory();
    await vi.advanceTimersByTimeAsync(attempt * 1000 - 1);
    expect(mocks.claim).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(await tick).toMatchObject({ queued: attempt >= free ? 1 : 0 });
    expect(mocks.claim).toHaveBeenCalledOnce();
    expect(mocks.simulatorCalendar.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { offeringId: "final" } }));
    expect(mocks.simulatorCalendar.findUnique.mock.calls.length).toBeLessThanOrEqual(2);
    if (attempt >= free) expect(mocks.queue.mock.calls[0][6]).toEqual(at(attempt));
  });

it.each([true, false])("gives the final calendar one chance to finish before a normal claim (free: %s)", async free => {
  vi.useRealTimers();
  vi.useFakeTimers();
  vi.setSystemTime(now);
  vi.stubEnv("SIMULATOR_MODE_ENABLED", "true");
  mocks.simulatorCalendar.findMany.mockResolvedValue([refreshing]);
  mocks.claim.mockImplementation(async (_: string, run: () => unknown) =>
    free && Date.now() >= +now + 8_000 ? { acquired: true, value: await run() } : { acquired: false });
  const tick = collectCourseHistory();
  await vi.advanceTimersByTimeAsync(7_999);
  expect(mocks.claim).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(await tick).toMatchObject({ queued: free ? 1 : 0 });
  expect(mocks.claim).toHaveBeenCalledOnce();
  expect(mocks.queue).toHaveBeenCalledTimes(free ? 1 : 0);
  if (free) expect(mocks.queue.mock.calls[0][6]).toEqual(new Date(+now + 8_000));
});

it.each([
  { mode: "false", calendars: [refreshing] },
  { mode: "true", calendars: [] },
  { mode: "true", calendars: [{ leaseStartedAt: null, leaseExpiresAt: null }] },
  { mode: "true", calendars: [{ leaseStartedAt: null, leaseExpiresAt: null, nextCheckAt: new Date(+now - 20_000) }] },
  { mode: "true", calendars: [{ leaseStartedAt: null, leaseExpiresAt: null, nextCheckAt: new Date(+now + 25_000) }] },
  { mode: "true", calendars: [refreshing, { leaseStartedAt: null, leaseExpiresAt: null }] },
])("skips the pause without an isolated refresh ($mode, $calendars)", async ({ mode, calendars }) => {
  vi.stubEnv("SIMULATOR_MODE_ENABLED", mode);
  mocks.simulatorCalendar.findMany.mockResolvedValue(calendars);
  expect(await collectCourseHistory()).toMatchObject({ queued: 1 });
  expect(mocks.simulatorCalendar.findMany).toHaveBeenCalledTimes(mode === "true" ? 1 : 0);
  expect(mocks.queue.mock.calls[0][6]).toEqual(now);
});

it.each(["fresh", "earlier tick", "cleared", "slow planning"] as const)(
  "leaves a Chrome poll free only while a history job is still claimable (%s)", async state => {
    vi.stubEnv("SIMULATOR_MODE_ENABLED", "true");
    if (state === "slow planning") mocks.simulatorCalendar.findMany.mockImplementationOnce(async () => {
      vi.setSystemTime(+now + 12_000);
      return [refreshing];
    });
    const direct = Array.from({ length: 5 }, (_, i) => ({
      ...course, id: "direct-" + i, monitoringMode: "SERVER_ONLY", availabilityDays: [],
    }));
    mocks.course.findMany.mockResolvedValue([
      ...(state === "earlier tick" ? [] : [{ ...course, availabilityDays: [] }]), ...direct,
    ]);
    mocks.courseAvailabilityDay.findUnique.mockResolvedValue(null);
    mocks.localReaderJob.findFirst.mockResolvedValue(state === "cleared" ? null : { id: "pending" });
    vi.mocked(fetchCourseTeeSheet).mockImplementation(async () => {
      vi.setSystemTime(Date.now() + 10_000);
      return { targetDateStatus: "OPEN" as const, slots: [], bookingWindowEvidence: null };
    });
    const count = state === "cleared" ? 5 : state === "slow planning" ? 1 : 2;
    expect(await collectCourseHistory()).toMatchObject({ queued: state === "earlier tick" ? 0 : 1, checked: count });
    expect(fetchCourseTeeSheet).toHaveBeenCalledTimes(count);
    expect(mocks.localReaderJob.findFirst).toHaveBeenCalledOnce();
    expect(mocks.localReaderJob.findFirst).toHaveBeenCalledWith({
      where: { purpose: "COURSE_HISTORY", status: "PENDING", teeSearchId: null,
        jobExpiresAt: { gt: new Date(+now + (state === "slow planning" ? 22_000 : 20_000) + 65_000) } },
      select: { id: true },
    });
  });

it.each([
  ["waiting", 21, 90, 1, 11_000],
  ["just enough time", 21, 74.001, 1, 11_000],
  ["too little time", 21, 74, 1, 0],
  ["wrong parser", 21, 90, 2, 0],
  ["poll after handoff", 6, 95, 1, 0],
  ["bounded by handoff", 11, 95, 1, 20_000],
] as const)("protects a prior tick's browser turn before direct reads (%s)",
  async (_, seenSecondsAgo, remaining, parser, delay) => {
    vi.useRealTimers();
    vi.useFakeTimers();
    const start = +now + 37_000;
    vi.setSystemTime(start);
    vi.stubEnv("SIMULATOR_MODE_ENABLED", "true");
    mocks.course.findMany.mockResolvedValue([{ ...course, monitoringMode: "SERVER_ONLY", availabilityDays: [] }]);
    mocks.courseAvailabilityDay.findUnique.mockResolvedValue(null);
    mocks.localReaderJob.findMany.mockResolvedValue([{
      requiredCapabilityKey: "CHRONOGOLF_RENDERED", requiredParserVersion: parser, jobExpiresAt: new Date(start + remaining * 1000),
    }]);
    mocks.localReaderAgent.findMany.mockResolvedValue([{ lastSeenAt: new Date(start - seenSecondsAgo * 1000),
      capabilities: [{ key: "CHRONOGOLF_RENDERED", parserVersion: 1 }] }]);
    vi.mocked(fetchCourseTeeSheet).mockResolvedValue({ targetDateStatus: "OPEN", slots: [], bookingWindowEvidence: null });
    const tick = collectCourseHistory();
    if (delay) {
      await vi.advanceTimersByTimeAsync(delay - 1);
      expect(mocks.claim).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
    }
    expect(await tick).toMatchObject({ checked: 1, queued: 0 });
    expect(mocks.localReaderJob.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { purpose: "COURSE_HISTORY", teeSearchId: null, status: "PENDING", players: 2,
        createdAt: { lte: new Date(start - 60_000) }, jobExpiresAt: { gt: new Date(start + 65_000) } },
    }));
    expect(mocks.claim).toHaveBeenCalledOnce();
    expect(Date.now()).toBe(start + delay);
  });

it.each([["true", 9], ["false", 6]] as const)(
  "reconciles one minute after the browser deadline with simulator mode %s", async (mode, minutes) => {
    vi.stubEnv("SIMULATOR_MODE_ENABLED", mode);
    expect(await collectCourseHistory()).toMatchObject({ queued: 1 });
    expect(mocks.courseAvailabilityDay.updateMany.mock.calls[0][0].data).toMatchObject({
      outcome: "READER_PENDING", successfulReads: 0, observations: [],
      nextCheckAt: new Date(+now + minutes * 60_000),
    });
  });

it("retries one proven timeout on its same date, preserves failures, then yields to untouched dates", async () => {
  expect(await collectCourseHistory()).toMatchObject({ queued: 1 });
  expect(mocks.queue.mock.calls[0][3]).toBe("2030-01-02");
  expect(mocks.courseAvailabilityDay.updateMany.mock.calls[0][0].data).toMatchObject({ failures: 1, outcome: "READER_PENDING" });
  mocks.queue.mockClear();
  mocks.course.findMany.mockResolvedValue([{ ...course, availabilityDays: [{ ...row, failures: 2 }] }]);
  expect(await collectCourseHistory()).toMatchObject({ queued: 1 });
  expect(mocks.queue.mock.calls[0][3]).toBe("2030-01-03");
});

it.each(["missing", "source", "timestamp"])("does not favor an unproven %s timeout", async kind => {
  mocks.localReaderJob.findMany.mockResolvedValue(kind === "missing" ? [] : [{ ...job, sourceContext: {
    ...job.sourceContext, ...(kind === "source" ? { sourceHash: "b".repeat(64) } : { queuedAt: now.toISOString() }),
  } }]);
  await collectCourseHistory();
  expect(mocks.queue.mock.calls[0][3]).toBe("2030-01-03");
});

it("preserves inter-course fairness ahead of a same-date retry", async () => {
  mocks.course.findMany.mockResolvedValue([{ ...course, availabilityDays: [row] },
    { ...course, id: "b", availabilityDays: [] }]);
  await collectCourseHistory();
  expect(mocks.queue).toHaveBeenCalledOnce();
  expect(mocks.queue.mock.calls[0][1].id).toBe("b");
});

it("lets an equally overdue course use its turn before a recently due retry", async () => {
  const other = { ...row, courseId: "b", nextCheckAt: new Date(+now + 60000) };
  mocks.course.findMany.mockResolvedValue([
    { ...course, availabilityDays: [row] }, { ...course, id: "b", availabilityDays: [other] },
  ]);
  await collectCourseHistory();
  expect(mocks.queue).toHaveBeenCalledOnce();
  expect(mocks.queue.mock.calls[0][1].id).toBe("b");
  expect(mocks.queue.mock.calls[0][3]).toBe("2030-01-03");
});

it.each([true,false])("retains a course's place when a due retry replaces its oldest date (retry first: %s)",async retryFirst=>{
  const checked = (courseId:string,day:string,minutesAgo:number) => ({
    ...row,courseId,playDate:new Date(day),outcome:"CHECKED",failures:0,
    lastAttemptAt:new Date(+now-(minutesAgo+10)*60000),nextCheckAt:new Date(+now-minutesAgo*60000),
  });
  const [retryDay,otherDay]=retryFirst ? ["2030-01-02","2030-01-03"] : ["2030-01-03","2030-01-02"];
  const timeout={...row,playDate:new Date(retryDay)};
  const oldest=checked("a",otherDay,345);
  const other=[checked("b",retryDay,320),checked("b",otherDay,290)];
  mocks.course.findMany.mockResolvedValue([
    {...course,id:"b",availabilityDays:other},
    {...course,availabilityDays:[timeout,oldest]},
  ]);
  mocks.localReaderJob.findMany.mockResolvedValue([{...job,targetDate:retryDay}]);
  mocks.courseAvailabilityDay.findUnique.mockImplementation(async({where})=>
    [timeout,oldest,...other].find(d=>d.courseId===where.courseId_playDate.courseId &&
      +d.playDate===+where.courseId_playDate.playDate));
  expect(await collectCourseHistory()).toMatchObject({queued:1});
  expect(mocks.queue).toHaveBeenCalledOnce();
  expect(mocks.queue.mock.calls[0][1].id).toBe("a");
  expect(mocks.queue.mock.calls[0][3]).toBe(retryDay);
  timeout.nextCheckAt=new Date(+now+60000);
  mocks.queue.mockClear();
  expect(await collectCourseHistory()).toMatchObject({queued:1});
  expect(mocks.queue.mock.calls[0][3]).toBe(otherDay);
});

it("settles only the exact expired attempt and carries consecutive timeout backoff", async () => {
  const pending = { ...row, outcome: "READER_PENDING", failures: 2 };
  mocks.courseAvailabilityDay.findMany.mockResolvedValue([pending]);
  mocks.course.findMany.mockResolvedValue([]);
  await collectCourseHistory();
  expect(mocks.courseAvailabilityDay.updateMany).toHaveBeenCalledWith({
    where: expect.objectContaining({ lastAttemptAt: row.lastAttemptAt, sourceHash: hash,
      failures: 2, outcome: "READER_PENDING", nextCheckAt: row.nextCheckAt }),
    data: { outcome: "READER_TIMEOUT", failures: { increment: 1 }, nextCheckAt: new Date(+now + 120 * 60_000) },
  });
  mocks.courseAvailabilityDay.updateMany.mockClear();
  mocks.localReaderJob.findMany.mockResolvedValue([{ ...job, jobExpiresAt: new Date(+now + 1) }]);
  await collectCourseHistory();
  expect(mocks.courseAvailabilityDay.updateMany).not.toHaveBeenCalled();
});

it("does not write a pending history day when admission is busy or source ownership changed", async () => {
  mocks.queue.mockResolvedValue("busy");
  await collectCourseHistory();
  expect(mocks.courseAvailabilityDay.updateMany).not.toHaveBeenCalled();
  expect(mocks.courseAvailabilityDay.createMany).not.toHaveBeenCalled();
  mocks.queue.mockClear();
  mocks.course.findFirst.mockResolvedValue(null);
  await collectCourseHistory();
  expect(mocks.queue).not.toHaveBeenCalled();
});

it("does not turn an unresolved pending timer into timeout proof or bypass admission", async () => {
  mocks.course.findMany.mockResolvedValue([{ ...course, bookingWindowDaysAhead: 0,
    availabilityDays: [{ ...row, outcome: "READER_PENDING" }] }]);
  mocks.courseAvailabilityDay.findMany.mockResolvedValue([{ ...row, outcome: "READER_PENDING" }]);
  mocks.localReaderJob.findMany.mockResolvedValue([]);
  mocks.queue.mockResolvedValue("busy");
  await collectCourseHistory();
  expect(mocks.queue).toHaveBeenCalledOnce();
  expect(mocks.courseAvailabilityDay.updateMany).not.toHaveBeenCalled();
});

it("does not retry an elapsed course-local date", async () => {
  vi.setSystemTime(new Date("2030-01-03T15:06:00Z"));
  await collectCourseHistory();
  expect(mocks.queue.mock.calls[0][3]).toBe("2030-01-03");
});

it.each([
  { outcome: "NOT_OPEN", sourceHash: hash, providerFamily: "CHRONOGOLF", queued: 0 },
  { outcome: "NOT_OPEN", sourceHash: "old", providerFamily: "CHRONOGOLF", queued: 1 },
  { outcome: "NOT_OPEN", sourceHash: "old", providerFamily: "TEEITUP", queued: 0 },
  { outcome: "READER_ERROR", sourceHash: "old", providerFamily: "CHRONOGOLF", queued: 0 },
])("respects $providerFamily $outcome backoff except a replaced rendered window ($queued queued)",
  async ({ outcome, sourceHash, providerFamily, queued }) => {
    const day = { ...row, playDate: new Date("2030-01-03"), outcome, sourceHash, providerFamily,
      nextCheckAt: new Date("2030-01-03T05:00:00Z"), failures: 2, successfulReads: 3 };
    const today = { ...row, outcome: "CHECKED", lastAttemptAt: now, nextCheckAt: new Date(+now + 600_000) };
    mocks.course.findMany.mockResolvedValue([{ ...course, availabilityDays: [today, day] }]);
    mocks.courseAvailabilityDay.findUnique.mockResolvedValue(day);
    expect(await collectCourseHistory()).toMatchObject({ queued });
    expect(mocks.queue).toHaveBeenCalledTimes(queued);
    if (queued) {
      expect(mocks.queue.mock.calls[0][3]).toBe("2030-01-03");
      expect(mocks.courseAvailabilityDay.updateMany.mock.calls[0][0].data).toMatchObject({
        sourceHash: hash, outcome: "READER_PENDING", failures: 0, successfulReads: 0, observations: [],
      });
    }
  });

it("rechecks a deferred day at its earliest local release and revalidates it before queueing", async () => {
  const day = { ...row, outcome: "NOT_OPEN", nextCheckAt: now };
  mocks.course.findMany.mockResolvedValue([{ ...course, bookingWindowDaysAhead: 0, availabilityDays: [day] }]);
  mocks.courseAvailabilityDay.findUnique.mockResolvedValueOnce({ ...day, nextCheckAt: new Date(+now + 60_000) });
  await collectCourseHistory();
  expect(mocks.queue).not.toHaveBeenCalled();
  mocks.courseAvailabilityDay.findUnique.mockResolvedValueOnce(day);
  expect(await collectCourseHistory()).toMatchObject({ queued: 1 });
});
