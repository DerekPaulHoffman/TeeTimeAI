// @vitest-environment node
import { randomUUID } from "node:crypto";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";
import { expect, it, vi } from "vitest";

let client: PrismaClient;
vi.mock("@/lib/prisma", () => ({ prisma: client }));
const url = process.env.READER_PAIR_TEST_DATABASE_URL;

// Dedicated empty local database. Exercise the actual two claims, authenticated
// result service, ownership transitions and subsequent unattended tick together.
it.skipIf(!url)("settles two independent calendar reads and leaves customer and incident state alone", async () => {
  const parsed = new URL(url!);
  if (parsed.hostname !== "127.0.0.1" || parsed.pathname !== "/reader_pair_test") throw Error("Isolated reader database required");
  client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url! }) });
  const runtime = "a".repeat(40);
  vi.stubEnv("VERCEL_GIT_COMMIT_SHA", runtime);
  try {
    const { claimNextLocalReaderJob, completeLocalReaderJob, getLocalReaderCourseVerification, queueLocalReaderCourseVerification } = await import("./service");
    const { buildCourseSupportProviderSnapshotFingerprint } = await import("@/lib/automation/course-support-provider-fingerprint");
    const { reconfirmLegacyOutdoorReaders } = await import("@/lib/automation/outdoor-reader-reconfirmation");
    const { readVerifiedReaderPair } = await import("./reader-pair");
    expect(await client.course.count()).toBe(0);
    const bookingUrl = "https://fox.tenfore.golf/public-course";
    const old = new Date(Date.now() - 600_000);
    const targetDate = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
    const reader = { deviceId: randomUUID(), readerVersion: "1.13.50", buildId: "fixture",
      capabilities: [{ key: "TENFORE_RENDERED", parserVersion: 2 }] };
    const pair = async () => {
      const ids: string[] = [];
      for (const step of ["FIRST", "SECOND"]) {
        const claim = await claimNextLocalReaderJob(reader);
        if (!claim || !("targetDate" in claim) || claim.courseKey !== "tenfore:public-course") throw Error("Missing " + step);
        const row = await client.localReaderJob.findUniqueOrThrow({ where: { id: claim.id } });
        expect(row.sourceContext).toMatchObject({ kind: "READER_PAIR_V1", step, predecessorId: ids[0] ?? null });
        ids.push(row.id);
        const now = new Date();
        await completeLocalReaderJob({
          jobId: claim.id, leaseToken: claim.leaseToken, receivedAt: now, deviceRequestAt: now,
          result: { jobId: claim.id, courseKey: claim.courseKey, status: "NO_AVAILABILITY",
            observedAt: now.toISOString(), pageUrl: claim.bookingUrl, pageTitle: "Public Course", slots: [], readerVersion: "tenfore-rendered-v5" },
        });
      }
      return ids;
    };
    for (const legacy of [true, false]) {
      const name = "Public Course";
      const releaseSha = legacy ? "b".repeat(40) : runtime;
      const course = await client.course.create({ data: {
        googlePlaceId: randomUUID(), name, latitude: 41, longitude: -73, timeZone: "America/New_York",
        stateCode: "CT", isPublic: true, detectedBookingUrl: bookingUrl, providerFamilyKey: "TENFORE",
        monitoringMode: "LOCAL_READER_ONLY", bookingMethod: "PUBLIC_ONLINE",
        offerings: { create: { kind: "OUTDOOR", publicAccessStatus: "PUBLIC" } },
        monitoringStatus: { create: { reference: randomUUID(), state: legacy ? "HEALTHY" : "AUTO_INVESTIGATING", lastSuccessfulAt: old } },
      } });
      const courseId = course.id;
      const batch = await client.courseSupportBatch.create({ data: {
        ownerThreadId: randomUUID(), reference: randomUUID(), providerFamilyKey: "TENFORE", failureFingerprint: "test",
        status: legacy ? "SUCCEEDED" : "VERIFYING", completedAt: legacy ? old : null,
        leaseToken: randomUUID(), leaseExpiresAt: new Date(Date.now() + 600_000), heartbeatAt: new Date(), baseSha: releaseSha, releaseSha,
      } });
      const incident = await client.courseSupportIncident.create({ data: {
        courseId, reference: randomUUID(), kind: "NEEDS_ADAPTER", courseNameSnapshot: name, platformSnapshot: "UNKNOWN",
        status: legacy ? "RESOLVED" : "AUTO_INVESTIGATING", activeBatchId: legacy ? null : batch.id,
        resolution: legacy ? "MONITORING_RESTORED" : null, resolvedAt: legacy ? old : null, activeRealSearchCount: 0,
      } });
      const providerSnapshotFingerprint = buildCourseSupportProviderSnapshotFingerprint(course);
      const evidence = { schemaVersion: 1, kind: "PROVIDER_VERIFICATION", providerExecution: true, runtimeVersion: releaseSha,
        releaseSha, outcome: "NO_MATCH", observedAt: old.toISOString(), adapterKey: "LOCAL_READER:TENFORE", providerSnapshotFingerprint };
      const attached = await client.courseSupportBatchIncident.create({ data: {
        batchId: batch.id, courseId, incidentId: incident.id, cycle: incident.cycle,
        result: legacy ? "RESTORED" : "PENDING", ...(legacy ? { verifiedAt: old, proofSnapshot: evidence } : {}),
      } });
      const leaseToken = randomUUID();
      const request = await client.courseSupportVerificationRequest.create({ data: {
        batchIncidentId: attached.id, courseId, targetDateLocal: targetDate, timeZone: course.timeZone,
        status: legacy ? "SUCCEEDED" : "CHECKING", releaseSha, runtimeVersion: releaseSha,
        ...(legacy ? { completedAt: old, evidence, outcome: "NO_MATCH" } : { leaseToken, leaseExpiresAt: batch.leaseExpiresAt }),
        deadlineAt: batch.leaseExpiresAt, discoveryAttemptedAt: old, platformSnapshot: course.detectedPlatform,
        providerFamilyKeySnapshot: "TENFORE", bookingMethodSnapshot: course.bookingMethod,
        automationEligibilitySnapshot: course.automationEligibility, automationReasonSnapshot: course.automationReason,
        providerSnapshotFingerprint, providerSnapshotAt: new Date(),
      } });
      if (legacy) {
        const { loadOperatorReaderReconfirmation } = await import("@/lib/operator/reader-reconfirmation");
        const pending = () => loadOperatorReaderReconfirmation(client, [courseId], new Date());
        expect(await pending()).toEqual(new Set([courseId]));
        await reconfirmLegacyOutdoorReaders(client, runtime);
        const ids = await pair();
        expect(await pending()).toEqual(new Set([courseId]));
        await reconfirmLegacyOutdoorReaders(client, runtime);
        await reconfirmLegacyOutdoorReaders(client, runtime);
        expect(await pending()).toEqual(new Set());
        const receipt = await client.automationRun.findUniqueOrThrow({ where: { id: "outdoor-reader-reconfirmation-" + request.id } });
        expect(receipt).toMatchObject({ status: "COMPLETED", outcome: "outdoor_reader_reconfirmed",
          audit: { observations: ids.map(jobId => ({ jobId })) } });
      } else {
        const input = { courseId, bookingUrl, targetDate, players: 1, notBefore: old,
          confirmation: { requestId: request.id, runtime, revision: request.revision, leaseToken } };
        await queueLocalReaderCourseVerification(input);
        expect(await getLocalReaderCourseVerification(input)).toMatchObject({ status: "PENDING" });
        const ids = await pair();
        const proof = await getLocalReaderCourseVerification(input);
        if (proof?.status !== "COMPLETED") throw Error("Missing pair proof");
        expect(await readVerifiedReaderPair(client, { ...request, course }, proof.observedAt.toISOString(), new Date()))
          .toMatchObject({ firstId: ids[0], secondId: ids[1] });
        const { confirmation, ...standalone } = input;
        expect(confirmation.runtime).toBe(runtime);
        expect(await getLocalReaderCourseVerification(standalone)).toBeNull();
      }
      expect(await client.localReaderJob.count({ where: { courseId, status: "COMPLETED", teeSearchId: null } })).toBe(2);
      expect(await client.courseSupportIncident.findUnique({ where: { id: incident.id } })).toEqual(incident);
    }
    expect(await client.teeSearch.count()).toBe(0);
    expect(await client.searchEmailDelivery.count()).toBe(0);
  } finally {
    vi.unstubAllEnvs();
    await client.$disconnect();
  }
}, 30000);
