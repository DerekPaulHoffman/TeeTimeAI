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
    const { getCourseLocalDate } = await import("@/lib/courses/inventory-horizon");
    const old = new Date(Date.now() - 600_000);
    const targetDate = getCourseLocalDate(new Date(), "America/New_York");
    const reader = { deviceId: randomUUID(), readerVersion: "1.13.50", buildId: "fixture",
      capabilities: [{ key: "TENFORE_RENDERED", parserVersion: 2 }, { key: "MEMBERSPORTS_RENDERED", parserVersion: 1 }] };
    const pair = async (group = false, fail?: "READER_ERROR" | "ACCESS_CHALLENGE" | "PAGE_MISMATCH") => {
      const ids: string[] = [];
      for (const step of (fail ? ["FIRST"] : ["FIRST", "SECOND"])) {
        const claim = await claimNextLocalReaderJob(reader);
        if (!claim || !("targetDate" in claim) || (claim.courseKey !== "tenfore:public-course" && claim.courseKey !== "membersports:7128:8903")) throw Error("Missing " + step);
        const row = await client.localReaderJob.findUniqueOrThrow({ where: { id: claim.id } });
        expect(row.sourceContext).toMatchObject({ kind: "READER_PAIR_V1", step, predecessorId: ids[0] ?? null });
        ids.push(row.id);
        if (group && !fail) expect(row.targetDate > targetDate).toBe(true);
        const now = new Date();
        await completeLocalReaderJob({
          jobId: claim.id, leaseToken: claim.leaseToken, receivedAt: now, deviceRequestAt: now,
          result: { jobId: claim.id, courseKey: claim.courseKey, status: fail ?? "NO_AVAILABILITY",
            observedAt: now.toISOString(), pageUrl: claim.bookingUrl, pageTitle: "Public Course", slots: [], readerVersion: group ? "membersports-rendered-v1" : "tenfore-rendered-v5" },
        });
      }
      return ids;
    };
    for (const scenario of ["legacy", "active", "group", "ACCESS_CHALLENGE", "PAGE_MISMATCH", "repeated"] as const) {
      const legacy = scenario !== "active", group = legacy && scenario !== "legacy";
      const bookingUrl = group ? "https://app.membersports.com/tee-times/7128/8903/0/8/0" : "https://fox.tenfore.golf/public-course";
      const providerFamilyKey = group ? "MEMBERSPORTS" : "TENFORE";
      const name = "Public Course";
      const releaseSha = legacy ? "b".repeat(40) : runtime;
      const course = await client.course.create({ data: {
        googlePlaceId: randomUUID(), name, latitude: 41, longitude: -73, timeZone: "America/New_York",
        stateCode: "CT", isPublic: true, detectedBookingUrl: bookingUrl, providerFamilyKey,
        monitoringMode: "LOCAL_READER_ONLY", bookingMethod: "PUBLIC_ONLINE",
        offerings: { create: { kind: "OUTDOOR", publicAccessStatus: "PUBLIC" } },
        monitoringStatus: { create: { reference: randomUUID(), state: legacy ? "HEALTHY" : "AUTO_INVESTIGATING", lastSuccessfulAt: old } },
      } });
      const courseId = course.id;
      const batch = await client.courseSupportBatch.create({ data: {
        ownerThreadId: randomUUID(), reference: randomUUID(), providerFamilyKey, failureFingerprint: "test",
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
        releaseSha, outcome: "NO_MATCH", observedAt: old.toISOString(), adapterKey: "LOCAL_READER:" + providerFamilyKey, providerSnapshotFingerprint };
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
        providerFamilyKeySnapshot: providerFamilyKey, bookingMethodSnapshot: course.bookingMethod,
        automationEligibilitySnapshot: course.automationEligibility, automationReasonSnapshot: course.automationReason,
        providerSnapshotFingerprint, providerSnapshotAt: new Date(),
      } });
      if (legacy) {
        const { loadOperatorReaderReconfirmation } = await import("@/lib/operator/reader-reconfirmation");
        const pending = () => loadOperatorReaderReconfirmation(client, [courseId], new Date());
        expect(await pending()).toEqual(new Set([courseId]));
        await reconfirmLegacyOutdoorReaders(client, runtime);
        if (group) {
          await pair(true, scenario === "group" || scenario === "repeated" ? "READER_ERROR" : scenario);
          await reconfirmLegacyOutdoorReaders(client, runtime);
          expect(await pending()).toEqual(new Set([courseId]));
          expect(await client.automationRun.findUnique({ where: { id: "outdoor-reader-reconfirmation-" + request.id } }))
            .toMatchObject({ status: "FAILED", outcome: "reader_reconfirmation_failed", audit: { failure: "READER_TERMINAL" } });
          await reconfirmLegacyOutdoorReaders(client, runtime);
          if (scenario === "ACCESS_CHALLENGE" || scenario === "PAGE_MISMATCH" || scenario === "repeated") {
            if (scenario === "repeated") {
              await pair(true, "READER_ERROR");
              await reconfirmLegacyOutdoorReaders(client, runtime);
              await reconfirmLegacyOutdoorReaders(client, runtime);
            }
            expect(await pending()).toEqual(new Set([courseId]));
            expect(await client.localReaderJob.count({ where: { courseId } })).toBe(scenario === "repeated" ? 2 : 1);
            expect(await client.courseSupportIncident.findUnique({ where: { id: incident.id } })).toEqual(incident);
            continue;
          }
        }
        const ids = await pair(group);
        expect(await pending()).toEqual(new Set([courseId]));
        await reconfirmLegacyOutdoorReaders(client, runtime);
        await reconfirmLegacyOutdoorReaders(client, runtime);
        expect(await pending()).toEqual(new Set());
        const receipt = await client.automationRun.findUniqueOrThrow({ where: {
          id: (group ? "outdoor-reader-date-" : "outdoor-reader-reconfirmation-") + request.id,
        } });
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
      expect(await client.localReaderJob.count({ where: { courseId, status: "COMPLETED", teeSearchId: null } })).toBe(group ? 3 : 2);
      expect(await client.courseSupportIncident.findUnique({ where: { id: incident.id } })).toEqual(incident);
    }
    expect(await client.teeSearch.count()).toBe(0);
    expect(await client.searchEmailDelivery.count()).toBe(0);
  } finally {
    vi.unstubAllEnvs();
    await client.$disconnect();
  }
}, 30000);
