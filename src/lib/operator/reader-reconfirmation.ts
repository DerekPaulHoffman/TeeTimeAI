import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { localReaderResultSchema } from "@/lib/local-reader/contracts";
import { getLocalReaderCourseKey, getLocalReaderJobUrl, isAllowedLocalReaderUrl } from "@/lib/local-reader/course-key";

const week = 7 * 86400000;
const id = z.string().min(1).max(128), iso = z.iso.datetime(), hash = z.string().regex(/^[a-f0-9]{64}$/);
const pairSchema = z.object({ firstId: id, secondId: id, firstObservedAt: iso, observedAt: iso }).strict();
const contextSchema = z.object({ kind: z.literal("READER_PAIR_V1"), courseId: id, bookingUrl: z.url(),
  targetDate: z.iso.date(), players: z.number().int().min(1).max(4), requestId: id,
  runtime: z.string().regex(/^[a-f0-9]{40}$/), fingerprint: hash, mode: z.enum(["active", "retrospective"]),
  notBefore: iso, step: z.enum(["FIRST", "SECOND"]), predecessorId: id.nullable() }).strict();
const record = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value)
  ? value as Record<string, unknown> : {};
const clock = (value: unknown): value is Date => value instanceof Date && Number.isFinite(+value);
const requestFields = { id: true, courseId: true, completedAt: true, updatedAt: true, discoveryAttemptedAt: true,
  releaseSha: true, runtimeVersion: true, outcome: true, targetDateLocal: true, players: true,
  providerSnapshotFingerprint: true, providerSnapshotAt: true,
  batchIncident: { select: { incidentId: true, cycle: true, result: true, verifiedAt: true } },
  course: { select: { detectedBookingUrl: true, updatedAt: true,
    supportIncident: { select: { id: true, cycle: true, revision: true } },
    monitoringStatus: { select: { revision: true } } } },
} satisfies Prisma.CourseSupportVerificationRequestSelect;
const jobFields = { id: true, courseId: true, teeSearchId: true, purpose: true, status: true,
  courseKey: true, targetDate: true, players: true, bookingUrl: true, deviceId: true,
  createdAt: true, claimedAt: true, completedAt: true, jobExpiresAt: true, result: true, sourceContext: true,
} satisfies Prisma.LocalReaderJobSelect;
type Request = Prisma.CourseSupportVerificationRequestGetPayload<{ select: typeof requestFields }>;
type Job = Prisma.LocalReaderJobGetPayload<{ select: typeof jobFields }>;
type Binding = { courseId: string; requestId: string; bookingUrl: string; targetDate: string; players: number;
  runtime: string; fingerprint: string; mode: "active" | "retrospective"; notBefore: string };
type Pair = z.infer<typeof pairSchema>;
export type ReconfirmationDatabase = Pick<Prisma.TransactionClient, "courseSupportVerificationRequest" | "automationRun" | "localReaderJob">;

/** Read stored signed results only. Distinct IDs alone do not prove two reads. */
export function validOperatorReaderPair(pair: Pair, binding: Binding, jobs: readonly Job[], now: Date) {
  if (pair.firstId === pair.secondId || jobs.length !== 2 || new Set(jobs.map(job => job.id)).size !== 2) return false;
  const first = jobs.find(job => job.id === pair.firstId), second = jobs.find(job => job.id === pair.secondId);
  const firstContext = contextSchema.safeParse(first?.sourceContext);
  const firstAt = Date.parse(pair.firstObservedAt), secondAt = Date.parse(pair.observedAt), minimum = Date.parse(binding.notBefore);
  const floor = firstContext.success ? Date.parse(firstContext.data.notBefore) : NaN;
  const key = getLocalReaderCourseKey(binding.bookingUrl);
  if (!first || !second || !key || !firstContext.success || !Number.isFinite(minimum) || !Number.isFinite(floor) ||
      floor < minimum || binding.mode === "retrospective" && floor !== minimum || firstAt < floor || firstAt >= secondAt || secondAt > +now ||
      !clock(first.completedAt) || !clock(second.claimedAt) || +second.createdAt !== +first.completedAt ||
      +second.claimedAt <= +first.completedAt) return false;
  return [first, second].every((job, index) => {
    const context = contextSchema.safeParse(job.sourceContext), result = localReaderResultSchema.safeParse(job.result);
    const expected = index === 0 ? pair.firstObservedAt : pair.observedAt;
    return context.success && Object.entries(binding).filter(([field]) => field !== "notBefore").every(([field, value]) =>
      context.data[field as keyof typeof context.data] === value) && context.data.notBefore === firstContext.data.notBefore &&
      context.data.step === (index === 0 ? "FIRST" : "SECOND") && context.data.predecessorId === (index === 0 ? null : first.id) &&
      job.courseId === binding.courseId && job.teeSearchId === null && job.purpose === "COURSE_VERIFICATION" &&
      job.status === "COMPLETED" && !!job.deviceId && job.courseKey === key && job.targetDate === binding.targetDate && job.players === binding.players &&
      job.bookingUrl === getLocalReaderJobUrl(key, binding.targetDate, binding.players, binding.bookingUrl) &&
      clock(job.claimedAt) && clock(job.completedAt) && +job.createdAt >= floor && +job.createdAt <= +job.claimedAt &&
      +job.claimedAt <= Date.parse(expected) && Date.parse(expected) <= +job.completedAt &&
      +job.completedAt <= +job.jobExpiresAt && +job.completedAt <= +now && result.success &&
      result.data.evidenceAnchor === "SERVER_CLAIM" && result.data.jobId === job.id && result.data.courseKey === key &&
      result.data.observedAt === expected && ["AVAILABLE", "NO_AVAILABILITY"].includes(result.data.status) &&
      isAllowedLocalReaderUrl(key, result.data.pageUrl) && result.data.slots.every(slot =>
        slot.startsAtLocal.startsWith(binding.targetDate + "T") && slot.minimumPlayers <= binding.players && slot.availableSpots >= binding.players);
  });
}

/** No reads for ordinary fleet rows. The only extra history is the last seven
 * days of exact detached reader restorations, followed by their named jobs. */
export async function loadOperatorReaderReconfirmation(database: ReconfirmationDatabase, courseIds: string[], now: Date) {
  const pending = new Set<string>();
  if (!courseIds.length) return pending;
  const requests = await database.courseSupportVerificationRequest.findMany({
    where: { courseId: { in: courseIds }, status: "SUCCEEDED", outcome: { in: ["MATCH_FOUND", "NO_MATCH"] },
      completedAt: { gte: new Date(+now - week), lte: now },
      AND: [{ evidence: { path: ["kind"], equals: "PROVIDER_VERIFICATION" } },
        { evidence: { path: ["adapterKey"], string_starts_with: "LOCAL_READER:" } }],
      course: { supportIncident: { status: "RESOLVED", resolution: "MONITORING_RESTORED",
        activeRealSearchCount: 0, activeBatchId: null, decisionAt: null, resolvedAt: { gte: new Date(+now - week), lte: now } },
        monitoringStatus: { state: "HEALTHY" } },
      batchIncident: { result: "RESTORED", batch: { status: { in: ["SUCCEEDED", "PARTIAL"] }, searchDispatches: { none: {} } } } },
    orderBy: [{ completedAt: "desc" }, { id: "desc" }], take: 1025, select: requestFields,
  });
  if (requests.length > 1024) throw new Error("READ_FAILED");
  const latest = new Map<string, Request>();
  for (const request of requests) if (!latest.has(request.courseId)) latest.set(request.courseId, request);
  if (!latest.size) return pending;
  const selected = [...latest.values()];
  for (const request of selected) pending.add(request.courseId);
  const payloads = await database.courseSupportVerificationRequest.findMany({ where: { id: { in: selected.map(r => r.id) } },
    select: { id: true, updatedAt: true, evidence: true } });
  const payloadById = new Map(payloads.map(row => [row.id, row]));
  const legacy = selected.filter(request => payloadById.has(request.id) && !record(payloadById.get(request.id)?.evidence).readerPair);
  const audits = legacy.length ? await database.automationRun.findMany({
    where: { id: { in: legacy.map(r => "outdoor-reader-reconfirmation-" + r.id) },
      promptVersion: "outdoor-reader-reconfirmation-v1", status: "COMPLETED", outcome: "outdoor_reader_reconfirmed" },
    select: { id: true, promptVersion: true, status: true, outcome: true, runtimeVersion: true, completedAt: true, audit: true },
  }) : [];
  const bindings: { request: Request; pair: Pair; binding: Binding }[] = [];
  for (const request of selected) {
    const payload = payloadById.get(request.id), evidence = record(payload?.evidence), incident = request.course.supportIncident;
    if (!payload || +payload.updatedAt !== +request.updatedAt || !clock(request.completedAt) || !incident ||
        incident.id !== request.batchIncident.incidentId || incident.cycle !== request.batchIncident.cycle ||
        !clock(request.batchIncident.verifiedAt) || request.batchIncident.verifiedAt < request.completedAt ||
        !request.course.detectedBookingUrl || request.course.updatedAt > request.providerSnapshotAt ||
        request.runtimeVersion !== request.releaseSha || evidence.kind !== "PROVIDER_VERIFICATION" || evidence.providerExecution !== true ||
        typeof evidence.adapterKey !== "string" || !evidence.adapterKey.startsWith("LOCAL_READER:") ||
        evidence.runtimeVersion !== request.releaseSha || evidence.releaseSha !== request.releaseSha ||
        evidence.providerSnapshotFingerprint !== request.providerSnapshotFingerprint || evidence.outcome !== request.outcome) continue;
    let pair = pairSchema.safeParse(evidence.readerPair);
    let mode: Binding["mode"] = "active", runtime = request.releaseSha, targetDate = request.targetDateLocal;
    let notBefore = request.discoveryAttemptedAt?.toISOString() ?? "";
    if (evidence.readerPair !== undefined) {
      if (!pair.success || evidence.observedAt !== pair.data.observedAt || Date.parse(pair.data.observedAt) > +request.completedAt) continue;
    } else {
      const run = audits.find(row => row.id === "outdoor-reader-reconfirmation-" + request.id), audit = record(run?.audit);
      const observations = Array.isArray(audit.observations) ? audit.observations.map(record) : [];
      pair = pairSchema.safeParse({ firstId: observations[0]?.jobId, secondId: observations[1]?.jobId,
        firstObservedAt: observations[0]?.observedAt, observedAt: observations[1]?.observedAt });
      if (!pair.success || observations.length !== 2 || !run || run.status !== "COMPLETED" ||
          run.promptVersion !== "outdoor-reader-reconfirmation-v1" || run.outcome !== "outdoor_reader_reconfirmed" ||
          audit.schemaVersion !== 1 || audit.courseId !== request.courseId || audit.requestId !== request.id ||
          audit.incidentId !== incident.id || audit.cycle !== incident.cycle || audit.incidentRevision !== incident.revision ||
          audit.monitoringRevision !== request.course.monitoringStatus?.revision || audit.courseUpdatedAt !== request.course.updatedAt.toISOString() ||
          audit.sourceFingerprint !== request.providerSnapshotFingerprint || audit.bookingUrl !== request.course.detectedBookingUrl ||
          audit.players !== request.players || audit.legacyCompletedAt !== request.completedAt.toISOString() ||
          typeof audit.runtime !== "string" || !/^[a-f0-9]{40}$/.test(audit.runtime) || run.runtimeVersion !== audit.runtime ||
          !clock(run.completedAt) || audit.checkedAt !== run.completedAt.toISOString() || run.completedAt > now ||
          !["MATCH_FOUND", "NO_MATCH"].includes(String(audit.outcome)) || typeof audit.notBefore !== "string" ||
          typeof audit.deadlineAt !== "string" || Date.parse(audit.deadlineAt) - Date.parse(audit.notBefore) !== 40 * 60000 ||
          Date.parse(audit.notBefore) < +request.completedAt || +run.completedAt >= Date.parse(audit.deadlineAt) || typeof audit.targetDate !== "string" ||
          !/^\d{4}-\d{2}-\d{2}$/.test(audit.targetDate) || Date.parse(pair.data.observedAt) > +run.completedAt) continue;
      mode = "retrospective"; runtime = audit.runtime; targetDate = audit.targetDate; notBefore = audit.notBefore;
    }
    if (pair.success) bindings.push({ request, pair: pair.data, binding: { courseId: request.courseId, requestId: request.id,
      bookingUrl: request.course.detectedBookingUrl, targetDate, players: request.players, runtime,
      fingerprint: request.providerSnapshotFingerprint, mode, notBefore } });
  }
  const jobIds = [...new Set(bindings.flatMap(({ pair }) => [pair.firstId, pair.secondId]))];
  const jobs = jobIds.length ? await database.localReaderJob.findMany({ where: { id: { in: jobIds } }, select: jobFields }) : [];
  for (const { request, pair, binding } of bindings) {
    if (validOperatorReaderPair(pair, binding, jobs.filter(job => job.id === pair.firstId || job.id === pair.secondId), now)) {
      pending.delete(request.courseId);
    }
  }
  return pending;
}
