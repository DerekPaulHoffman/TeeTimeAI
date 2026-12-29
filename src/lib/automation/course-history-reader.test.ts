// @vitest-environment node
import type { LocalReaderJob, Prisma } from "@prisma/client";
import { afterEach, expect, it, vi } from "vitest";
import { CHRONOGOLF_READ_CLIENTS } from "@/lib/course-discovery/chronogolf-source";
import { finishHistoryReader, historyCooldown, historyTimeoutDelay, matchesExpiredHistoryAttempt, queueHistoryRead } from "./course-history-reader";
import type { LocalReaderResult } from "@/lib/local-reader/contracts";

const getRecipe = vi.hoisted(() => vi.fn());
vi.mock("@/lib/course-discovery/service", () => ({ getActiveAccessRecipeInTransaction: getRecipe }));
afterEach(() => vi.unstubAllEnvs());

it.each([
  ["false", "12:00:00", "12:05:00"],
  ["true", "12:00:00", "12:08:00"],
  ["true", "01:54:00", "02:00:00"],
  ["true", "01:58:55", null],
] as const)("bounds a newly queued history job with calendars %s at %s UTC", async (mode, at, until) => {
  vi.stubEnv("SIMULATOR_MODE_ENABLED", mode);
  const iso = (time: string) => new Date("2030-01-02T" + time + "Z");
  const now = iso(at);
  const date = at.startsWith("01") ? "2030-01-01" : "2030-01-02";
  const link = "https://www.chronogolf.com/club/sample-golf-club";
  const course = { id: "history", name: "Sample Golf Club", updatedAt: now, timeZone: "America/New_York",
    detectedBookingUrl: link, activeAccessRecipeId: null,
    bookingMetadata: { clubId: 123, courseIds: ["abc"], bookingBaseUrl: link }, monitoringStatus: { revision: 1 } };
  const create = vi.fn();
  const tx = { localReaderJob: { findFirst: async () => null, create }, localReaderAgent: { findMany: async () => [
    { capabilities: [{ key: "CHRONOGOLF_RENDERED", parserVersion: 1 }] },
  ] } } as unknown as Prisma.TransactionClient;
  expect(await queueHistoryRead(tx, course, "CHRONOGOLF", date, "a".repeat(64), 10, now)).toBe(Boolean(until));
  if (!until) return expect(create).not.toHaveBeenCalled();
  expect(create).toHaveBeenCalledOnce();
  expect(create.mock.calls[0][0].data).toMatchObject({ jobExpiresAt: iso(until), targetDate: date,
    purpose: "COURSE_HISTORY", sourceContext: { queuedAt: now.toISOString() } });
});

it("uses only the active verified profile for a matching numeric Chronogolf link", async () => {
  const profileUrl = "https://www.chronogolf.com/club/sample-golf-club";
  const timeZone = "America/New_York";
  const uuid = "0bae7da1-b55e-4203-ac78-92b750f9c2d0";
  const adapter = { family: "CHRONOGOLF", clubId: 1234, profileUrl, timeZone, publicPlayerTypeId: 56,
    courses: [{ id: 5678, uuid, name: "Example North", layoutHoles: 18, bookableHoles: [9, 18] }],
    clients: CHRONOGOLF_READ_CLIENTS, catalogHash: "a".repeat(64) };
  const now = new Date("2026-12-16T15:00:00Z");
  const course = { id: "course", name: "Sample Golf Club", timeZone, updatedAt: now,
    detectedBookingUrl: "https://chronogolf.com/club/1234", activeAccessRecipeId: "current",
    bookingMetadata: { clubId: 1234, bookingBaseUrl: profileUrl, courseIds: [uuid] },
    monitoringStatus: { revision: 1 } };
  const create = vi.fn();
  const tx = {
    localReaderJob: { findFirst: async () => null, create },
    localReaderAgent: { findMany: async () => [{ capabilities: [{ key: "CHRONOGOLF_RENDERED", parserVersion: 1 }] }] }
  } as unknown as Prisma.TransactionClient;
  const queue = (overrides: Partial<typeof course> = {}) => queueHistoryRead(tx, { ...course, ...overrides },
    "CHRONOGOLF", "2026-12-18", "b".repeat(64), 30, now);
  expect(await queue()).toBe(false);
  getRecipe.mockResolvedValue({ record: { id: "current" }, recipe: { engine: "EXISTING_ADAPTER", adapter } });
  expect(await queue({ activeAccessRecipeId: "expired" })).toBe(false);
  expect(await queue({ detectedBookingUrl: "https://chronogolf.com/club/999" })).toBe(false);
  expect(await queue({ timeZone: "America/Chicago" })).toBe(false);
  expect(await queue({ bookingMetadata: { ...course.bookingMetadata, courseIds: ["other"] } })).toBe(false);
  expect(await queue()).toBe(true);
  expect(create).toHaveBeenCalledTimes(1);
  expect(create.mock.calls[0][0].data).toMatchObject({ courseKey: "chronogolf:sample-golf-club",
    bookingUrl: expect.stringContaining(profileUrl + "?"), purpose: "COURSE_HISTORY" });
});

it("defers history without creating work while public reader work is pending or leased", async () => {
  const now = new Date("2030-01-02T12:00:00Z");
  const link = "https://www.chronogolf.com/club/sample-golf-club";
  const course = { id: "history", name: "Sample Golf Club", updatedAt: now, timeZone: "America/New_York",
    detectedBookingUrl: link, activeAccessRecipeId: null,
    bookingMetadata: { clubId: 123, courseIds: ["abc"], bookingBaseUrl: link }, monitoringStatus: { revision: 1 } };
  const findFirst = vi.fn().mockResolvedValue({ id: "customer-work" });
  const create = vi.fn();
  const tx = { localReaderJob: { findFirst, create }, localReaderAgent: { findMany: vi.fn().mockResolvedValue([
    { capabilities: [{ key: "TEEITUP_RENDERED", parserVersion: 2 }] },
    { capabilities: [{ key: "CHRONOGOLF_RENDERED", parserVersion: 1 }] },
  ]) } } as unknown as Prisma.TransactionClient;
  const queue = () => queueHistoryRead(tx, course, "CHRONOGOLF", "2030-01-02", "a".repeat(64), 10, now);
  expect(await queue()).toBe("busy");
  expect(create).not.toHaveBeenCalled();
  expect(findFirst.mock.calls[0][0].where.OR).toEqual(expect.arrayContaining([
    { purpose: { not: "COURSE_HISTORY" }, status: "PENDING" },
    { status: "LEASED", leaseExpiresAt: { gt: now } },
  ]));
  findFirst.mockResolvedValue(null);
  expect(await queue()).toBe(true);
  expect(create).toHaveBeenCalledOnce();
});

it("proves an expired detached attempt by its stored source and queue timestamp", () => {
  const now = new Date("2030-01-02T12:06:00Z");
  const row = { courseId: "course", playDate: new Date("2030-01-02"), sourceHash: "a".repeat(64),
    providerFamily: "CHRONOGOLF", lastAttemptAt: new Date("2030-01-02T12:00:00Z") };
  const job = { courseId: row.courseId, purpose: "COURSE_HISTORY" as const, teeSearchId: null, players: 2,
    targetDate: "2030-01-02", jobExpiresAt: new Date("2030-01-02T12:05:00Z"), status: "EXPIRED" as const,
    sourceContext: { family: "CHRONOGOLF", sourceHash: row.sourceHash, queuedAt: row.lastAttemptAt.toISOString(),
      updatedAt: row.lastAttemptAt.toISOString(), revision: 1, interval: 10 } };
  expect(matchesExpiredHistoryAttempt(job, row, now)).toBe(true);
  for (const change of [{ teeSearchId: "customer" }, { players: 4 }, { status: "COMPLETED" as const },
    { courseId: "another" }, { targetDate: "2030-01-03" }, { jobExpiresAt: new Date(+now + 1) },
    { sourceContext: { ...job.sourceContext, sourceHash: "b".repeat(64) } },
    { sourceContext: { ...job.sourceContext, queuedAt: new Date(+row.lastAttemptAt + 1).toISOString() } }]) {
    expect(matchesExpiredHistoryAttempt({ ...job, ...change }, row, now)).toBe(false);
  }
  expect([1, 2, 3, 6, 20].map(historyTimeoutDelay)).toEqual([30, 60, 120, 960, 960].map(n => n * 60_000));
});

it("keeps the server and the affected club on hold during authentication backoff", () => {
  const now = new Date();
  expect(historyCooldown("CHRONOGOLF", "held", now, true).OR).toContainEqual({ courseId: "held" });
  expect(historyCooldown("CHRONOGOLF", "held", now, false).OR).toBeUndefined();
  expect(historyCooldown("TEEITUP", "held", now, true).OR).toBeUndefined();
});

async function settleWindow(options: {
  job?: Partial<LocalReaderJob>; result?: Partial<LocalReaderResult>; timeZone?: string; stale?: boolean;
} = {}) {
  const observedAt = new Date("2026-12-24T16:00:00Z");
  const profile = "https://www.chronogolf.com/club/sample-golf-club";
  const url = profile + "?date=2026-12-30&step=teetimes";
  const key = "chronogolf:sample-golf-club";
  const job = { id: "job", courseKey: key, bookingUrl: url, courseId: "course", purpose: "COURSE_HISTORY",
    teeSearchId: null, players: 2, targetDate: "2026-12-30", claimedAt: observedAt,
    sourceContext: { family: "CHRONOGOLF", sourceHash: "a".repeat(64), queuedAt: observedAt.toISOString(),
      revision: 1, updatedAt: observedAt.toISOString(), interval: 120 }, ...options.job } as LocalReaderJob;
  const result: LocalReaderResult = { jobId: "job", courseKey: key, pageUrl: url, pageTitle: "Sample Club",
    readerVersion: "chronogolf-history-window-v1", status: "READER_ERROR", slots: [],
    evidenceAnchor: "SERVER_CLAIM", observedAt: observedAt.toISOString(), historyWindowDaysAhead: 4,
    ...options.result };
  const findFirst = vi.fn().mockResolvedValue(options.stale ? null : {
    course: { id: "course", timeZone: options.timeZone ?? "America/New_York", detectedBookingUrl: profile,
      bookingMetadata: { clubId: 123, courseIds: ["abc"], bookingBaseUrl: profile }, activeAccessRecipeId: null },
    observations: [],
  });
  const updateMany = vi.fn();
  const tx = { courseAvailabilityDay: { findFirst, updateMany } } as unknown as Prisma.TransactionClient;
  vi.stubEnv("COURSE_HISTORY_ENABLED", "true");
  try { await finishHistoryReader(tx, job, result, observedAt); }
  finally { vi.unstubAllEnvs(); }
  return updateMany;
}

it.each([
  [4, "America/New_York", "2026-12-26T05:00:00Z"],
  [5, "America/Chicago", "2026-12-25T06:00:00Z"],
  [0, "America/Los_Angeles", "2026-12-30T08:00:00Z"],
] as const)("defers only the sampled date to local midnight for a %i day window", async (days, timeZone, expected) => {
  const update = await settleWindow({ timeZone, result: { historyWindowDaysAhead: days } });
  expect(update).toHaveBeenCalledExactlyOnceWith({
    where: { courseId: "course", playDate: new Date("2026-12-30"), sourceHash: "a".repeat(64),
      providerFamily: "CHRONOGOLF", lastAttemptAt: new Date("2026-12-24T16:00:00Z"), outcome: "READER_PENDING" },
    data: { outcome: "NOT_OPEN", lastAttemptAt: new Date("2026-12-24T16:00:00Z"),
      nextCheckAt: new Date(expected), cooldownUntil: null },
  });
});

it("rejects unproven or already released windows without reporting an empty sheet", async () => {
  const changes: Partial<LocalReaderResult>[] = [
    { historyWindowDaysAhead: 6 }, { historyWindowDaysAhead: -1 }, { historyWindowDaysAhead: 1.5 },
    { historyWindowDaysAhead: 31 }, { historyWindowDaysAhead: undefined }, { status: "NO_AVAILABILITY" },
    { readerVersion: "chronogolf-rendered-v1" }, { pageUrl: "https://www.chronogolf.com/club/sample-golf-club" },
    { jobId: "other" }, { courseKey: "chronogolf:other" }, { evidenceAnchor: undefined },
    { observedAt: "2026-12-24T16:01:00.000Z" },
  ];
  for (const result of changes) {
    const update = await settleWindow({ result });
    expect(update.mock.calls[0][0].data).toMatchObject({ outcome: "READER_ERROR", failures: { increment: 1 } });
  }
  const invalidZone = await settleWindow({ timeZone: "Invalid/Zone" });
  expect(invalidZone.mock.calls[0][0].data.outcome).toBe("READER_ERROR");
});

it("does not settle a stale, mismatched or non-history claim as a calendar window", async () => {
  for (const job of [{ purpose: "ALERT_CHECK" as const }, { purpose: "COURSE_VERIFICATION" as const },
    { teeSearchId: "customer" }, { players: 1 }, { targetDate: "2026-12-31" }]) {
    expect(await settleWindow({ job })).not.toHaveBeenCalled();
  }
  expect(await settleWindow({ stale: true })).not.toHaveBeenCalled();
});
