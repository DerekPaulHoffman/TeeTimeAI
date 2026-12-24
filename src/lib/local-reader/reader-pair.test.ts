import type { LocalReaderJob, Prisma } from "@prisma/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildCourseSupportProviderSnapshotFingerprint } from "@/lib/automation/course-support-provider-fingerprint";
import type { LocalReaderResult } from "./contracts";
import { activeReaderPair, ensureReaderPair, enqueueNextReaderCheck, readVerifiedReaderPair } from "./reader-pair";

const mock = vi.hoisted(() => ({ call: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: { $transaction: mock.call } }));
const runtime = "a".repeat(40);
const origin = Date.parse("2026-12-24T17:00:00.000Z");
const at = (seconds: number) => new Date(origin + seconds * 1000);
const owner = { runtime, requestId: "verification", revision: 7, leaseToken: "current" };
const tuple = { courseId: "outdoor", targetDate: "2026-12-25", players: 1, bookingUrl: "https://fox.tenfore.golf/public-course", notBefore: at(0) };
afterEach(() => { vi.unstubAllEnvs(); vi.resetAllMocks(); });

function fixture(retrospective = false) {
  vi.stubEnv("VERCEL_GIT_COMMIT_SHA", runtime);
  let now = at(1);
  const jobs: LocalReaderJob[] = [];
  const course = {
    id: "outdoor", name: "Public Course", address: null, isPublic: true, website: null,
    detectedPlatform: "CUSTOM", timeZone: "America/New_York", detectedBookingUrl: tuple.bookingUrl, providerFamilyKey: "TENFORE",
    bookingMethod: "PUBLIC_ONLINE", automationEligibility: "NEEDS_REVIEW", automationReason: "OTHER",
    preferences: [] as { id: string }[],
    supportIncident: { id: "incident", cycle: 2, status: retrospective ? "RESOLVED" : "AUTO_INVESTIGATING",
      resolution: retrospective ? "MONITORING_RESTORED" : null, activeBatchId: retrospective ? null : "batch" },
  } as const;
  const fingerprint = buildCourseSupportProviderSnapshotFingerprint(course);
  const request = {
    id: owner.requestId, courseId: course.id, course, targetDateLocal: tuple.targetDate, players: 1,
    releaseSha: retrospective ? "b".repeat(40) : runtime, runtimeVersion: runtime, revision: 7,
    status: retrospective ? "SUCCEEDED" as const : "CHECKING" as const,
    batchIncident: { incidentId: "incident", cycle: 2, batchId: "batch" },
    discoveryAttemptedAt: at(-20), leaseToken: "current", leaseExpiresAt: at(3000), deadlineAt: at(3600),
    completedAt: retrospective ? at(-300) : null, providerSnapshotFingerprint: fingerprint,
  };
  const tx = {
    $queryRaw: async () => [{ now }],
    course: { findUnique: async () => course },
    courseSupportVerificationRequest: { findUnique: async () => request },
    automationRun: { findUnique: async () => ({ status: "RUNNING", promptVersion: "outdoor-reader-reconfirmation-v1", runtimeVersion: runtime, startedAt: at(0) }) },
    localReaderJob: {
      findUnique: async ({ where }: { where: { verificationKey: string } }) => jobs.find(j => j.verificationKey === where.verificationKey),
      upsert: async ({ create, update }: { create: LocalReaderJob; update: unknown }) => {
        expect(update).toEqual({});
        const old = jobs.find(j => j.verificationKey === create.verificationKey);
        if (old) return old;
        const job = { ...create, id: "reader-" + jobs.length, status: "PENDING" as const, readerVersion: null };
        jobs.push(job);
        return job;
      },
    },
  } as unknown as Prisma.TransactionClient;
  mock.call.mockImplementation((fn: (client: Prisma.TransactionClient) => unknown) => fn(tx));

  async function complete(index: number, status: LocalReaderResult["status"] = "NO_AVAILABILITY") {
    const job = jobs[index];
    const claimedAt = at(5 + 30 * index);
    now = at(15 + 30 * index);
    Object.assign(job, { status: "LEASED", deviceId: "signed-reader", claimedAt });
    const result: LocalReaderResult = {
      jobId: job.id, courseKey: "tenfore:public-course", status, evidenceAnchor: "SERVER_CLAIM",
      observedAt: claimedAt.toISOString(), readerVersion: "tenfore-rendered-v5",
      pageTitle: "Public Course", pageUrl: job.bookingUrl, slots: [],
    };
    await enqueueNextReaderCheck(tx, job, result, now);
    Object.assign(job, { status: "COMPLETED", completedAt: now, result,
      readerVersion: result.readerVersion, resultExpiresAt: new Date(+now + 600_000) });
  }
  return { course, request, jobs, tx, complete, advance: (seconds: number) => { now = at(seconds); },
    check: () => activeReaderPair(tuple, owner, false),
    confirm: () => ensureReaderPair({ ...tuple, runtime, requestId: request.id, fingerprint, mode: "retrospective" }),
  };
}

describe("detached reader confirmation", () => {
  it("queues one new signed job after the first succeeds and preserves both through workflow polls", async () => {
    const f = fixture();
    expect(await f.check()).toBeNull();
    await activeReaderPair(tuple, owner, true);
    await activeReaderPair(tuple, owner, true);
    expect(f.jobs).toHaveLength(1);
    expect(await f.check()).toMatchObject({ status: "PENDING" });
    await f.complete(0);
    expect(f.jobs).toHaveLength(2);
    expect(await f.check()).toMatchObject({ status: "PENDING" });
    expect(await f.check()).toMatchObject({ status: "PENDING" });
    await f.complete(1);
    expect(f.jobs).toHaveLength(2);
    for (const job of f.jobs) expect(job).toMatchObject({ teeSearchId: null, scheduleVersion: null, purpose: "COURSE_VERIFICATION" });
    expect(f.jobs[1].sourceContext).toMatchObject({ predecessorId: f.jobs[0].id, step: "SECOND" });
    expect(await f.check()).toMatchObject({ status: "COMPLETED", observedAt: at(35), firstObservedAt: at(5), slots: [] });
    f.advance(800);
    expect(await f.check()).toMatchObject({ status: "TERMINAL" });
    expect(await readVerifiedReaderPair(f.tx, f.request, at(35).toISOString(), at(90)))
      .toEqual({ firstId: "reader-0", secondId: "reader-1", firstObservedAt: at(5).toISOString(), observedAt: at(35).toISOString() });
    expect(await readVerifiedReaderPair(f.tx, f.request, at(5).toISOString(), at(90))).toBeNull();
  });

  it("allows the scheduled receipt to settle after the next tick but never outlive the retrospective reservation", async () => {
    const f = fixture(true);
    expect(await f.confirm()).toMatchObject({ status: "PENDING" });
    await f.complete(0);
    await f.complete(1);
    f.advance(1200);
    expect(await f.confirm()).toMatchObject({ status: "COMPLETED", firstId: "reader-0", secondId: "reader-1" });
    f.advance(2401);
    expect(await f.confirm()).toBeNull();
    expect(f.jobs).toHaveLength(2);
  });

  it.each(["same job", "overlap", "wrong course", "unsigned", "alert", "foreign parser", "changed calendar", "unanchored", "missing successor"])(
    "rejects a %s as proof", async defect => {
      const f = fixture();
      await activeReaderPair(tuple, owner, true);
      await f.complete(0);
      await f.complete(1);
      const [first, second] = f.jobs;
      if (defect === "same job") second.id = first.id;
      if (defect === "overlap") {
        second.claimedAt = first.completedAt;
        Object.assign(second.result!, { observedAt: first.completedAt!.toISOString() });
      }
      if (defect === "wrong course") second.courseId = "other";
      if (defect === "unsigned") second.deviceId = null;
      if (defect === "alert") first.teeSearchId = "unrelated";
      if (defect === "foreign parser") second.requiredParserVersion = 99;
      if (defect === "changed calendar") second.bookingUrl += "&layout=other";
      if (defect === "unanchored") Object.assign(first.result!, { evidenceAnchor: undefined });
      if (defect === "missing successor") f.jobs.pop();
      expect(await f.check()).toMatchObject({ status: "TERMINAL" });
      expect(await readVerifiedReaderPair(f.tx, f.request, at(35).toISOString(), at(90))).toBeNull();
    });

  it("retains a challenge as a terminal result and stops before any second job", async () => {
    const f = fixture();
    await activeReaderPair(tuple, owner, true);
    await f.complete(0, "ACCESS_CHALLENGE");
    expect(f.jobs).toHaveLength(1);
    expect(await f.check()).toMatchObject({ status: "TERMINAL", resultStatus: "ACCESS_CHALLENGE" });
  });

  it("does not create a new job with an obsolete lease, fingerprint or release", async () => {
    const f = fixture();
    expect(await activeReaderPair(tuple, { ...owner, revision: 5 }, true)).toBeNull();
    expect(await activeReaderPair(tuple, { ...owner, leaseToken: "old" }, true)).toBeNull();
    f.request.providerSnapshotFingerprint = "e".repeat(64);
    expect(await activeReaderPair(tuple, owner, true)).toBeNull();
    expect(f.jobs).toHaveLength(0);
    const current = fixture();
    await activeReaderPair(tuple, owner, true);
    vi.stubEnv("VERCEL_GIT_COMMIT_SHA", "c".repeat(40));
    await current.complete(0);
    expect(current.jobs).toHaveLength(1);
  });

  it("stops a retrospective when demand appears between the two checks", async () => {
    const f = fixture(true);
    await f.confirm();
    f.course.preferences.push({ id: "active" });
    await f.complete(0);
    expect(f.jobs).toHaveLength(1);
    expect(await f.confirm()).toBeNull();
  });
});
