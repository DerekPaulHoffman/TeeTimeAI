import type { Prisma } from "@prisma/client";
import { describe, expect, it, vi } from "vitest";
import { getLocalReaderCourseKey, getLocalReaderJobUrl } from "@/lib/local-reader/course-key";
import { loadOperatorReaderReconfirmation } from "./reader-reconfirmation";

function fixture(retrospective = false) {
  const now = new Date("2030-01-02T15:00:00Z"), runtime = "a".repeat(40), fingerprint = "b".repeat(64);
  const at = (seconds: number) => new Date(+now + seconds * 1000);
  const url = "https://www.chronogolf.com/club/sample-golf-club", key = getLocalReaderCourseKey(url)!;
  const floor = at(retrospective ? -180 : -600);
  const firstAt = at(retrospective ? -120 : -420), secondAt = at(retrospective ? -60 : -360);
  const pair = { firstId: "first", secondId: "second", firstObservedAt: firstAt.toISOString(), observedAt: secondAt.toISOString() };
  const metadata = { id: "request", courseId: "course", completedAt: at(-240), updatedAt: at(-230), discoveryAttemptedAt: at(-600),
    releaseSha: runtime, runtimeVersion: runtime, outcome: "NO_MATCH", targetDateLocal: "2030-01-02", players: 2,
    providerSnapshotFingerprint: fingerprint, providerSnapshotAt: at(-590),
    batchIncident: { incidentId: "incident", cycle: 1, result: "RESTORED", verifiedAt: at(-230) },
    course: { detectedBookingUrl: url, updatedAt: at(-1200), supportIncident: { id: "incident", cycle: 1, revision: 3 },
      monitoringStatus: { revision: 4 } } };
  const evidence: Record<string, unknown> = { kind: "PROVIDER_VERIFICATION", providerExecution: true,
    adapterKey: "LOCAL_READER:CHRONOGOLF_RENDERED", runtimeVersion: runtime, releaseSha: runtime,
    providerSnapshotFingerprint: fingerprint, outcome: "NO_MATCH", observedAt: retrospective ? at(-300).toISOString() : pair.observedAt,
    ...(!retrospective ? { readerPair: pair } : {}) };
  const firstCompleted = new Date(+firstAt + 1000), secondCompleted = new Date(+secondAt + 1000);
  const jobs = [pair.firstId, pair.secondId].map((jobId, index) => ({ id: jobId, courseId: "course", teeSearchId: null,
    purpose: "COURSE_VERIFICATION", status: "COMPLETED", courseKey: key, targetDate: "2030-01-02", players: 2,
    bookingUrl: getLocalReaderJobUrl(key, "2030-01-02", 2, url), deviceId: "signed-device",
    createdAt: index === 0 ? floor : firstCompleted, claimedAt: index === 0 ? new Date(+firstAt - 1000) : new Date(+firstCompleted + 1000),
    completedAt: index === 0 ? firstCompleted : secondCompleted, jobExpiresAt: new Date(+secondAt + 120000),
    sourceContext: { kind: "READER_PAIR_V1", courseId: "course", bookingUrl: url, targetDate: "2030-01-02", players: 2,
      requestId: "request", runtime, fingerprint, mode: retrospective ? "retrospective" : "active", notBefore: floor.toISOString(),
      step: index === 0 ? "FIRST" : "SECOND", predecessorId: index === 0 ? null : pair.firstId },
    result: { jobId, courseKey: key, status: "NO_AVAILABILITY", evidenceAnchor: "SERVER_CLAIM",
      observedAt: index === 0 ? pair.firstObservedAt : pair.observedAt, pageUrl: url, pageTitle: "Sample Golf Club",
      slots: [], readerVersion: "fixture-reader" },
  }));
  const audit = { schemaVersion: 1, courseId: "course", requestId: "request", incidentId: "incident", cycle: 1,
    incidentRevision: 3, monitoringRevision: 4, courseUpdatedAt: metadata.course.updatedAt.toISOString(), sourceFingerprint: fingerprint,
    bookingUrl: url, targetDate: "2030-01-02", players: 2, runtime, notBefore: floor.toISOString(),
    deadlineAt: new Date(+floor + 40 * 60000).toISOString(), legacyCompletedAt: metadata.completedAt.toISOString(),
    checkedAt: at(-20).toISOString(), outcome: "NO_MATCH", readerVersion: "fixture-reader", availabilityCount: 0,
    observations: [{ jobId: pair.firstId, observedAt: pair.firstObservedAt }, { jobId: pair.secondId, observedAt: pair.observedAt }] };
  const run = { id: "outdoor-reader-reconfirmation-request", promptVersion: "outdoor-reader-reconfirmation-v1",
    status: "COMPLETED", outcome: "outdoor_reader_reconfirmed", runtimeVersion: runtime, completedAt: at(-20), audit };
  const requests = vi.fn(async ({ select }: { select: Record<string, unknown> }) => select.evidence
    ? [{ id: metadata.id, updatedAt: metadata.updatedAt, evidence }] : [metadata]);
  const runs = vi.fn(async () => retrospective ? [run] : []), readers = vi.fn(async () => jobs);
  const db = { courseSupportVerificationRequest: { findMany: requests }, automationRun: { findMany: runs },
    localReaderJob: { findMany: readers } } as unknown as Prisma.TransactionClient;
  return { now, metadata, evidence, pair, jobs, audit, run, requests, runs, readers,
    load: () => loadOperatorReaderReconfirmation(db, ["course"], now), db };
}

describe("recent detached reader reconfirmation", () => {
  it("does no extra reads for ordinary fleet rows", async () => {
    const f = fixture();
    expect(await loadOperatorReaderReconfirmation(f.db, [], f.now)).toEqual(new Set());
    expect(f.requests).not.toHaveBeenCalled(); expect(f.readers).not.toHaveBeenCalled(); expect(f.runs).not.toHaveBeenCalled();
  });
  it("accepts only the two exact independent signed active readings", async () => {
    const f = fixture();
    expect(await f.load()).toEqual(new Set());
    expect(f.runs).not.toHaveBeenCalled();
    expect(f.readers).toHaveBeenCalledWith(expect.objectContaining({ where: { id: { in: ["first", "second"] } } }));
    const query = f.requests.mock.calls[0][0] as unknown as { where: { completedAt: { gte: Date; lte: Date } }; take: number };
    expect(query.where.completedAt).toEqual({ gte: new Date(+f.now - 7 * 86400000), lte: f.now });
    expect(query.take).toBe(1025);
    expect((f.requests.mock.calls[0][0] as unknown as { where: { course: object } }).where.course).not.toHaveProperty("preferences");
  });
  it("permits a delayed active admission only when both jobs agree on a floor after discovery", async () => {
    const f = fixture(), floor = new Date(+f.metadata.discoveryAttemptedAt + 1000);
    for (const job of f.jobs) job.sourceContext.notBefore = floor.toISOString();
    f.jobs[0].createdAt = floor;
    expect(await f.load()).toEqual(new Set());
    f.jobs[1].sourceContext.notBefore = new Date(+floor + 1).toISOString();
    expect(await f.load()).toEqual(new Set(["course"]));
  });
  it.each(["one-job", "same-job", "same-time", "not-signed", "other-request", "wrong-source", "wrong-predecessor", "early-second", "wrong-creation", "late-result"])
    ("withholds restored coverage for %s", async scenario => {
      const f = fixture();
      if (scenario === "one-job") f.jobs.pop();
      if (scenario === "same-job") f.pair.secondId = f.pair.firstId;
      if (scenario === "same-time") f.pair.observedAt = f.pair.firstObservedAt;
      if (scenario === "not-signed") f.jobs[0].result.evidenceAnchor = "NONE";
      if (scenario === "other-request") f.jobs[1].sourceContext.requestId = "other";
      if (scenario === "wrong-source") f.jobs[1].sourceContext.fingerprint = "c".repeat(64);
      if (scenario === "wrong-predecessor") f.jobs[1].sourceContext.predecessorId = "other";
      if (scenario === "early-second") f.jobs[1].claimedAt = f.jobs[0].claimedAt;
      if (scenario === "wrong-creation") f.jobs[1].createdAt = new Date(+f.jobs[0].completedAt - 1);
      if (scenario === "late-result") f.jobs[1].completedAt = new Date(+f.now + 1);
      expect(await f.load()).toEqual(new Set(["course"]));
    });
  it("keeps a legacy single-read restoration pending without its exact retrospective receipt", async () => {
    const f = fixture(true); f.runs.mockResolvedValue([]);
    expect(await f.load()).toEqual(new Set(["course"]));
    expect(f.readers).not.toHaveBeenCalled();
  });
  it("accepts a retrospective receipt only with its named signed pair", async () => {
    const f = fixture(true);
    expect(await f.load()).toEqual(new Set());
    f.jobs.pop();
    expect(await f.load()).toEqual(new Set(["course"]));
  });
  it.each(["failed", "revision", "course-change", "completion", "source", "request", "mode"])
    ("rejects retrospective %s drift", async scenario => {
      const f = fixture(true);
      if (scenario === "failed") f.run.status = "FAILED";
      if (scenario === "revision") f.audit.incidentRevision++;
      if (scenario === "course-change") f.audit.courseUpdatedAt = f.now.toISOString();
      if (scenario === "completion") f.audit.checkedAt = f.now.toISOString();
      if (scenario === "source") f.audit.sourceFingerprint = "c".repeat(64);
      if (scenario === "request") f.audit.requestId = "other";
      if (scenario === "mode") f.jobs[1].sourceContext.mode = "active";
      expect(await f.load()).toEqual(new Set(["course"]));
    });
});
