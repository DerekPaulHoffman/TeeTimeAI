// @vitest-environment node
import type { Prisma } from "@prisma/client";
import { expect, it, vi } from "vitest";
import { CHRONOGOLF_READ_CLIENTS } from "@/lib/course-discovery/chronogolf-source";
import { historyCooldown, historyTimeoutDelay, matchesExpiredHistoryAttempt, queueHistoryRead } from "./course-history-reader";

const getRecipe = vi.hoisted(() => vi.fn());
vi.mock("@/lib/course-discovery/service", () => ({ getActiveAccessRecipeInTransaction: getRecipe }));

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
