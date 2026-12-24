import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/cron/course-history/route";
import { getCourseHistory } from "@/lib/course-profiles/history";
import { fetchCourseTeeSheet } from "./course-provider-read";
import { claimProviderRequestLease, releaseProviderRequestLease } from "./provider-request-lease";
import { claimNextLocalReaderJob, completeLocalReaderJob } from "@/lib/local-reader/service";
import { settleInvalidHistoryResult } from "@/lib/local-reader/invalid-history-result";

const url = process.env.COURSE_HISTORY_TEST_DATABASE_URL;
let db: PrismaClient;
vi.mock("@/lib/prisma", () => ({ get prisma() { return db; } }));
vi.mock("./course-provider-read", () => ({ fetchCourseTeeSheet: vi.fn() }));

describe.skipIf(!url)("scheduled history on isolated Postgres", () => {
  const id = randomUUID();
  const bookingBaseUrl = "https://foreupsoftware.com/index.php/booking/21017#/teetimes";
  const course = { id, name: "Sample Club", timeZone: "America/New_York", countryCode: "US",
    latitude: 41, longitude: -73, bookingWindowDaysAhead: 0, detectedBookingUrl: bookingBaseUrl,
    providerFamilyKey: "FOREUP", detectedPlatform: "FOREUP" as const,
    bookingMetadata: { scheduleId: 6654, bookingBaseUrl }, isPublic: true,
    bookingAccessMode: "PUBLIC_SIGNED_OUT" as const, automationEligibility: "ALLOWED" as const,
    bookingMethod: "PUBLIC_ONLINE" as const };
  const request = () => GET(new Request("https://localhost/api/cron/course-history", {
    headers: { authorization: "Bearer local" }
  }));
  const tick = async () => (await request()).json();
  const read = vi.mocked(fetchCourseTeeSheet);

  beforeAll(async () => {
    const parsed = new URL(url!);
    if (parsed.hostname !== "127.0.0.1" || parsed.pathname !== "/history") throw new Error("Use isolated history database");
    db = new PrismaClient({ adapter: new PrismaPg({ connectionString: url! }) });
    vi.stubEnv("CRON_SECRET", "local");
    vi.stubEnv("DATABASE_URL", url!);
    vi.stubEnv("COURSE_HISTORY_ENABLED", "false");
    for (const suffix of ["", "-reader", "-private", "-broken"]) {
      await db.course.create({ data: { ...course, id: id + suffix,
        isPublic: suffix !== "-private", monitoringMode: suffix === "-reader" ? "LOCAL_READER_ONLY" : "AUTOMATIC",
        monitoringStatus: { create: { reference: id + suffix, state: suffix === "-broken" ? "DEGRADED_RETRYING" : "HEALTHY" } }
      } });
    }
  });
  afterAll(async () => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    if (!db) return;
    await db.course.deleteMany({ where: { id: { startsWith: id } } });
    await db.$disconnect();
  });

  it("yields history capacity across browser requests until the alert job completes or expires", async () => {
    const job = await db.localReaderJob.create({ data: { courseId: id, purpose: "RECIPE_CHECK",
      courseKey: "recipe:" + id, targetDate: "2030-01-02", players: 1, bookingUrl: bookingBaseUrl,
      jobExpiresAt: new Date(Date.now() + 60_000) } });
    try {
      expect(await claimProviderRequestLease("FOREUP", true)).toBeNull();
      await db.localReaderJob.update({ where: { id: job.id }, data: { status: "LEASED" } });
      expect(await claimProviderRequestLease("FOREUP", true)).toBeNull();
      const foreground = await claimProviderRequestLease("FOREUP");
      expect(foreground).toBeTruthy();
      await releaseProviderRequestLease(foreground!);
      await db.localReaderJob.update({ where: { id: job.id }, data: { jobExpiresAt: new Date(Date.now() - 1) } });
      const background = await claimProviderRequestLease("FOREUP", true);
      expect(background?.globalSlot).toBe(1);
      await releaseProviderRequestLease(background!);
    } finally {
      await db.localReaderJob.delete({ where: { id: job.id } });
    }
  });

  it("honors the secret, flag, leases, daily limits and eligibility without creating searches", async () => {
    expect((await GET(new Request("https://localhost"))).status).toBe(401);
    expect(await tick()).toEqual({ enabled: false });
    vi.stubEnv("COURSE_HISTORY_ENABLED", "true");
    vi.useFakeTimers({ toFake: ["Date"] });
    const today = new Date("2026-11-07T12:00:00Z");
    vi.setSystemTime(today);
    const lease = await claimProviderRequestLease("FOREUP");
    expect(lease).toBeTruthy();
    try {
      expect(await tick()).toMatchObject({ due: 1, skipped: 1 });
      expect(read).not.toHaveBeenCalled();
    } finally {
      await releaseProviderRequestLease(lease!);
    }
    read.mockImplementation(async (_, date, players, discover, options) => {
      if (players !== 2 || discover || !options?.onSharedFacilityDetected) throw new Error("Invalid request");
      return { targetDateStatus: "OPEN", bookingWindowEvidence: null,
        slots: ["09", "10"].map(h => ({ courseId: id, sourceId: "slot-" + h,
          startsAt: date.toISOString().slice(0, 10) + "T" + h + ":00", availableSpots: 4,
          priceCents: 6100, holes: 18, bookingUrl: bookingBaseUrl })) };
    });
    for (const d of [7, 14, 21]) {
      vi.setSystemTime(new Date(Date.UTC(2026, 10, d, 12)));
      expect(await tick()).toMatchObject({ checked: 1 });
      expect(await tick()).toMatchObject({ due: 0 });
      vi.setSystemTime(new Date(Date.UTC(2026, 10, d, 12, 11)));
      expect(await tick()).toMatchObject({ checked: 1 });
    }
    expect(read).toHaveBeenCalledTimes(6);
    expect(await db.teeTimeMatch.count({ where: { courseId: id } })).toBe(0);
    expect(await db.coursePreference.count({ where: { courseId: id } })).toBe(0);
    expect(await getCourseHistory(course, new Date("2026-12-01"))).toMatchObject({
      status: "ready", scheduled: { checks: 6, playDates: 3 }, eighteen: { typical: 6100 },
      foursomes: { count: 6 }, repeats: { count: 6, total: 6 }
    });

    // Failures, pauses and changes in eligibility must leave the prior samples intact.
    vi.setSystemTime(new Date("2026-11-21T12:30:00Z"));
    read.mockRejectedValueOnce({ status: 429, retryAfter: 7200 });
    expect(await tick()).toMatchObject({ cooling: 1 });
    vi.setSystemTime(new Date("2026-11-21T13:31:00Z"));
    expect(await tick()).toMatchObject({ due: 0 });
    vi.setSystemTime(new Date("2026-11-21T15:00:00Z"));
    read.mockResolvedValueOnce({ slots: [], reservationsPaused: true, bookingWindowEvidence: null, targetDateStatus: "OPEN" });
    expect(await tick()).toMatchObject({ closed: 1 });
    const row = await db.courseAvailabilityDay.findFirstOrThrow({ where: { courseId: id, playDate: new Date("2026-11-21") } });
    expect(row.successfulReads).toBe(2);
    expect(JSON.stringify(row.observations)).not.toContain("missingSince");
    vi.setSystemTime(new Date("2026-11-22T12:00:00Z"));
    read.mockImplementationOnce(async () => {
      await db.course.update({ where: { id }, data: { isPublic: false } });
      return { slots: [], targetDateStatus: "OPEN", bookingWindowEvidence: null };
    });
    expect(await tick()).toMatchObject({ skipped: 1 });
    expect(await db.courseAvailabilityDay.count({ where: { courseId: id } })).toBe(3);
  }, 30000);

  it("keeps signed history separate from alerts, honors leases and rejects stale results", async () => {
    vi.useRealTimers();
    vi.stubEnv("COURSE_HISTORY_ENABLED", "true");
    const reader = { deviceId: id, readerVersion: "1.13.8", buildId: "history-test",
      capabilities: [{ key: "CHRONOGOLF_RENDERED" as const, parserVersion: 1 }] };
    const link = "https://www.chronogolf.com/club/sample-golf-club";
    const courseId = id + "-calendar";
    await db.course.create({ data: { ...course, id: courseId, detectedBookingUrl: link, bookingWindowDaysAhead: 7,
      providerFamilyKey: "CHRONOGOLF", detectedPlatform: "CHRONOGOLF",
      bookingMetadata: { clubId: 123, courseIds: ["abc"], bookingBaseUrl: link },
      monitoringStatus: { create: { reference: courseId, state: "HEALTHY" } }
    } });
    await db.localReaderAgent.create({ data: { ...reader, lastSeenAt: new Date() } });
    const calls = read.mock.calls.length;
    const until = new Date(Date.now() + 3600000);
    const sibling = { courseId: id + "-broken", playDate: new Date() };
    await db.courseAvailabilityDay.create({ data: {
      ...sibling, sourceHash: "test", providerFamily: "CHRONOGOLF", observations: [],
      lastAttemptAt: new Date(), nextCheckAt: until, cooldownUntil: until, outcome: "RATE_LIMIT"
    } });
    expect(await tick()).toMatchObject({ queued: 0 });
    await db.courseAvailabilityDay.updateMany({ where: { courseId: sibling.courseId }, data: { outcome: "ACCESS_CHALLENGE" } });
    expect(await tick()).toMatchObject({ queued: 0 });
    // A server authentication failure on the sibling keeps only that course on hold for the reader.
    await db.courseAvailabilityDay.updateMany({ where: { courseId: sibling.courseId }, data: { outcome: "AUTH" } });
    expect(await tick()).toMatchObject({ queued: 1 });
    expect(await tick()).toMatchObject({ queued: 0 });
    expect(read.mock.calls.length).toBe(calls);
    const lock = await claimProviderRequestLease("CHRONOGOLF");
    try {
      expect(await claimNextLocalReaderJob(reader)).toBeNull();
    } finally { await releaseProviderRequestLease(lock!); }
    const complete = async (stale: boolean) => {
      const job = await claimNextLocalReaderJob(reader);
      if (!job || "purpose" in job) throw new Error("Missing signed calendar job");
      expect(await claimProviderRequestLease("CHRONOGOLF")).toBeNull();
      if (stale) await db.course.update({ where: { id: courseId }, data: { isPublic: false } });
      const now = new Date();
      const result = { jobId: job.id, courseKey: job.courseKey, pageUrl: job.bookingUrl, pageTitle: "Sample Club",
        readerVersion: reader.readerVersion, observedAt: now.toISOString(), status: "AVAILABLE" as const,
        slots: [{ startsAtLocal: job.targetDate + "T23:55:00", holes: [18 as const], minimumPlayers: 1,
          availableSpots: 4, timeLabel: "11:55 PM", priceCents: 4100, cartIncluded: true }] };
      const input = { jobId: job.id, leaseToken: job.leaseToken, receivedAt: now, deviceRequestAt: now, result };
      await expect(completeLocalReaderJob({ ...input, leaseToken: "wrong" })).rejects.toThrow();
      await expect(completeLocalReaderJob(input)).resolves.toMatchObject({ searchId: null });
      await expect(completeLocalReaderJob(input)).rejects.toThrow();
      const stored = await db.localReaderJob.findUniqueOrThrow({ where: { id: job.id } });
      expect(stored).toMatchObject({ purpose: "COURSE_HISTORY", result: null, verificationKey: null, teeSearchId: null });
      expect(await db.providerRequestLease.count({ where: { leaseToken: job.leaseToken } })).toBe(0);
      return db.courseAvailabilityDay.findUniqueOrThrow({ where: {
        courseId_playDate: { courseId, playDate: new Date(job.targetDate) }
      } });
    };
    const checked = await complete(false);
    expect(checked).toMatchObject({ successfulReads: 1, outcome: "CHECKED" });
    expect(checked.observations).toHaveLength(1);
    expect(JSON.stringify(checked.observations)).not.toMatch(/four|eighteen|4100|https/u);
    expect(await tick()).toMatchObject({ queued: 1 });
    const invalid = await claimNextLocalReaderJob(reader);
    if (!invalid || "purpose" in invalid) throw new Error("Missing history claim");
    const badReport = { jobId: invalid.id, leaseToken: invalid.leaseToken, receivedAt: new Date(),
      deviceRequestAt: new Date(), payload: { jobId: invalid.id, courseKey: invalid.courseKey, slots: "invalid" } };
    expect(await settleInvalidHistoryResult(badReport)).toBe(true);
    expect(await settleInvalidHistoryResult(badReport)).toBe(false);
    expect(await db.localReaderJob.findUnique({ where: { id: invalid.id } })).toMatchObject({
      status: "FAILED", leaseToken: null, result: null, teeSearchId: null,
    });
    expect(await db.courseAvailabilityDay.findUnique({ where: {
      courseId_playDate: { courseId, playDate: new Date(invalid.targetDate) }
    } })).toMatchObject({ outcome: "READER_ERROR", successfulReads: 0, observations: [] });
    expect(await db.providerRequestLease.count({ where: { leaseToken: invalid.leaseToken } })).toBe(0);
    expect(await tick()).toMatchObject({ queued: 1 });
    expect(await complete(true)).toMatchObject({ successfulReads: 0, observations: [] });
    expect(await db.teeTimeMatch.count({ where: { courseId } })).toBe(0);
    const alias = "sample-golf-course";
    const root = "https://" + alias + ".book.teeitup.com/";
    const teeId = id + "-directory";
    await db.course.create({ data: { ...course, id: teeId, detectedBookingUrl: root, bookingWindowDaysAhead: 7,
      providerFamilyKey: "TEEITUP", detectedPlatform: "TEEITUP",
      bookingMetadata: { aliases: [alias], bookingBaseUrl: root },
      monitoringStatus: { create: { reference: teeId, state: "HEALTHY" } }
    } });
    read.mockRejectedValueOnce({ status: 404 });
    expect(await tick()).toMatchObject({ failed: 1, queued: 0 });
    // No TeeItUp capability yet. Do not send a job or continue hitting the missing directory.
    expect(await tick()).toMatchObject({ queued: 0 });
    const teeReader = { ...reader, capabilities: [{ key: "TEEITUP_RENDERED" as const, parserVersion: 2 }] };
    await db.localReaderAgent.update({ where: { deviceId: id }, data: { capabilities: teeReader.capabilities } });
    expect(await tick()).toMatchObject({ queued: 1 });
    const pending = await db.localReaderJob.findFirstOrThrow({ where: { courseId: teeId } });
    expect(pending.courseKey).toBe("teeitup:sample-golf-course.book.teeitup.com:root");
    expect(pending.bookingUrl).toContain(root + "?date=" + pending.targetDate);
    const abandoned = await claimNextLocalReaderJob(teeReader);
    expect(abandoned?.id).toBe(pending.id);
    const leased = await db.localReaderJob.findUniqueOrThrow({ where: { id: pending.id } });
    expect(+leased.leaseExpiresAt! - +leased.claimedAt!).toBe(65_000);
    const expired = new Date(Date.now() - 1);
    await db.localReaderJob.update({ where: { id: pending.id }, data: { leaseExpiresAt: expired } });
    await db.providerRequestLease.updateMany({ where: { leaseToken: leased.leaseToken! }, data: { leaseExpiresAt: expired } });
    expect(await claimNextLocalReaderJob(teeReader)).toBeNull();
    const resumed = await claimProviderRequestLease("TEEITUP", true);
    expect(resumed?.globalSlot).toBe(1);
    await releaseProviderRequestLease(resumed!);
    await db.courseAvailabilityDay.updateMany({ where: { courseId: teeId, outcome: "READER_PENDING" },
      data: { nextCheckAt: new Date(0) } });
    await db.localReaderAgent.delete({ where: { deviceId: id } });
    expect(await tick()).toMatchObject({ queued: 0 });
    expect(await db.courseAvailabilityDay.findFirst({ where: { courseId: teeId, outcome: "READER_TIMEOUT" } }))
      .toMatchObject({ successfulReads: 0 });
  }, 30000);
});
