import { beforeEach, describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";

const mocks = vi.hoisted(() => ({
  findUnique: vi.fn(), lockedFind: vi.fn(), updateMany: vi.fn(), clock: vi.fn(),
  serialized: vi.fn(), finishHistoryReader: vi.fn(), releaseHistorySlots: vi.fn(), releaseObservation: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: { localReaderJob: { findUnique: mocks.findUnique } } }));
vi.mock("@/lib/automation/course-monitoring", () => ({ runSerializedCourseMonitoringWrite: mocks.serialized }));
vi.mock("@/lib/automation/course-history-reader", () => ({ finishHistoryReader: mocks.finishHistoryReader }));
vi.mock("@/lib/automation/provider-request-lease", () => ({ releaseHistorySlots: mocks.releaseHistorySlots }));
vi.mock("@/lib/automation/provider-execution-marker", () => ({
  releaseCourseProviderObservationInTransaction: mocks.releaseObservation,
}));
import { settleInvalidHistoryResult } from "./invalid-history-result";

const now = new Date("2026-12-28T07:13:48Z");
const job = {
  id: "history", courseId: "course", courseKey: "chronogolf:fixture", purpose: "COURSE_HISTORY",
  teeSearchId: null, status: "LEASED", leaseToken: "token", deviceId: "reader",
  claimedAt: new Date("2026-12-28T07:13:22Z"), leaseExpiresAt: new Date("2026-12-28T07:16:22Z"),
  jobExpiresAt: new Date("2026-12-28T07:17:22Z"),
  bookingUrl: "https://www.chronogolf.com/club/fixture?date=2026-12-29&step=teetimes",
};
const input = {
  jobId: "history", leaseToken: "token", receivedAt: now, deviceRequestAt: now,
  payload: { jobId: "history", courseKey: job.courseKey, pageUrl: "https://evil.invalid/PRIVATE", slots: "PRIVATE" },
};
const transaction = { localReaderJob: { findUnique: mocks.lockedFind, updateMany: mocks.updateMany }, $queryRaw: mocks.clock };

describe("invalid detached history result settlement", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.findUnique.mockResolvedValue({ courseId: "course" });
    mocks.lockedFind.mockResolvedValue({ ...job });
    mocks.clock.mockResolvedValue([{ currentTime: now }]);
    mocks.updateMany.mockResolvedValue({ count: 1 });
    mocks.serialized.mockImplementation(async (_id, worker) => worker(transaction));
  });

  it("fails only the exact detached claim and atomically releases its slots without accepting evidence", async () => {
    expect(await settleInvalidHistoryResult(input)).toBe(true);
    expect(mocks.serialized).toHaveBeenCalledWith("course", expect.any(Function));
    expect(mocks.updateMany).toHaveBeenCalledExactlyOnceWith({
      where: { id: "history", courseId: "course", purpose: "COURSE_HISTORY", teeSearchId: null,
        status: "LEASED", leaseToken: "token", deviceId: "reader", claimedAt: job.claimedAt,
        leaseExpiresAt: { gt: now }, jobExpiresAt: { gt: now } },
      data: { status: "FAILED", result: Prisma.DbNull, resultExpiresAt: null, completedAt: now,
        leaseToken: null, leaseExpiresAt: null, readerVersion: "server-invalid-history-v1" },
    });
    expect(mocks.finishHistoryReader).toHaveBeenCalledWith(transaction, job, expect.objectContaining({
      status: "READER_ERROR", pageUrl: job.bookingUrl, slots: [], readerVersion: "server-invalid-history-v1",
    }), now);
    expect(JSON.stringify(mocks.finishHistoryReader.mock.calls)).not.toContain("PRIVATE");
    expect(mocks.releaseHistorySlots).toHaveBeenCalledExactlyOnceWith(transaction, "token");
    expect(mocks.releaseObservation).toHaveBeenCalledWith(transaction, expect.objectContaining({
      courseId: "course", leaseToken: "token", observationStartedAt: job.claimedAt,
    }));
  });

  it.each([
    { purpose: "ALERT_CHECK" }, { purpose: "COURSE_VERIFICATION" }, { purpose: "OFFICIAL_SOURCE_DISCOVERY" },
    { teeSearchId: "customer-search" }, { courseId: "different-course" }, { courseKey: "chronogolf:other" },
    { leaseToken: "new-token" }, { status: "COMPLETED" }, { status: "PENDING" }, { deviceId: null },
    { claimedAt: null }, { claimedAt: new Date(+now + 1000) }, { leaseExpiresAt: now }, { jobExpiresAt: now },
    { bookingUrl: "https://evil.invalid/" },
  ])("cannot settle a different, expired or unverified claim: %j", async change => {
    mocks.lockedFind.mockResolvedValueOnce({ ...job, ...change });
    expect(await settleInvalidHistoryResult(input)).toBe(false);
    expect(mocks.updateMany).not.toHaveBeenCalled();
    expect(mocks.finishHistoryReader).not.toHaveBeenCalled();
    expect(mocks.releaseHistorySlots).not.toHaveBeenCalled();
    expect(mocks.releaseObservation).not.toHaveBeenCalled();
  });

  it.each([
    { payload: { ...input.payload, jobId: "different-job" } }, { payload: null }, { payload: [] },
    { leaseToken: "" }, { deviceRequestAt: new Date(+now - 60_001) }, { deviceRequestAt: new Date(NaN) },
  ])("does no database work without the exact authenticated receipt envelope: %j", async change => {
    expect(await settleInvalidHistoryResult({ ...input, ...change })).toBe(false);
    expect(mocks.findUnique).not.toHaveBeenCalled();
  });

  it("does not release capacity when another completion wins the compare-and-set", async () => {
    mocks.updateMany.mockResolvedValueOnce({ count: 0 });
    expect(await settleInvalidHistoryResult(input)).toBe(false);
    expect(mocks.finishHistoryReader).not.toHaveBeenCalled();
    expect(mocks.releaseHistorySlots).not.toHaveBeenCalled();
    expect(mocks.releaseObservation).not.toHaveBeenCalled();
  });

  it("propagates failure inside the same transaction before claiming settlement succeeded", async () => {
    mocks.finishHistoryReader.mockRejectedValueOnce(new Error("backoff write failed"));
    await expect(settleInvalidHistoryResult(input)).rejects.toThrow("backoff write failed");
    expect(mocks.releaseHistorySlots).not.toHaveBeenCalled();
    expect(mocks.releaseObservation).not.toHaveBeenCalled();
  });
});
