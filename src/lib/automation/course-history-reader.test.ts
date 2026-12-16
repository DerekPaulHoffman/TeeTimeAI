// @vitest-environment node
import type { Prisma } from "@prisma/client";
import { expect, it, vi } from "vitest";
import { CHRONOGOLF_READ_CLIENTS } from "@/lib/course-discovery/chronogolf-source";
import { historyCooldown, queueHistoryRead } from "./course-history-reader";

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
    localReaderAgent: { findFirst: async () => ({ capabilities: [{ key: "CHRONOGOLF_RENDERED", parserVersion: 1 }] }) }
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

it("keeps the server and the affected club on hold during authentication backoff", () => {
  const now = new Date();
  expect(historyCooldown("CHRONOGOLF", "held", now, true).OR).toContainEqual({ courseId: "held" });
  expect(historyCooldown("CHRONOGOLF", "held", now, false).OR).toBeUndefined();
  expect(historyCooldown("TEEITUP", "held", now, true).OR).toBeUndefined();
});
