import { createHash } from "node:crypto";
import type { CourseSupportVerificationRequest, LocalReaderJob, Prisma } from "@prisma/client";
import { z } from "zod";
import { buildCourseSupportProviderSnapshotFingerprint } from "@/lib/automation/course-support-provider-fingerprint";
import { getAutomationRuntimeVersion } from "@/lib/automation/runtime-version";
import { getCourseLocalDate } from "@/lib/courses/inventory-horizon";
import { prisma } from "@/lib/prisma";
import { getRequiredLocalReaderCapability } from "./capabilities";
import { localReaderResultSchema, validateLocalReaderResultForJob, type LocalReaderResult } from "./contracts";
import { getLocalReaderCourse, getLocalReaderCourseKey, getLocalReaderCourseRules, getLocalReaderJobUrl } from "./course-key";
import { buildLocalReaderSlots } from "./reader-slots";

// These jobs never share the replaceable course/date key or an alert's identity.
// Both steps are append-only, including after lease loss and workflow retries.
const pair = z.object({
  kind: z.literal("READER_PAIR_V1"),
  courseId: z.string().min(1),
  bookingUrl: z.string().url(),
  targetDate: z.string().date(),
  players: z.number().int().min(1).max(4),
  requestId: z.string().min(1),
  runtime: z.string().regex(/^[a-f0-9]{40}$/),
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  mode: z.enum(["active", "retrospective"]),
  notBefore: z.string().datetime(),
  step: z.enum(["FIRST", "SECOND"]),
  predecessorId: z.string().nullable(),
}).strict();

type Context = z.infer<typeof pair>;
export type ReaderPairInput = Omit<Context, "kind" | "step" | "predecessorId" | "notBefore"> & { notBefore: Date };
export type PairOwner = { requestId: string; runtime: string; revision: number; leaseToken: string };
type DB = Prisma.TransactionClient;
const lifetime = 5 * 60_000;

function key(input: ReaderPairInput, step: Context["step"]) {
  return createHash("sha256").update(JSON.stringify([
    "READER_PAIR_V1", input.mode, input.runtime, input.requestId, input.fingerprint,
    input.courseId, input.bookingUrl, input.targetDate, input.players, step,
  ])).digest("hex");
}

async function source(tx: DB, input: ReaderPairInput, now: Date, owner?: PairOwner) {
  const request = await tx.courseSupportVerificationRequest.findUnique({
    where: { id: input.requestId },
    include: {
      course: { include: {
        supportIncident: { select: { id: true, cycle: true, status: true, activeBatchId: true, resolution: true } },
        preferences: { where: { teeSearch: { status: { in: ["ACTIVE", "PAUSED"] } } }, take: 11,
          select: { teeSearch: { select: { status: true, trafficClass: true, checkStatus: true, date: true } } } },
      } },
      batchIncident: { select: { incidentId: true, cycle: true, batchId: true } },
    },
  });
  const course = request?.course;
  const incident = course?.supportIncident;
  if (!request || !course?.isPublic || course.id !== input.courseId || !incident ||
      incident.id !== request.batchIncident.incidentId || incident.cycle !== request.batchIncident.cycle ||
      (course.detectedBookingUrl ?? course.website) !== input.bookingUrl ||
      request.providerSnapshotFingerprint !== input.fingerprint ||
      buildCourseSupportProviderSnapshotFingerprint(course) !== input.fingerprint ||
      request.players !== input.players || !(input.notBefore <= now)) return null;
  if (input.mode === "active") {
    if (request.releaseSha !== input.runtime || request.runtimeVersion !== input.runtime ||
        !request.discoveryAttemptedAt || input.notBefore < request.discoveryAttemptedAt ||
        request.targetDateLocal !== input.targetDate || request.deadlineAt <= now ||
        incident.activeBatchId !== request.batchIncident.batchId ||
        !["CHECKING", "RETRYABLE_FAILED"].includes(request.status) ||
        (owner && (request.status !== "CHECKING" || request.revision !== owner.revision ||
          !request.leaseExpiresAt || request.leaseExpiresAt <= now || request.leaseToken !== owner.leaseToken))) return null;
  } else if (request.status !== "SUCCEEDED" || !request.completedAt || request.completedAt >= input.notBefore ||
      incident.status !== "RESOLVED" || incident.resolution !== "MONITORING_RESTORED" || incident.activeBatchId ||
      now.getTime() - input.notBefore.getTime() > 40 * 60_000) return null;

  if (input.mode === "retrospective") {
    const today = getCourseLocalDate(now, course.timeZone);
    if (course.preferences.length > 10 || course.preferences.some(({ teeSearch }) =>
      !teeSearch || teeSearch.status !== "PAUSED" || teeSearch.trafficClass !== "TEST" || teeSearch.checkStatus !== "STOPPED" ||
      teeSearch.date.toISOString().slice(0, 10) >= today)) return null;
    const select = { status: true, runtimeVersion: true, startedAt: true, promptVersion: true, outcome: true, audit: true };
    let checkpoint = await tx.automationRun.findUnique({
      where: { id: "outdoor-reader-reconfirmation-" + input.requestId }, select,
    });
    if (checkpoint?.status === "FAILED" && checkpoint.outcome === "reader_reconfirmation_failed" &&
        getLocalReaderCourseKey(input.bookingUrl)?.startsWith("membersports:")) {
      const prior = checkpoint.audit;
      if (!prior || typeof prior !== "object" || Array.isArray(prior) || prior.failure !== "READER_TERMINAL" ||
          prior.bookingUrl !== input.bookingUrl || prior.sourceFingerprint !== input.fingerprint ||
          typeof prior.targetDate !== "string" || prior.targetDate >= input.targetDate) return null;
      checkpoint = await tx.automationRun.findUnique({ where: { id: "outdoor-reader-date-" + input.requestId }, select });
      const next = checkpoint?.audit;
      if (!next || typeof next !== "object" || Array.isArray(next) || next.targetDate !== input.targetDate ||
          next.sourceFingerprint !== input.fingerprint || next.requestId !== input.requestId || !next.priorReaderError) return null;
    }
    if (!checkpoint || checkpoint.status !== "RUNNING" || checkpoint.runtimeVersion !== input.runtime ||
        checkpoint.promptVersion !== "outdoor-reader-reconfirmation-v1" ||
        checkpoint.startedAt.getTime() !== input.notBefore.getTime()) return null;
  }
  return bindCourse(input, course);
}

function bindCourse(input: ReaderPairInput, course: { name: string; address: string | null }) {
  const courseKey = getLocalReaderCourseKey(input.bookingUrl);
  const reader = courseKey && getLocalReaderCourse(courseKey, course.name, course.address);
  if (!courseKey || !reader) return null;
  const capability = getRequiredLocalReaderCapability(courseKey, course.name, input.bookingUrl);
  return {
    courseKey, reader, capability,
    bookingUrl: getLocalReaderJobUrl(courseKey, input.targetDate, input.players, input.bookingUrl),
  };
}

type Source = NonNullable<Awaited<ReturnType<typeof source>>>;

async function enqueue(tx: DB, input: ReaderPairInput, binding: Source, now: Date, previous?: LocalReaderJob) {
  const context = pair.parse({
    ...input, notBefore: input.notBefore.toISOString(), kind: "READER_PAIR_V1",
    step: previous ? "SECOND" : "FIRST", predecessorId: previous?.id ?? null,
  });
  const verificationKey = key(input, context.step);
  return tx.localReaderJob.upsert({
    where: { verificationKey },
    create: {
      teeSearchId: null, scheduleVersion: null, purpose: "COURSE_VERIFICATION",
      courseId: input.courseId, targetDate: input.targetDate, players: input.players,
      courseKey: binding.courseKey, bookingUrl: binding.bookingUrl,
      requiredCapabilityKey: binding.capability.key, requiredParserVersion: binding.capability.parserVersion,
      createdAt: now, jobExpiresAt: new Date(now.getTime() + lifetime),
      verificationKey, sourceContext: context,
    },
    update: {},
  });
}

function matches(job: LocalReaderJob, input: ReaderPairInput, binding: Source, previous?: LocalReaderJob) {
  const parsed = pair.safeParse(job.sourceContext);
  if (!parsed.success) return false;
  const context = parsed.data;
  const expected = key(input, previous ? "SECOND" : "FIRST");
  const fence = new Date(context.notBefore);
  return job.purpose === "COURSE_VERIFICATION" && job.teeSearchId === null && job.scheduleVersion === null &&
    job.verificationKey === expected && key({ ...context, notBefore: fence }, context.step) === expected &&
    context.predecessorId === (previous?.id ?? null) && job.id !== previous?.id &&
    fence >= input.notBefore && job.createdAt >= fence &&
    (!previous || (previous.completedAt && job.createdAt >= previous.completedAt)) &&
    job.courseId === input.courseId && job.targetDate === input.targetDate && job.players === input.players &&
    job.courseKey === binding.courseKey && job.bookingUrl === binding.bookingUrl &&
    job.requiredCapabilityKey === binding.capability.key && job.requiredParserVersion === binding.capability.parserVersion;
}

// Called in the same transaction as the authenticated first completion. The
// reader cannot claim the second job until that transaction has committed.
export async function enqueueNextReaderCheck(tx: DB, job: LocalReaderJob, result: LocalReaderResult, now: Date) {
  if (job.teeSearchId || !job.sourceContext || !["AVAILABLE", "NO_AVAILABILITY"].includes(result.status)) return;
  const parsed = pair.safeParse(job.sourceContext);
  if (!parsed.success || parsed.data.step !== "FIRST" || parsed.data.runtime !== getAutomationRuntimeVersion()) return;
  const { courseId, bookingUrl, players, targetDate, requestId, runtime, fingerprint, mode, notBefore } = parsed.data;
  const input = { courseId, bookingUrl, players, targetDate, requestId, runtime, fingerprint, mode, notBefore: new Date(notBefore) };
  const binding = await source(tx, input, now);
  if (!binding || !matches(job, input, binding) || !job.deviceId || job.status !== "LEASED" ||
      !job.claimedAt || job.claimedAt < job.createdAt || job.claimedAt > now || job.jobExpiresAt <= now ||
      result.jobId !== job.id || result.courseKey !== job.courseKey || result.evidenceAnchor !== "SERVER_CLAIM" ||
      result.observedAt !== job.claimedAt.toISOString()) return;
  await enqueue(tx, input, binding, now, job);
}

// A second poll of a single row cannot complete this function. Validate both
// authenticated observations, including course-specific calendar constraints.
function observation(job: LocalReaderJob, input: ReaderPairInput, binding: Source, now: Date, previous?: LocalReaderJob) {
  const expired = { status: "TERMINAL" as const, observedAt: job.jobExpiresAt, readerVersion: null, resultStatus: "EXPIRED" as const };
  if (!matches(job, input, binding, previous) || job.createdAt > now) return expired;
  if (job.status === "PENDING" || job.status === "LEASED") {
    return job.jobExpiresAt > now ? { status: "PENDING" as const, pairExpiresAt: job.jobExpiresAt } : expired;
  }
  if (job.status !== "COMPLETED" || !job.deviceId || !job.claimedAt || !job.completedAt || job.completedAt > now ||
      job.completedAt >= job.jobExpiresAt || job.claimedAt < job.createdAt || job.claimedAt > job.completedAt ||
      (previous?.completedAt && job.claimedAt <= previous.completedAt) ||
      !job.resultExpiresAt || job.resultExpiresAt <= job.completedAt ||
      (input.mode === "active" && job.resultExpiresAt <= now)) return expired;
  const parsed = localReaderResultSchema.safeParse(job.result);
  if (!parsed.success || parsed.data.evidenceAnchor !== "SERVER_CLAIM" || parsed.data.readerVersion !== job.readerVersion ||
      parsed.data.observedAt !== job.claimedAt.toISOString()) return expired;
  const result = parsed.data;
  try {
    validateLocalReaderResultForJob({
      id: job.id, courseKey: binding.courseKey, targetDate: input.targetDate, players: input.players,
      requestedAt: job.createdAt.toISOString(), expiresAt: job.jobExpiresAt.toISOString(),
      courseName: binding.reader.courseName, bookingUrl: binding.bookingUrl,
      cardTextIncludes: [...binding.reader.cardTextIncludes], courseRules: getLocalReaderCourseRules(binding.courseKey),
      requiredCapability: binding.capability,
    }, result);
  } catch { return expired; }
  if (result.status !== "AVAILABLE" && result.status !== "NO_AVAILABILITY") {
    return { status: "TERMINAL" as const, observedAt: job.claimedAt, readerVersion: result.readerVersion, resultStatus: result.status };
  }
  return { status: "READ" as const, observedAt: job.claimedAt, result };
}

async function read(tx: DB, input: ReaderPairInput, binding: Source, now: Date) {
  const first = await tx.localReaderJob.findUnique({ where: { verificationKey: key(input, "FIRST") } });
  if (!first) return null;
  const a = observation(first, input, binding, now);
  if (a.status !== "READ") return a;
  const second = await tx.localReaderJob.findUnique({ where: { verificationKey: key(input, "SECOND") } });
  // A committed success without its successor is a stopped handoff, never a
  // reason to run the first check again or manufacture a new completion.
  if (!second || !first.resultExpiresAt || (second.completedAt && second.completedAt >= first.resultExpiresAt) ||
      (second.readerVersion && first.readerVersion !== second.readerVersion)) {
    return { status: "TERMINAL" as const, observedAt: a.observedAt, readerVersion: null, resultStatus: "EXPIRED" as const };
  }
  const b = observation(second, input, binding, now, first);
  if (b.status !== "READ") return b;
  return {
    status: "COMPLETED" as const, observedAt: b.observedAt, firstObservedAt: a.observedAt,
    firstId: first.id, secondId: second.id, readerVersion: b.result.readerVersion,
    slots: buildLocalReaderSlots(input.courseId, b.result),
  };
}

// MemberSports can show only siblings on a sparse day. A failed group read
// permits one different date for engineering, never an empty-day inference.
export async function signedGroupReaderError(
  tx: DB, input: ReaderPairInput, course: { name: string; address: string | null }, failedAt: Date,
) {
  if (input.mode !== "retrospective") return null;
  const binding = bindCourse(input, course);
  if (!binding?.courseKey.startsWith("membersports:")) return null;
  const first = await tx.localReaderJob.findUnique({ where: { verificationKey: key(input, "FIRST") } });
  if (!first || first.bookingUrl !== binding.bookingUrl || !first.bookingUrl.endsWith("/" + input.targetDate) ||
      !first.completedAt || !first.claimedAt || first.completedAt > failedAt ||
      pair.safeParse(first.sourceContext).data?.notBefore !== input.notBefore.toISOString()) return null;
  const result = observation(first, input, binding, failedAt);
  if (result.status !== "TERMINAL" || result.resultStatus !== "READER_ERROR" ||
      result.readerVersion !== "membersports-rendered-v1" ||
      localReaderResultSchema.safeParse(first.result).data?.pageUrl !== first.bookingUrl) return null;
  return { jobId: first.id, targetDate: input.targetDate, observedAt: first.claimedAt.toISOString() };
}

async function databaseTime(tx: DB) {
  const [{ now }] = await tx.$queryRaw<{ now: Date }[]>`SELECT statement_timestamp() AS now`;
  return now;
}

export async function ensureReaderPair(input: ReaderPairInput) {
  if (input.mode !== "retrospective") return null;
  return prisma.$transaction(async tx => {
    const now = await databaseTime(tx);
    const binding = await source(tx, input, now);
    if (!binding) return null;
    const existing = await read(tx, input, binding, now);
    if (existing) return existing;
    await enqueue(tx, input, binding, now);
    return { status: "PENDING" as const };
  });
}

type ReaderTuple = Pick<ReaderPairInput, "courseId" | "targetDate" | "players" | "bookingUrl" | "notBefore">;
export function activeReaderPair(tuple: ReaderTuple, owner: PairOwner, create: true): Promise<LocalReaderJob | null>;
export function activeReaderPair(tuple: ReaderTuple, owner: PairOwner, create: false): ReturnType<typeof read>;
export async function activeReaderPair(
  tuple: ReaderTuple,
  owner: PairOwner,
  create: boolean,
) {
  if (owner.runtime !== getAutomationRuntimeVersion()) return null;
  return prisma.$transaction(async tx => {
    const now = await databaseTime(tx);
    const request = await tx.courseSupportVerificationRequest.findUnique({
      where: { id: owner.requestId }, select: { providerSnapshotFingerprint: true },
    });
    if (!request) return null;
    const input: ReaderPairInput = {
      courseId: tuple.courseId, targetDate: tuple.targetDate, players: tuple.players,
      bookingUrl: tuple.bookingUrl, notBefore: tuple.notBefore, runtime: owner.runtime,
      requestId: owner.requestId, fingerprint: request.providerSnapshotFingerprint, mode: "active",
    };
    const binding = await source(tx, input, now, owner);
    if (!binding) return null;
    if (!create) return read(tx, input, binding, now);
    return enqueue(tx, input, binding, now);
  });
}

type Request = Pick<CourseSupportVerificationRequest,
  "id" | "courseId" | "targetDateLocal" | "players" | "releaseSha" | "providerSnapshotFingerprint" | "discoveryAttemptedAt"
> & { course: { detectedBookingUrl: string | null; website: string | null } };

// Re-derive the receipt under the existing ownership transaction. It is
// evaluated at original completion when a downstream verifier consumes it.
export async function readVerifiedReaderPair(tx: DB, request: Request, observedAt: string, asOf: Date) {
  const bookingUrl = request.course.detectedBookingUrl ?? request.course.website;
  if (!bookingUrl || !request.discoveryAttemptedAt) return null;
  const input: ReaderPairInput = {
    courseId: request.courseId, bookingUrl, targetDate: request.targetDateLocal, players: request.players,
    requestId: request.id, runtime: request.releaseSha, fingerprint: request.providerSnapshotFingerprint,
    notBefore: request.discoveryAttemptedAt, mode: "active",
  };
  const course = await tx.course.findUnique({ where: { id: request.courseId }, select: { name: true, address: true } });
  const binding = course && bindCourse(input, course);
  if (!binding) return null;
  const verified = await read(tx, input, binding, asOf);
  if (verified?.status !== "COMPLETED" || verified.observedAt.toISOString() !== observedAt) return null;
  return { firstId: verified.firstId, secondId: verified.secondId, firstObservedAt: verified.firstObservedAt.toISOString(), observedAt };
}
