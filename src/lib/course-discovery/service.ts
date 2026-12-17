import { createHash, randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { z } from "zod";

import { prisma } from "@/lib/prisma";
import { providerBookingMetadata } from "@/lib/courses/provider-booking-metadata";
import { isSearchWindowActive } from "@/lib/automation/date-boundary";
import { getSyntheticMultiCycleExpiresAt } from "@/lib/automation/synthetic-test-window";
import { getCourseSetupDeadline, readCourseSetupStartedAt } from "@/lib/searches/course-setup-deadline";
import { readSavedCourseSetupDeadline } from "@/lib/searches/course-setup-receipts";
import { courseMonitoringPreferenceTarget } from "@/lib/searches/course-monitoring-target";
import { parseCourseLocalWindowEnd } from "@/lib/searches/window-end";
import { activeDiscoveryPilotSearchIds, isDiscoveryPilotSearch } from "./config";
import { hasLegacyDiscoveryOwner } from "./legacy-exclusion";
import { hasLearningRepairRecoveryMarker, learningRepairRecoverySchema, loadOwnedOutdoorLearningRepair,
  MAX_LEARNING_REPAIR_RECOVERIES, readLearningRepairRecoveries, readLearningRepairRecoveryOf,
  readLearningExecutionRuntime, loadOwnedOutdoorRepairBatch, learningRepairReadOwner,
  hasReciprocalLearningRepairLink, learningRecipeHandoffSchema, readLearningRecipeHandoff, type LearningRepairRecovery } from "./learning-repair-recovery";
import { isReaderObservationCurrent } from "./observation-clock";
import { parseWorkerTerminalDiagnostic } from "../../../scripts/automation/course-discovery-terminal-diagnostic.mjs";
import { isTeeItUpRecipeSlotLink } from "./teeitup-recipe-source";
import { isChronogolfRecipeSlotLink } from "./chronogolf-source";
import { isYouCanBookRecipeSlotLink } from "./youcanbook-public";
import { normalizeDiscoverySourceUrl } from "./source-url";
import { deriveCourseTrustedContext, isCurrentTrustedContext, type DiscoveryTrustedContext } from "./trusted-context";
import {
  accessExecutionInputSchema,
  accessExecutionResultSchema,
  hashAccessRecipe,
  isSafeRecipeUrl,
  parseAccessRecipe,
  type AccessExecutionInput,
  type CourseAccessRecipeData,
} from "./recipe";

export const DISCOVERY_LEASE_MS = 90_000;
export const DISCOVERY_DEADLINE_MS = 15 * 60_000;
export const DISCOVERY_MAX_ATTEMPTS = 2;
const DISCOVERY_DEADLINE_SWEEP_LIMIT = 100;

export type DiscoveryTarget = { courseId: string; offeringId?: string; kind: "OUTDOOR" | "SIMULATOR" };
export type DiscoveryRequest = {
  target: DiscoveryTarget;
  identity: { name: string; officialUrl: string | null; bookingUrl: string | null; timeZone: string; providerFamily: string | null; address?: string };
  input: AccessExecutionInput;
  /** The 60-minute bootstrap input is not a duration restriction for Any demand. */
  durationPreference?: "ANY";
  demand?: { searchId: string; alertGeneration: number };
  trustedContext?: DiscoveryTrustedContext;
};
export class DiscoveryConflictError extends Error {
  constructor() { super("Course discovery state changed."); }
}

const sourceEvidenceUrl = z.string().url().max(2048).refine(isSafeRecipeUrl);
export const discoverySourceEvidenceSchema = z.object({
  officialUrl: sourceEvidenceUrl, observedBookingUrl: sourceEvidenceUrl,
}).strict();
type DiscoverySourceEvidence = z.infer<typeof discoverySourceEvidenceSchema>;

export function isRetryableDiscoveryTransactionError(error: unknown) {
  // Prisma's PostgreSQL adapter can surface a commit-time serialization
  // conflict directly instead of wrapping it in a known request error.
  if (error instanceof Error && error.name === "DriverAdapterError" &&
      error.cause && typeof error.cause === "object" &&
      "kind" in error.cause && error.cause.kind === "TransactionWriteConflict") return true;
  if (!(error instanceof Prisma.PrismaClientKnownRequestError)) return false;
  if (error.code === "P2034") return true;
  if (error.code !== "P2010") return false;
  const meta = error.meta as { code?: unknown; driverAdapterError?: { cause?: { originalCode?: unknown } } } | undefined;
  const code = meta?.code ?? meta?.driverAdapterError?.cause?.originalCode;
  return code === "40001" || code === "40P01";
}

const courseSelect = {
  id: true, name: true, address: true, phone: true, website: true, detectedBookingUrl: true, timeZone: true,
  providerFamilyKey: true, bookingMetadata: true, isPublic: true, activeAccessRecipeId: true, detectedPlatform: true,
  bookingMethod: true, bookingAccessMode: true, automationEligibility: true, automationReason: true, monitoringMode: true,
} satisfies Prisma.CourseSelect;
const offeringSelect = {
  id: true, courseId: true, kind: true, active: true, publicAccessStatus: true,
  bookingUrl: true, providerFamilyKey: true, providerMetadata: true,
  maxPartySize: true, supportedDurationsMinutes: true, activeAccessRecipeId: true,
  automationEligibility: true,
} satisfies Prisma.CourseOfferingSelect;
const searchSelect = {
  id: true, date: true, startTime: true, endTime: true, players: true, mode: true,
  durationMinutes: true, status: true, scheduleVersion: true, userTimeZone: true,
  createdAt: true, setupStartedAt: true, trafficClass: true, syntheticMultiCycle: true,
  syntheticTestWindow: true, alertGeneration: true,
} satisfies Prisma.TeeSearchSelect;
type Tx = Prisma.TransactionClient;
type Source = Awaited<ReturnType<typeof loadSource>>;
type Search = Prisma.TeeSearchGetPayload<{ select: typeof searchSelect }>;

type FingerprintCourse = Omit<Prisma.CourseGetPayload<{ select: typeof courseSelect }>, "phone" | "detectedPlatform">;
type FingerprintOffering = Prisma.CourseOfferingGetPayload<{ select: typeof offeringSelect }>;

/** Pure current-source binding shared with the read-only customer projection. */
export function getDiscoverySourceFingerprint(course: FingerprintCourse, offering: FingerprintOffering | null = null) {
  return digest({ identity: {
    name: course.name, officialUrl: course.website, bookingUrl: offering ? offering.bookingUrl : course.detectedBookingUrl,
    timeZone: course.timeZone, providerFamily: offering ? offering.providerFamilyKey : course.providerFamilyKey,
  }, metadata: offering ? offering.providerMetadata : providerBookingMetadata(course.bookingMetadata),
  access: offering ? { publicAccessStatus: offering.publicAccessStatus, automationEligibility: offering.automationEligibility }
    : { bookingMethod: course.bookingMethod, bookingAccessMode: course.bookingAccessMode, automationEligibility: course.automationEligibility, automationReason: course.automationReason },
  offering: offering ? { id: offering.id, maxPartySize: offering.maxPartySize, supportedDurationsMinutes: offering.supportedDurationsMinutes } : null });
}

/** A saved method already verified HTTPS independently. A later upgrade of
 * only the raw official-site URL must not discard that method. Reconstruct the
 * old fingerprint from every current access/provider fact; no other change is
 * tolerated, and discovery jobs retain their strict original fingerprints. */
function savedRecipeSourceMatches(storedFingerprint: string, source: Source) {
  if (storedFingerprint === source.sourceFingerprint) return true;
  const website = source.course.website;
  if (!website?.startsWith("https://")) return false;
  const priorWebsite = `http:${website.slice(6)}`;
  return normalizeDiscoverySourceUrl(priorWebsite) === website &&
    getDiscoverySourceFingerprint({ ...source.course, website: priorWebsite }, source.offering) === storedFingerprint;
}

// A Chelsea club's homepage can move from its bare HTTPS root to the
// dedicated www home document. Only compare a previously verified root,
// with the same address and exact public calendar. This comparison does
// not authorize a new URL, a new recipe or any change to discovery jobs.
function savedBindingSource(stored: { sourceFingerprint: string; payload: Prisma.JsonValue }, source: Source): Source | null {
  if (savedRecipeSourceMatches(stored.sourceFingerprint, source)) return source;
  const { course, offering } = source;
  if (offering || !course.isPublic || course.bookingMethod !== "PUBLIC_ONLINE" ||
      course.bookingAccessMode !== "PUBLIC_SIGNED_OUT" || course.automationEligibility !== "ALLOWED" ||
      course.monitoringMode !== "AUTOMATIC" || !course.address || !course.detectedBookingUrl) return null;
  const saved = stored.payload as { engine?: string; adapter?: { family?: string }; source?: {
    officialUrl?: string; venueAddress?: string; bookingUrl?: string;
  } } | null;
  const root = saved?.source?.officialUrl;
  if (saved?.engine !== "EXISTING_ADAPTER" || saved.adapter?.family !== "CHELSEA" ||
      saved.source?.venueAddress !== course.address || saved.source?.bookingUrl !== course.detectedBookingUrl ||
      typeof root !== "string" || !/^https:\/\/(?!www\.)[a-z0-9-]+(?:\.[a-z0-9-]+)+\/$/u.test(root) ||
      course.website !== `https://www.${root.slice(8)}-home`) return null;
  const original = { ...source, course: { ...course, website: root }, identity: { ...source.identity, officialUrl: root },
    sourceFingerprint: getDiscoverySourceFingerprint({ ...course, website: root }) };
  return savedRecipeSourceMatches(stored.sourceFingerprint, original) ? original : null;
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.entries(value).filter(([, item]) => item !== undefined).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(",")}}`;
  return JSON.stringify(value) ?? "null";
}
function json(value: unknown): Prisma.InputJsonValue { return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue; }
function digest(value: unknown) { return createHash("sha256").update(canonical(value)).digest("hex"); }
function targetKey(target: Pick<DiscoveryTarget, "courseId" | "offeringId">) { return target.offeringId ? `offering:${target.offeringId}` : `course:${target.courseId}`; }
function conflict(): never { throw new DiscoveryConflictError(); }

async function transaction<T>(action: (tx: Tx) => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try { return await prisma.$transaction(action, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 10_000 }); }
    catch (error) {
      if (attempt >= 4 || !isRetryableDiscoveryTransactionError(error)) throw error;
      // Spread competing workers before retrying the whole transaction. Its
      // ownership and database deadline checks run again on every attempt.
      await new Promise(resolve => setTimeout(resolve, 20 * 2 ** attempt + Math.floor(Math.random() * 30)));
    }
  }
}
async function databaseNow(tx: Tx) {
  const [row] = await tx.$queryRaw<Array<{ now: Date }>>`SELECT clock_timestamp() AS now`;
  if (!(row?.now instanceof Date) || !Number.isFinite(row.now.getTime())) conflict();
  return row.now;
}
async function lockSource(tx: Tx, courseId: string) {
  await tx.$queryRaw`SELECT "id" FROM "Course" WHERE "id" = ${courseId} FOR UPDATE`;
}
async function loadSource(tx: Pick<Tx, "course" | "courseOffering">, target: Pick<DiscoveryTarget, "courseId" | "offeringId">) {
  const course = await tx.course.findUnique({ where: { id: target.courseId }, select: courseSelect });
  if (!course || !target.offeringId && (course.isPublic === false || course.monitoringMode === "LOCAL_READER_ONLY")) conflict();
  const offering = target.offeringId ? await tx.courseOffering.findUnique({ where: { id: target.offeringId }, select: offeringSelect }) : null;
  if (target.offeringId && (!offering || offering.courseId !== course.id || offering.kind !== "SIMULATOR" || !offering.active || offering.publicAccessStatus === "NOT_PUBLIC")) conflict();
  const fingerprintIdentity = {
    name: course.name, officialUrl: course.website, bookingUrl: offering ? offering.bookingUrl : course.detectedBookingUrl,
    timeZone: course.timeZone, providerFamily: offering ? offering.providerFamilyKey : course.providerFamilyKey,
  };
  // Preserve existing fingerprints; address-bound recipes separately recheck
  // the trusted address at proposal, proof, activation and every later replay.
  const identity = { ...fingerprintIdentity, officialUrl: normalizeDiscoverySourceUrl(fingerprintIdentity.officialUrl),
    bookingUrl: normalizeDiscoverySourceUrl(fingerprintIdentity.bookingUrl), ...(course.address ? { address: course.address } : {}) };
  const sourceFingerprint = getDiscoverySourceFingerprint(course, offering);
  return { course, offering, identity, trustedContext: deriveCourseTrustedContext(course), sourceFingerprint, activeRecipeId: offering ? offering.activeAccessRecipeId : course.activeAccessRecipeId,
    target: { courseId: course.id, ...(offering ? { offeringId: offering.id } : {}), kind: offering ? "SIMULATOR" as const : "OUTDOOR" as const } };
}
function activeSearch(search: Search, source: Source, now: Date) {
  const synthetic = search.trafficClass === "TEST" || search.trafficClass === "AUTOMATION";
  const expiry = getSyntheticMultiCycleExpiresAt(search, now);
  return search.status === "ACTIVE" && search.mode === source.target.kind &&
    (!synthetic || search.syntheticMultiCycle && expiry !== null && expiry > now) &&
    isSearchWindowActive({ date: search.date, endTime: search.endTime, courseTimeZones: [source.identity.timeZone], fallbackTimeZone: search.userTimeZone, now });
}
function requestFor(source: Source, search: Search): DiscoveryRequest {
  return { target: source.target, identity: source.identity, ...(source.trustedContext.canonicalCoursePhone ? { trustedContext: source.trustedContext } : {}), demand: { searchId: search.id, alertGeneration: search.alertGeneration },
    ...(search.mode === "SIMULATOR" && search.durationMinutes === null ? { durationPreference: "ANY" as const } : {}), input: accessExecutionInputSchema.parse({
    date: search.date.toISOString().slice(0, 10), timeZone: source.identity.timeZone, players: search.players,
    startTime: search.startTime, endTime: search.endTime,
    ...(search.mode === "SIMULATOR" ? { durationMinutes: search.durationMinutes ?? 60 } : {}),
  }) };
}
async function demandSetupDeadline(tx: Tx, search: Search, source: Source, now: Date) {
  const saved = await readSavedCourseSetupDeadline(tx, { searchId: search.id, courseId: source.course.id,
    offeringId: source.offering?.id ?? null, startedAt: readCourseSetupStartedAt(search) });
  if (saved) return saved;
  const bookingCutoff = getCourseSetupDeadline(search, source.identity.timeZone);
  const syntheticExpiry = getSyntheticMultiCycleExpiresAt(search, now);
  return syntheticExpiry && syntheticExpiry < bookingCutoff ? syntheticExpiry : bookingCutoff;
}
function sameSetupIntent(previous: DiscoveryRequest, current: DiscoveryRequest) {
  return previous.demand?.searchId === current.demand?.searchId &&
    previous.durationPreference === current.durationPreference && canonical(previous.input) === canonical(current.input);
}
async function currentDemand(tx: Tx, source: Source, now: Date, searchId?: string) {
  const pilotIds = await activeDiscoveryPilotSearchIds(process.env, tx);
  const eligibleIds = searchId ? pilotIds.filter(id => id === searchId) : pilotIds;
  if (!eligibleIds.length) return null;
  const preferences = await tx.coursePreference.findMany({ where: {
    ...courseMonitoringPreferenceTarget(source.target),
    teeSearchId: { in: eligibleIds }, teeSearch: { status: "ACTIVE" },
  }, select: { teeSearch: { select: searchSelect } }, orderBy: { teeSearch: { createdAt: "asc" } }, take: 100 });
  for (const { teeSearch } of preferences) {
    if (activeSearch(teeSearch, source, now)) return teeSearch;
  }
  return null;
}

/** Demand and source are re-read here; the caller cannot grant ownership or supply identity. */
type DiscoveryAdmission = { courseId: string; offeringId?: string; searchId: string; request?: DiscoveryRequest; failedRecipeId?: string };

export async function ensureDiscoveryJob(input: DiscoveryAdmission) {
  if (!await isDiscoveryPilotSearch(input.searchId)) return null;
  return transaction(tx => ensureDiscoveryJobInTransaction(tx, input));
}

/** Reuse admission inside an operator-owned transaction without a nested commit.
 * The caller owns isolation/retries; pilot authorization and current demand still
 * come from this transaction, never a caller-supplied approval or source snapshot. */
export async function ensureDiscoveryJobInTransaction(tx: Tx, input: DiscoveryAdmission) {
  if (!await isDiscoveryPilotSearch(input.searchId, process.env, tx)) return null;
  const now = await databaseNow(tx);
  await lockSource(tx, input.courseId);
  const source = await loadSource(tx, input);
  const demand = await currentDemand(tx, source, now, input.searchId);
  if (!demand) return null;
  if (await hasLegacyDiscoveryOwner(tx, source.target)) return null;
  const request = requestFor(source, demand);
  if (input.request && (canonical(input.request.target) !== canonical(request.target) || canonical(input.request.input) !== canonical(request.input))) conflict();
  if (input.failedRecipeId !== undefined && input.failedRecipeId !== source.activeRecipeId) conflict();
  if (source.activeRecipeId) {
    let valid = false;
    const previous = await tx.courseAccessRecipe.findUnique({ where: { id: source.activeRecipeId } });
    const binding = previous && previous.targetKey === targetKey(input) && savedBindingSource(previous, source);
    if (previous && binding) {
      try {
        const recipe = parseAccessRecipe(previous.payload);
        bindRecipe(recipe, binding);
        valid = hashAccessRecipe(recipe) === previous.hash;
      } catch (error) {
        if (!(error instanceof z.ZodError) && !(error instanceof DiscoveryConflictError)) throw error;
      }
    }
    if (valid && input.failedRecipeId === undefined) return null;
    // Runtime read failures may repair a current verified version without
    // disabling future guarded executions. Invalid source/recipe bindings still
    // clear the pointer through the existing compare-and-set invalidation path.
    if (!valid) {
      const cleared = source.offering
        ? await tx.courseOffering.updateMany({ where: { id: source.offering.id, activeAccessRecipeId: source.activeRecipeId }, data: { activeAccessRecipeId: null, monitoringRevision: { increment: 1 } } })
        : await tx.course.updateMany({ where: { id: source.course.id, activeAccessRecipeId: source.activeRecipeId }, data: { activeAccessRecipeId: null } });
      if (cleared.count !== 1) conflict();
      source.activeRecipeId = null;
    }
  }
  const key = targetKey(input);
  const setupDeadlineAt = await demandSetupDeadline(tx, demand, source, now);
  const existing = await tx.courseDiscoveryJob.findUnique({ where: { activeTargetKey: key } });
  const sameSource = existing && existing.sourceFingerprint === source.sourceFingerprint && existing.baseRecipeId === source.activeRecipeId;
  const existingRequest = existing?.request as DiscoveryRequest | undefined;
  const supersededDemand = sameSource && existing.setupDeadlineAt && existingRequest?.demand?.searchId === demand.id &&
    (existing.setupDeadlineAt.getTime() !== setupDeadlineAt.getTime() || !sameSetupIntent(existingRequest, request));
  if (sameSource && !supersededDemand) return existing;
  if (existing) await tx.courseDiscoveryJob.update({ where: { id: existing.id }, data: {
    status: "CANCELLED", activeTargetKey: null, leaseToken: null, leaseExpiresAt: null,
    outcome: supersededDemand ? "DEMAND_CHANGED" : "SOURCE_CHANGED", completedAt: now,
  } });
  const prior = await tx.courseDiscoveryJob.findFirst({ where: { targetKey: key,
    sourceFingerprint: source.sourceFingerprint, baseRecipeId: source.activeRecipeId,
    status: { in: ["FAILED", "TIMED_OUT", "CANCELLED"] },
    AND: [
      { request: { path: ["demand", "searchId"], equals: demand.id } },
      { OR: [
        { request: { path: ["demand", "alertGeneration"], equals: demand.alertGeneration } },
        { setupDeadlineAt, request: { path: ["input"], equals: json(request.input) } },
      ] },
    ],
  }, orderBy: { createdAt: "desc" } });
  // An ordinary scheduled check cannot turn an exhausted incident into a new
  // first attempt. Delivery generations can change without changing setup.
  if (prior) return prior;
  return tx.courseDiscoveryJob.create({ data: { targetKey: key, courseId: source.course.id,
    offeringId: source.offering?.id, sourceFingerprint: source.sourceFingerprint, baseRecipeId: source.activeRecipeId,
    request: json(request), setupDeadlineAt,
    ...(setupDeadlineAt <= now ? { status: "TIMED_OUT", outcome: "QUEUE_DEADLINE", completedAt: now } : { activeTargetKey: key }),
  } });
}

/** The original coding owner may return its tested repair to the normal recipe
 * learner. This creates a separately audited LATE job, never a fresh clock on
 * the customer's original failed attempt. No caller supplies a target/source. */
export async function requestOwnedOutdoorLearningRecovery(input: {
  batchId: string; leaseToken: string; ownerThreadId: string; releaseSha: string; runtimeVersion: string;
}) {
  z.string().regex(/^[a-f0-9]{40}$/u).parse(input.runtimeVersion);
  const { runWithCourseSupportWriterTransitionLease } = await import("@/lib/automation/course-support-batches");
  const admission = await runWithCourseSupportWriterTransitionLease(() => transaction(async tx => {
    const now = await databaseNow(tx);
    const candidate = await tx.courseSupportBatch.findUnique({ where: { id: input.batchId },
      select: { incidents: { select: { courseId: true } } } });
    if (!candidate || candidate.incidents.length !== 1) return { outcome: "not_applicable" as const };
    await lockSource(tx, candidate.incidents[0].courseId);
    const { currentDiscoveryEngineeringHandoff } = await import("./engineering-repair");
    const handoff = await currentDiscoveryEngineeringHandoff(tx, { courseId: candidate.incidents[0].courseId }, now);
    if (!handoff) return { outcome: "not_applicable" as const };
    let originalJobId = handoff.job.id;
    if (hasLearningRepairRecoveryMarker(handoff.job.result)) {
      const prior = readLearningRepairRecoveryOf(handoff.job.result);
      const root = prior ? await tx.courseDiscoveryJob.findUnique({ where: { id: prior.originalJobId } }) : null;
      if (!prior || !root || prior.jobId !== handoff.job.id || root.targetKey !== handoff.job.targetKey ||
          root.sourceFingerprint !== handoff.job.sourceFingerprint || !hasReciprocalLearningRepairLink(root.result, prior)) conflict();
      originalJobId = root.id;
    }
    const owned = await loadOwnedOutdoorLearningRepair(tx, { batchId: input.batchId, originalJobId, now });
    if (!owned || owned.batch.leaseToken !== input.leaseToken || owned.batch.ownerThreadId !== input.ownerThreadId ||
        owned.batch.releaseSha !== input.releaseSha) conflict();
    return createOwnedLateLearningJob(tx, owned.failure, { batchId: owned.batch.id, incidentId: owned.entry.incidentId,
      ownerThreadId: input.ownerThreadId, cycle: owned.entry.cycle, releaseSha: input.releaseSha, runtimeVersion: input.runtimeVersion }, now);
  }));
  return admission.acquired ? admission.value : { outcome: "busy" as const };
}

/** Called under the source lock and the qualified original writer's lease. */
export async function createOwnedLateLearningJob(tx: Tx, failure: NonNullable<Awaited<ReturnType<typeof currentDiscoveryEngineeringFailure>>>,
  owner: Pick<LearningRepairRecovery, "batchId" | "incidentId" | "ownerThreadId" | "cycle" | "releaseSha" |
    "runtimeVersion" | "simulatorAssignmentRef">, now: Date, prepared?: {
      recipe: CourseAccessRecipeData; sourceEvidence: DiscoverySourceEvidence; verificationDurationMinutes?: number;
    }) {
  const { job: original, request } = failure;
  if (prepared) bindRecipe(prepared.recipe, failure.source, prepared.sourceEvidence, request);
  const preparedRecipeHash = prepared ? hashAccessRecipe(prepared.recipe) : undefined;
  const history = readLearningRepairRecoveries(original.result);
  if (!history) return { outcome: "invalid_recovery_history" as const };
  const prior = history.find(link => link.batchId === owner.batchId && link.releaseSha === owner.releaseSha &&
    Boolean(link.preparedRecipeHash) === Boolean(preparedRecipeHash));
  if (prior) {
    const child = await tx.courseDiscoveryJob.findUnique({ where: { id: prior.jobId } });
    if (!child || child.sourceFingerprint !== original.sourceFingerprint || child.targetKey !== original.targetKey ||
        prior.simulatorAssignmentRef !== owner.simulatorAssignmentRef || prior.preparedRecipeHash !== preparedRecipeHash) conflict();
    return { outcome: "existing" as const, jobId: child.id, originalJobId: original.id,
      releaseSha: prior.releaseSha, runtimeVersion: prior.runtimeVersion };
  }
  if (history.length >= MAX_LEARNING_REPAIR_RECOVERIES) return { outcome: "recovery_history_exhausted" as const };
  if (await tx.courseDiscoveryJob.findUnique({ where: { activeTargetKey: original.targetKey } })) return { outcome: "busy" as const };
  const link = learningRepairRecoverySchema.parse({ ...owner, version: 1, kind: "LATE_ENGINEERING_RECOVERY",
    ...(preparedRecipeHash ? { preparedRecipeHash } : {}),
    originalJobId: original.id, jobId: randomUUID(), sourceFingerprint: original.sourceFingerprint,
    originalFirstPickedUpAt: original.firstPickedUpAt!.toISOString(), originalDeadlineAt: original.deadlineAt!.toISOString(),
    requestedAt: now.toISOString() });
  const child = await tx.courseDiscoveryJob.create({ data: { id: link.jobId, courseId: original.courseId,
    offeringId: original.offeringId, targetKey: original.targetKey, activeTargetKey: original.targetKey,
    sourceFingerprint: original.sourceFingerprint, baseRecipeId: original.baseRecipeId, request: json(request),
    result: json({ learningRecoveryOf: link, ...(prepared ? { preparedLearningRecipe: prepared } : {}) }) } });
  const parentResult = original.result && typeof original.result === "object" && !Array.isArray(original.result) ? original.result : {};
  const updated = await tx.courseDiscoveryJob.updateMany({ where: { id: original.id, status: original.status,
    sourceFingerprint: original.sourceFingerprint, activeTargetKey: null, updatedAt: original.updatedAt },
    data: { result: json({ ...parentResult, learningRecoveries: [...history, link] }) } });
  if (updated.count !== 1 || (await discoveryJobOwnership(tx, child, now)).blocked) conflict();
  return { outcome: "created" as const, jobId: child.id, originalJobId: original.id,
    releaseSha: link.releaseSha, runtimeVersion: link.runtimeVersion };
}

async function discoveryJobOwnership(tx: Tx, job: Prisma.CourseDiscoveryJobGetPayload<object>, now: Date) {
  if (!hasLearningRepairRecoveryMarker(job.result)) return {
    blocked: await hasLegacyDiscoveryOwner(tx, { courseId: job.courseId, offeringId: job.offeringId }), repairAuthorityLost: false,
  };
  const { discoveryJobLegacyOwnership } = await import("./legacy-exclusion");
  return discoveryJobLegacyOwnership(tx, job, now);
}

/** Read-only progress for the same original controller. Method persistence is
 * deliberately separate from matching observations or email acceptance. */
type OwnedLearningRecoveryInput = {
  batchId: string; leaseToken: string; ownerThreadId: string; releaseSha: string;
  originalJobId: string; jobId: string;
};
export async function ownedOutdoorLearningRecoveryProgress(input: OwnedLearningRecoveryInput) {
  return transaction(tx => readOwnedOutdoorLearningRecoveryProgress(tx, input));
}
async function readOwnedOutdoorLearningRecoveryProgress(tx: Tx, input: OwnedLearningRecoveryInput) {
    const identity = await tx.courseDiscoveryJob.findUnique({ where: { id: input.jobId }, select: { courseId: true } });
    if (!identity) conflict();
    await lockSource(tx, identity.courseId);
    const now = await databaseNow(tx);
    const owned = await loadOwnedOutdoorRepairBatch(tx, { batchId: input.batchId, now,
      allowExpiredDelegation: true, allowCompletedMethodHandoff: true });
    if (!owned || owned.batch.leaseToken !== input.leaseToken || owned.batch.ownerThreadId !== input.ownerThreadId ||
        owned.batch.releaseSha !== input.releaseSha || owned.entry.courseId !== identity.courseId) conflict();
    const original = await tx.courseDiscoveryJob.findUnique({ where: { id: input.originalJobId } });
    const child = await tx.courseDiscoveryJob.findUnique({ where: { id: input.jobId } });
    const link = readLearningRepairRecoveries(original?.result)?.find(value => value.jobId === input.jobId);
    if (!original || !child || !link || !["FAILED", "TIMED_OUT"].includes(original.status) ||
        original.firstPickedUpAt?.toISOString() !== link.originalFirstPickedUpAt || original.deadlineAt?.toISOString() !== link.originalDeadlineAt ||
        link.originalJobId !== original.id || link.batchId !== owned.batch.id || link.ownerThreadId !== input.ownerThreadId ||
        link.releaseSha !== input.releaseSha || link.incidentId !== owned.entry.incidentId || link.cycle !== owned.entry.cycle ||
        original.courseId !== identity.courseId || child.offeringId !== null || original.offeringId !== null ||
        child.sourceFingerprint !== link.sourceFingerprint || original.sourceFingerprint !== link.sourceFingerprint ||
        child.baseRecipeId !== original.baseRecipeId || child.targetKey !== original.targetKey) conflict();
    const source = await loadSource(tx, { courseId: identity.courseId });
    if (source.course.isPublic === false || source.course.monitoringMode === "LOCAL_READER_ONLY") return { state: "OBSOLETE" as const };
    const request = original.request as unknown as DiscoveryRequest;
    const demand = request.demand ? await currentDemand(tx, source, now, request.demand.searchId) : null;
    if (!demand || demand.id !== request.demand!.searchId || demand.alertGeneration !== request.demand!.alertGeneration ||
        canonical(requestFor(source, demand).input) !== canonical(request.input)) return { state: "OBSOLETE" as const };
    if (child.status === "SUCCEEDED") {
      const activation = activationSchema.parse(child.result);
      const active = await getActiveAccessRecipeInTransaction(tx, { courseId: identity.courseId });
      if (activation.jobId !== child.id || !active || active.record.id !== activation.recipeId ||
          active.record.hash !== activation.hash ||
          verificationSchema.parse(active.record.verification).executionRuntimeVersion !== link.runtimeVersion) conflict();
      if (owned.recordedHandoff && (owned.recordedHandoff.recipeId !== activation.recipeId ||
          owned.recordedHandoff.recipeHash !== activation.hash ||
          canonical(owned.recordedHandoff.recovery) !== canonical(link))) conflict();
      return { state: "METHOD_SAVED" as const, recipeId: activation.recipeId, recipeHash: activation.hash,
        runtimeVersion: link.runtimeVersion, originalFirstPickedUpAt: link.originalFirstPickedUpAt, originalDeadlineAt: link.originalDeadlineAt };
    }
    if (owned.recordedHandoff) conflict();
    if (source.sourceFingerprint !== child.sourceFingerprint || source.activeRecipeId !== child.baseRecipeId)
      return { state: "OBSOLETE" as const };
    const readOwner = await learningRepairReadOwner(tx, child, now);
    if (["QUEUED", "RUNNING"].includes(child.status) && readOwner.kind !== "OWNED_REPAIR") conflict();
    const clock = { firstPickedUpAt: child.firstPickedUpAt?.toISOString() ?? null,
      deadlineAt: child.deadlineAt?.toISOString() ?? null, attempts: child.attempts, runtimeVersion: link.runtimeVersion };
    if (["QUEUED", "RUNNING"].includes(child.status)) return { state: "PENDING" as const, ...clock };
    const { discoveryFailureDiagnosis } = await import("./engineering-repair");
    return { state: "FAILED" as const, status: child.status, outcome: child.outcome, ...clock,
      diagnosis: discoveryFailureDiagnosis(child) };
}

/** Release only this owner's published coding phase after real independent
 * recipe replay. The support incident remains unresolved until the existing
 * normal availability pipeline records success; this never sends email. */
export async function handoffOwnedLearningRecipeToMonitoring(input: OwnedLearningRecoveryInput) {
  const { runWithCourseSupportWriterTransitionLease } = await import("@/lib/automation/course-support-batches");
  const lane = await runWithCourseSupportWriterTransitionLease(() => transaction(tx =>
    handoffLearningRecipeInTransaction(tx, input)));
  return lane.acquired ? lane.value : { outcome: "busy" as const, durableCloseoutRecorded: false as const };
}

async function handoffLearningRecipeInTransaction(tx: Tx, input: OwnedLearningRecoveryInput, delegatedCompletion = false) {
    const batch = await tx.courseSupportBatch.findUnique({ where: { id: input.batchId } });
    if (!batch || batch.ownerThreadId !== input.ownerThreadId || batch.leaseToken !== input.leaseToken || batch.releaseSha !== input.releaseSha) conflict();
    const recorded = readLearningRecipeHandoff(batch.summary);
    if (batch.status === "PARTIAL" && batch.completedAt && recorded && recorded.recovery.jobId === input.jobId &&
        recorded.recovery.originalJobId === input.originalJobId && recorded.recovery.batchId === input.batchId &&
        recorded.recovery.releaseSha === input.releaseSha && recorded.handedOffAt === batch.completedAt.toISOString())
      return { outcome: "learning_recipe_handoff" as const, durableCloseoutRecorded: true as const,
        monitoringVerified: false as const, deliveryVerified: false as const, handoff: recorded };
    const progress = await readOwnedOutdoorLearningRecoveryProgress(tx, input);
    if (progress.state !== "METHOD_SAVED") conflict();
    const now = await databaseNow(tx);
    const owned = await loadOwnedOutdoorRepairBatch(tx, { batchId: input.batchId, now,
      allowExpiredDelegation: delegatedCompletion });
    if (!owned || owned.batch.ownerThreadId !== input.ownerThreadId || owned.batch.leaseToken !== input.leaseToken ||
        owned.batch.releaseSha !== input.releaseSha) conflict();
    const original = await tx.courseDiscoveryJob.findUniqueOrThrow({ where: { id: input.originalJobId } });
    const link = readLearningRepairRecoveries(original.result)?.find(value => value.jobId === input.jobId);
    const recipe = await tx.courseAccessRecipe.findUniqueOrThrow({ where: { id: progress.recipeId } });
    if (!link) conflict();
    const handoff = learningRecipeHandoffSchema.parse({ version: 1, phase: "METHOD_REPLAYED_MONITORING_PENDING",
      recovery: link, recipeId: progress.recipeId, recipeHash: progress.recipeHash,
      sourceFingerprint: recipe.sourceFingerprint, handedOffAt: now.toISOString() });
    const incident = await tx.courseSupportIncident.updateMany({ where: { id: owned.entry.incidentId,
      activeBatchId: batch.id, status: "AUTO_INVESTIGATING", cycle: owned.entry.cycle, revision: owned.entry.incident.revision },
      data: { activeBatchId: null, nextAttemptAt: new Date(now.getTime() + 5 * 60_000),
        nextAction: "A saved method passed independent replay; normal monitoring is pending.", revision: { increment: 1 } } });
    if (incident.count !== 1) conflict();
    const entry = await tx.courseSupportBatchIncident.updateMany({ where: { batchId: batch.id,
      incidentId: owned.entry.incidentId, courseId: owned.entry.courseId, cycle: owned.entry.cycle },
      data: { result: "RETRY_SCHEDULED", message: "Saved method replay succeeded. Normal monitoring and alert delivery remain pending.",
        proofSnapshot: json({ kind: "LEARNING_RECIPE_HANDOFF", ...handoff, monitoringVerified: false, deliveryVerified: false }) } });
    if (entry.count !== 1) conflict();
    const summary = batch.summary && typeof batch.summary === "object" && !Array.isArray(batch.summary) ? batch.summary : {};
    const closed = await tx.courseSupportBatch.updateMany({ where: { id: batch.id, ownerThreadId: input.ownerThreadId,
      leaseToken: input.leaseToken, status: "VERIFYING", releaseSha: input.releaseSha, revision: batch.revision,
      ...(!delegatedCompletion ? { leaseExpiresAt: { gt: now } } : {}) }, data: { status: "PARTIAL", completedAt: now, heartbeatAt: now, leaseExpiresAt: now,
      revision: { increment: 1 }, summary: json({ ...summary, learningRecoveryHandoff: handoff,
        closeout: { outcome: "learning_recipe_handoff", monitoringVerified: false, deliveryVerified: false } }) } });
    if (closed.count !== 1) conflict();
    await tx.courseSupportVerificationRequest.updateMany({ where: { batchIncident: { batchId: batch.id },
      status: { in: ["QUEUED", "CHECKING", "RETRYABLE_FAILED"] } }, data: { status: "STALE", revision: { increment: 1 },
      leaseToken: null, leaseExpiresAt: null, nextAttemptAt: null, completedAt: now, lastError: "verified_recipe_handed_to_normal_monitoring" } });
    if (owned.batch.ownerAutomationRunId) await tx.automationRun.updateMany({ where: { id: owned.batch.ownerAutomationRunId, completedAt: null },
      data: { kind: "COURSE_SUPPORT", status: "COMPLETED", completedAt: now, outcome: "learning_recipe_handoff",
        notes: JSON.stringify({ lifecycle: "verified_recipe_handoff", monitoringVerified: false, deliveryVerified: false }) } });
    return { outcome: "learning_recipe_handoff" as const, durableCloseoutRecorded: true as const,
      monitoringVerified: false as const, deliveryVerified: false as const, handoff };
}

export async function expireOverdueDiscoveryJobs() {
  return transaction(async tx => {
    const now = await databaseNow(tx);
    const unpicked = {
      status: "QUEUED", firstPickedUpAt: null,
      OR: [
        { setupDeadlineAt: { lte: now } },
        { setupDeadlineAt: null, deadlineAt: null, createdAt: { lte: new Date(now.getTime() - DISCOVERY_DEADLINE_MS) } },
      ],
    } satisfies Prisma.CourseDiscoveryJobWhereInput;
    const picked = {
      status: { in: ["QUEUED", "RUNNING"] }, firstPickedUpAt: { not: null },
      OR: [{ setupDeadlineAt: { lte: now } }, { deadlineAt: { lte: now } }],
    } satisfies Prisma.CourseDiscoveryJobWhereInput;
    const expired = await tx.courseDiscoveryJob.findMany({
      where: { activeTargetKey: { not: null }, OR: [unpicked, picked] },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: { id: true, firstPickedUpAt: true }, take: DISCOVERY_DEADLINE_SWEEP_LIMIT,
    });
    const deadlineCloseout = {
      status: "TIMED_OUT", completedAt: now, activeTargetKey: null,
      leaseToken: null, leaseExpiresAt: null,
    } as const;
    const unpickedIds = expired.filter(job => job.firstPickedUpAt === null).map(job => job.id);
    const pickedIds = expired.filter(job => job.firstPickedUpAt !== null).map(job => job.id);
    const queueTimedOut = unpickedIds.length ? (await tx.courseDiscoveryJob.updateMany({
      where: { ...unpicked, id: { in: unpickedIds }, activeTargetKey: { not: null } },
      data: { ...deadlineCloseout, outcome: "QUEUE_DEADLINE" },
    })).count : 0;
    const executionTimedOut = pickedIds.length ? (await tx.courseDiscoveryJob.updateMany({
      where: { ...picked, id: { in: pickedIds }, activeTargetKey: { not: null } },
      data: { ...deadlineCloseout, outcome: "DEADLINE" },
    })).count : 0;
    return { queueTimedOut, executionTimedOut };
  });
}

function effectiveDiscoveryDeadline(job: { setupDeadlineAt: Date | null; deadlineAt: Date }) {
  return job.setupDeadlineAt && job.setupDeadlineAt < job.deadlineAt ? job.setupDeadlineAt : job.deadlineAt;
}

export async function claimNextDiscoveryJob(workerId: string, runtimeVersion?: string) {
  z.string().min(3).max(100).regex(/^[a-zA-Z0-9._-]+$/u).parse(workerId);
  if (runtimeVersion !== undefined) z.string().regex(/^[a-f0-9]{40}$/u).parse(runtimeVersion);
  return transaction(async tx => {
    const now = await databaseNow(tx);
    const candidates = await tx.courseDiscoveryJob.findMany({ where: { activeTargetKey: { not: null }, OR: [
      { status: "QUEUED" }, { status: "RUNNING", leaseExpiresAt: { lte: now } },
    ] }, orderBy: { createdAt: "asc" }, take: 10 });
    for (const candidate of candidates) {
      await lockSource(tx, candidate.courseId);
      const current = await tx.courseDiscoveryJob.findUnique({ where: { id: candidate.id } });
      if (!current?.activeTargetKey || current.status !== "QUEUED" && (current.status !== "RUNNING" || !current.leaseExpiresAt || current.leaseExpiresAt > now)) continue;
      const finish = async (status: "CANCELLED" | "TIMED_OUT" | "FAILED", outcome: string) => tx.courseDiscoveryJob.update({ where: { id: current.id }, data: {
        status, outcome, activeTargetKey: null, leaseToken: null, leaseExpiresAt: null, completedAt: now,
      } });
      if (current.setupDeadlineAt && current.setupDeadlineAt <= now ||
          !current.setupDeadlineAt && !current.firstPickedUpAt && !current.deadlineAt &&
          current.createdAt.getTime() + DISCOVERY_DEADLINE_MS <= now.getTime()) {
        await finish("TIMED_OUT", current.firstPickedUpAt ? "DEADLINE" : "QUEUE_DEADLINE");
        continue;
      }
      if (current.deadlineAt && current.deadlineAt <= now) { await finish("TIMED_OUT", "DEADLINE"); continue; }
      if (current.attempts >= DISCOVERY_MAX_ATTEMPTS) { await finish("FAILED", "ATTEMPTS_EXHAUSTED"); continue; }
      let source: Source;
      try { source = await loadSource(tx, { courseId: current.courseId, offeringId: current.offeringId ?? undefined }); }
      catch (error) { if (!(error instanceof DiscoveryConflictError)) throw error; await finish("CANCELLED", "SOURCE_CHANGED"); continue; }
      if (source.sourceFingerprint !== current.sourceFingerprint || source.activeRecipeId !== current.baseRecipeId) { await finish("CANCELLED", "SOURCE_CHANGED"); continue; }
      const previousRequest = current.request as unknown as DiscoveryRequest;
      const originalDemandId = typeof previousRequest.demand?.searchId === "string" ? previousRequest.demand.searchId : undefined;
      const originalDemand = originalDemandId ? await currentDemand(tx, source, now, originalDemandId) : null;
      const demand = current.setupDeadlineAt ? originalDemand : originalDemand ?? await currentDemand(tx, source, now);
      if (!demand) { await finish("CANCELLED", "NO_ACTIVE_DEMAND"); continue; }
      const request = requestFor(source, demand);
      if (current.setupDeadlineAt && (current.setupDeadlineAt.getTime() !== (await demandSetupDeadline(tx, demand, source, now)).getTime() ||
          !sameSetupIntent(previousRequest, request))) { await finish("CANCELLED", "DEMAND_CHANGED"); continue; }
      const ownership = await discoveryJobOwnership(tx, current, now);
      if (ownership.repairAuthorityLost) { await finish("CANCELLED", "REPAIR_AUTHORITY_CHANGED"); continue; }
      if (ownership.blocked) continue;
      const recovery = readLearningRepairRecoveryOf(current.result);
      // The installed local reader does not change when Vercel deploys. An old
      // runtime must leave this new-code recovery queued, without starting its clock.
      if (recovery && recovery.runtimeVersion !== runtimeVersion) continue;
      const deadlineAt = current.deadlineAt ?? new Date(now.getTime() + DISCOVERY_DEADLINE_MS);
      const leaseDeadline = effectiveDiscoveryDeadline({ setupDeadlineAt: current.setupDeadlineAt, deadlineAt });
      // Legacy jobs can rebind to replacement demand under their original
      // pickup clock. For all jobs a changed request clears prior challenges.
      const requestChanged = canonical(current.request) !== canonical(request);
      const runtimeChanged = current.attempts > 0 && runtimeVersion !== undefined &&
        readLearningExecutionRuntime(current.result) !== runtimeVersion;
      return tx.courseDiscoveryJob.update({ where: { id: current.id }, data: {
        status: "RUNNING", attempts: { increment: 1 }, workerId, firstPickedUpAt: current.firstPickedUpAt ?? now,
        deadlineAt, leaseToken: randomUUID(), leaseExpiresAt: new Date(Math.min(leaseDeadline.getTime(), now.getTime() + DISCOVERY_LEASE_MS)),
        request: json(request), outcome: null,
        ...(runtimeVersion ? { result: json({ ...(current.result && typeof current.result === "object" &&
          !Array.isArray(current.result) ? current.result : {}), executionRuntimeVersion: runtimeVersion }) } : {}),
        ...(requestChanged || runtimeChanged ? { checkpoint: current.attempts > 0 ? { requestRebound: requestChanged,
          ...(runtimeChanged ? { executionRuntimeChanged: true } : {}) } : Prisma.DbNull,
          candidate: Prisma.DbNull, candidateHash: null, verification: Prisma.DbNull } : {}),
      } });
    }
    return null;
  });
}

async function owned(tx: Tx, jobId: string, leaseToken: string) {
  const identity = await tx.courseDiscoveryJob.findUnique({ where: { id: jobId }, select: { courseId: true } });
  if (!identity) conflict();
  await lockSource(tx, identity.courseId);
  await tx.$queryRaw`SELECT "id" FROM "CourseDiscoveryJob" WHERE "id" = ${jobId} FOR UPDATE`;
  const now = await databaseNow(tx);
  const job = await tx.courseDiscoveryJob.findUnique({ where: { id: jobId } });
  if (!job || job.status !== "RUNNING" || !job.activeTargetKey || job.leaseToken !== leaseToken ||
      !job.leaseExpiresAt || job.leaseExpiresAt <= now || !job.deadlineAt ||
      effectiveDiscoveryDeadline({ setupDeadlineAt: job.setupDeadlineAt, deadlineAt: job.deadlineAt }) <= now) conflict();
  const source = await loadSource(tx, { courseId: job.courseId, offeringId: job.offeringId ?? undefined });
  const request = job.request as unknown as DiscoveryRequest;
  const claimedContext = request.trustedContext;
  if (claimedContext !== undefined && !isCurrentTrustedContext(claimedContext, source.trustedContext)) conflict();
  if (job.setupDeadlineAt && !request.demand) conflict();
  const demand = await currentDemand(tx, source, now, job.setupDeadlineAt ? request.demand?.searchId : undefined);
  if (source.sourceFingerprint !== job.sourceFingerprint || source.activeRecipeId !== job.baseRecipeId || !demand ||
      job.setupDeadlineAt && (job.setupDeadlineAt.getTime() !== (await demandSetupDeadline(tx, demand, source, now)).getTime() ||
        !sameSetupIntent(request, requestFor(source, demand))) ||
      (await discoveryJobOwnership(tx, job, now)).blocked) conflict();
  return { job, now, source };
}

export async function heartbeatDiscoveryJob(jobId: string, leaseToken: string) {
  return transaction(async tx => {
    const { job, now } = await owned(tx, jobId, leaseToken);
    const deadline = effectiveDiscoveryDeadline({ setupDeadlineAt: job.setupDeadlineAt, deadlineAt: job.deadlineAt! });
    return tx.courseDiscoveryJob.update({ where: { id: job.id }, data: { leaseExpiresAt: new Date(Math.min(deadline.getTime(), now.getTime() + DISCOVERY_LEASE_MS)) } });
  });
}
export async function checkpointDiscoveryJob(jobId: string, leaseToken: string, checkpoint: unknown) {
  if (Buffer.byteLength(JSON.stringify(checkpoint) ?? "", "utf8") > 32_768) throw new Error("Checkpoint is too large.");
  return transaction(async tx => {
    const { job } = await owned(tx, jobId, leaseToken);
    return tx.courseDiscoveryJob.update({ where: { id: job.id }, data: { checkpoint: checkpoint === null ? Prisma.JsonNull : json(checkpoint) } });
  });
}
export async function failDiscoveryJob(jobId: string, leaseToken: string, reason: string, retryable = false, terminalDiagnostic?: unknown) {
  z.enum(["TOOL_FAILURE", "UNSUPPORTED", "ACCESS_REQUIRED", "DEADLINE", "CANCELLED"]).parse(reason);
  const diagnostic = terminalDiagnostic === undefined ? undefined : parseWorkerTerminalDiagnostic(terminalDiagnostic);
  if (terminalDiagnostic !== undefined && !diagnostic) throw new Error("Invalid terminal diagnostic.");
  return transaction(async tx => {
    const { job, now } = await owned(tx, jobId, leaseToken);
    const retry = retryable && reason === "TOOL_FAILURE" && job.attempts < DISCOVERY_MAX_ATTEMPTS;
    const previousResult = job.result === null ? {} : job.result && typeof job.result === "object" && !Array.isArray(job.result) ? job.result : null;
    return tx.courseDiscoveryJob.update({ where: { id: job.id }, data: {
      status: retry ? "QUEUED" : reason === "CANCELLED" ? "CANCELLED" : reason === "DEADLINE" ? "TIMED_OUT" : "FAILED",
      activeTargetKey: retry ? job.activeTargetKey : null, leaseToken: null, leaseExpiresAt: null,
      outcome: reason, completedAt: retry ? null : now,
      ...(diagnostic && previousResult ? { result: json({ ...previousResult, workerFailure: {
        version: 1, attempt: job.attempts, terminal: !retry, observedAt: now.toISOString(), diagnostic,
      } }) } : {}),
    } });
  });
}

/** Engineering reads the original terminal failure; it never reopens its lease
 * or changes its customer deadline. Every write/ownership handoff rechecks this
 * snapshot against current saved demand and the current source. */
export async function currentDiscoveryEngineeringFailure(tx: Pick<Tx, "courseDiscoveryJob" | "course" | "courseOffering" |
  "teeSearch" | "coursePreference" | "courseDiscoveryPilotEnrollment" | "courseProbe">, jobId: string, now: Date) {
  const job = await tx.courseDiscoveryJob.findUnique({ where: { id: jobId } });
  if (!job || !["FAILED", "TIMED_OUT"].includes(job.status) ||
      !["TOOL_FAILURE", "UNSUPPORTED", "DEADLINE"].includes(job.outcome ?? "") ||
      job.attempts < 1 || job.attempts > DISCOVERY_MAX_ATTEMPTS || !job.firstPickedUpAt || !job.deadlineAt || !job.completedAt ||
      job.deadlineAt.getTime() - job.firstPickedUpAt.getTime() !== DISCOVERY_DEADLINE_MS ||
      job.completedAt < job.firstPickedUpAt || job.completedAt > now || job.activeTargetKey !== null) return null;
  const parsed = z.object({
    target: z.object({ courseId: z.string().min(1).max(128), offeringId: z.string().min(1).max(128).optional(),
      kind: z.enum(["OUTDOOR", "SIMULATOR"]) }).strict(),
    demand: z.object({ searchId: z.string().min(1).max(128), alertGeneration: z.number().int().nonnegative() }).strict(),
    input: accessExecutionInputSchema,
  }).passthrough().safeParse(job.request);
  if (!parsed.success) return null;
  const request = parsed.data as unknown as DiscoveryRequest & { demand: NonNullable<DiscoveryRequest["demand"]> };
  if (request.target.courseId !== job.courseId || (request.target.offeringId ?? null) !== job.offeringId ||
      !await isDiscoveryPilotSearch(request.demand.searchId, process.env, tx)) return null;
  let source: Source;
  try { source = await loadSource(tx, request.target); }
  catch (error) { if (error instanceof DiscoveryConflictError) return null; throw error; }
  if (source.sourceFingerprint !== job.sourceFingerprint || source.activeRecipeId !== job.baseRecipeId) return null;
  const search = await tx.teeSearch.findUnique({ where: { id: request.demand.searchId }, select: searchSelect });
  if (!search || !activeSearch(search, source, now) || search.alertGeneration !== request.demand.alertGeneration ||
      canonical(requestFor(source, search)) !== canonical(request)) return null;
  const preferences = await tx.coursePreference.findMany({ where: { teeSearchId: search.id,
    ...courseMonitoringPreferenceTarget(job) }, select: { courseId: true }, take: 2 });
  if (preferences.length !== 1) return null;
  if (await tx.courseProbe.findFirst({ where: { teeSearchId: search.id, courseId: job.courseId, offeringId: job.offeringId,
    outcome: { in: ["MATCH_FOUND", "NO_MATCH"] }, observedAt: { gte: job.completedAt } }, select: { id: true } })) return null;
  return { job, request, source, search };
}

const challengeSchema = z.object({
  id: z.string().uuid(), recipeHash: z.string().regex(/^[a-f0-9]{64}$/u), issuedAt: z.string().datetime(),
  input: accessExecutionInputSchema, result: accessExecutionResultSchema.optional(), receivedAt: z.string().datetime().optional(),
}).strict();
export const discoveryVerificationDurationSchema = z.number().int().min(15).max(480);
const durationSelectionSchema = z.object({ searchId: z.string().min(1).max(128), alertGeneration: z.number().int().nonnegative(),
  minutes: discoveryVerificationDurationSchema }).strict();
const verificationSchema = z.object({ version: z.literal(1), challenges: z.array(challengeSchema).length(2),
  executionRuntimeVersion: z.string().regex(/^[a-f0-9]{40}$/u).optional(),
  durationSelection: durationSelectionSchema.optional(),
  sourceEvidence: discoverySourceEvidenceSchema.optional() }).strict();

async function assertAnyDurationDemand(tx: Tx, source: Source, request: DiscoveryRequest, now: Date,
  selection: z.infer<typeof durationSelectionSchema> | undefined) {
  if (!selection) return;
  if (request.durationPreference !== "ANY" || request.target.kind !== "SIMULATOR" || source.target.kind !== "SIMULATOR" || !request.demand ||
      selection.searchId !== request.demand.searchId || selection.alertGeneration !== request.demand.alertGeneration) conflict();
  const search = await currentDemand(tx, source, now, selection.searchId);
  if (!search || search.id !== selection.searchId || search.alertGeneration !== selection.alertGeneration || search.durationMinutes !== null) conflict();
}

async function assertVerificationDuration(tx: Tx, source: Source, request: DiscoveryRequest, now: Date,
  verification: z.infer<typeof verificationSchema>) {
  await assertAnyDurationDemand(tx, source, request, now, verification.durationSelection);
  const duration = verification.durationSelection?.minutes;
  if (duration !== undefined && verification.challenges.some(c => c.input.durationMinutes !== duration)) conflict();
}
const activationSchema = z.object({ jobId: z.string(), target: z.object({ courseId: z.string(), offeringId: z.string().optional(), kind: z.enum(["OUTDOOR", "SIMULATOR"]) }).strict(),
  recipeId: z.string(), version: z.number().int().positive(), hash: z.string().regex(/^[a-f0-9]{64}$/u) }).strict();

function localSlotTime(iso: string, timeZone: string) {
  const parts = new Map(new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .formatToParts(new Date(iso)).map(part => [part.type, part.value]));
  return { date: `${parts.get("year")}-${parts.get("month")}-${parts.get("day")}`, time: `${parts.get("hour")}:${parts.get("minute")}` };
}
function bindRecipe(recipe: CourseAccessRecipeData, source: Source, sourceEvidence?: DiscoverySourceEvidence, request?: DiscoveryRequest) {
  const normalizeName = (value: string) => value.normalize("NFKC").replace(/\s+/gu, " ").trim().toLocaleLowerCase("en-US");
  if (canonical(recipe.target) !== canonical(source.target) || recipe.source.timeZone !== source.identity.timeZone ||
    normalizeName(recipe.source.venueName) !== normalizeName(source.identity.name) ||
    recipe.source.venueAddress !== undefined && normalizeName(recipe.source.venueAddress) !== normalizeName(source.identity.address ?? "") ||
    source.identity.officialUrl && recipe.source.officialUrl !== source.identity.officialUrl) conflict();
  if (sourceEvidence && (sourceEvidence.officialUrl !== recipe.source.officialUrl ||
      sourceEvidence.observedBookingUrl !== recipe.source.bookingUrl)) conflict();
  if (source.identity.bookingUrl && recipe.source.bookingUrl !== source.identity.bookingUrl && !sourceEvidence) conflict();
  if (recipe.engine === "EXISTING_ADAPTER" && recipe.adapter.family === "ACUITY" && recipe.adapter.officialContactProof) {
    const proof = recipe.adapter.officialContactProof, phone = source.trustedContext.canonicalCoursePhone;
    if (!phone || proof.canonicalPhoneSha256 !== createHash("sha256").update(JSON.stringify(phone)).digest("hex") ||
        proof.venueName !== source.identity.name || proof.venueAddress !== source.identity.address ||
        proof.officialUrl !== recipe.source.officialUrl || proof.bookingUrl !== recipe.source.bookingUrl ||
        proof.timeZone !== source.identity.timeZone ||
        request !== undefined && !isCurrentTrustedContext(request.trustedContext, source.trustedContext)) conflict();
  }
  if (recipe.engine === "EXISTING_ADAPTER" && recipe.adapter.family === "USCHEDULE" &&
      recipe.adapter.publicLocationProof?.kind === "PUBLIC_LOCATION_SERVICE_POOL_V1") {
    const proof = recipe.adapter.publicLocationProof.official, phone = source.trustedContext.canonicalCoursePhone;
    if (!phone || proof.phoneSha256 !== createHash("sha256").update(JSON.stringify(phone)).digest("hex") ||
        proof.venueName !== source.identity.name || proof.entryUrl !== recipe.source.bookingUrl ||
        request !== undefined && !isCurrentTrustedContext(request.trustedContext, source.trustedContext)) conflict();
  }
  if (recipe.engine === "EXISTING_ADAPTER" && recipe.adapter.family === "CPS") {
    const proof = recipe.adapter.officialPostalConflictProof;
    if (proof && (!source.trustedContext.canonicalCoursePhone ||
        proof.canonicalCoursePhone !== source.trustedContext.canonicalCoursePhone ||
        normalizeName(proof.canonicalAddress) !== normalizeName(source.identity.address ?? "") ||
        proof.officialUrl !== recipe.source.officialUrl || proof.bookingUrl !== recipe.source.bookingUrl ||
        normalizeName(proof.venueName) !== normalizeName(source.identity.name) || proof.timeZone !== source.identity.timeZone ||
        proof.tenant !== recipe.adapter.tenant || proof.catalogHash !== recipe.adapter.catalogHash ||
        canonical(proof.courseIds) !== canonical(recipe.adapter.courseIds) ||
        request !== undefined && !isCurrentTrustedContext(request.trustedContext, source.trustedContext))) conflict();
  }
  if (recipe.engine === "EXISTING_ADAPTER" && recipe.adapter.family === "FOREUP" && recipe.adapter.officialRouteOwnershipProof) {
    const proof = recipe.adapter.officialRouteOwnershipProof;
    if (!source.trustedContext.canonicalCoursePhone || proof.publicCoursePhone !== source.trustedContext.canonicalCoursePhone ||
        proof.canonicalAddress !== source.identity.address || proof.officialUrl !== recipe.source.officialUrl || proof.bookingUrl !== recipe.source.bookingUrl ||
        proof.venueName !== source.identity.name || proof.timeZone !== source.identity.timeZone ||
        request !== undefined && !isCurrentTrustedContext(request.trustedContext, source.trustedContext)) conflict();
  }
  if (recipe.engine === "EXISTING_ADAPTER" && recipe.adapter.family === "TEEITUP" && recipe.adapter.officialStreetTypeOmittedProof) {
    const proof = recipe.adapter.officialStreetTypeOmittedProof;
    if (!source.trustedContext.canonicalCoursePhone || proof.publicCoursePhone !== source.trustedContext.canonicalCoursePhone ||
        proof.canonicalAddress !== source.identity.address || proof.officialUrl !== recipe.source.officialUrl || proof.bookingUrl !== recipe.source.bookingUrl ||
        proof.venueName !== source.identity.name || proof.timeZone !== source.identity.timeZone || proof.alias !== recipe.adapter.alias ||
        recipe.adapter.facilityIds.length !== 1 || proof.facilityId !== recipe.adapter.facilityIds[0] ||
        request !== undefined && !isCurrentTrustedContext(request.trustedContext, source.trustedContext)) conflict();
  }
  if (recipe.engine === "EXISTING_ADAPTER" && recipe.adapter.family === "TEEITUP" && recipe.adapter.officialContactChainProof) {
    const proof = recipe.adapter.officialContactChainProof;
    if (proof.canonicalAddress !== source.identity.address || proof.officialUrl !== recipe.source.officialUrl ||
        proof.bookingUrl !== recipe.source.bookingUrl || proof.venueName !== source.identity.name || proof.timeZone !== source.identity.timeZone ||
        proof.alias !== recipe.adapter.alias || recipe.adapter.facilityIds.length !== 1 || proof.facilityId !== recipe.adapter.facilityIds[0]) conflict();
  }
  if (recipe.engine === "EXISTING_ADAPTER" && recipe.adapter.family === "TEEITUP" && recipe.adapter.officialDelegatedBookingProof?.physicalContactProof) {
    const outer = recipe.adapter.officialDelegatedBookingProof, proof = outer.physicalContactProof!;
    if (!source.trustedContext.canonicalCoursePhone || proof.publicCoursePhone !== source.trustedContext.canonicalCoursePhone ||
        proof.canonicalAddress !== source.identity.address || proof.canonicalName !== source.identity.name || proof.officialUrl !== recipe.source.officialUrl ||
        proof.bookingUrl !== recipe.source.bookingUrl || outer.timeZone !== source.identity.timeZone || outer.alias !== recipe.adapter.alias ||
        recipe.adapter.facilityIds.length !== 1 || outer.facilityId !== recipe.adapter.facilityIds[0] ||
        request !== undefined && !isCurrentTrustedContext(request.trustedContext, source.trustedContext)) conflict();
  }
}

export async function proposeDiscoveryRecipe(jobId: string, leaseToken: string, proposed: unknown, observedSource?: unknown, verificationDurationMinutes?: number) {
  const recipe = parseAccessRecipe(proposed);
  const recipeHash = hashAccessRecipe(recipe);
  const sourceEvidence = discoverySourceEvidenceSchema.optional().parse(observedSource);
  const selectedDuration = discoveryVerificationDurationSchema.optional().parse(verificationDurationMinutes);
  return transaction(async tx => {
    const { job, now, source } = await owned(tx, jobId, leaseToken);
    const request = job.request as unknown as DiscoveryRequest;
    const recovery = readLearningRepairRecoveryOf(job.result);
    if (recovery?.preparedRecipeHash) {
      const prepared = (job.result as Record<string, unknown>).preparedLearningRecipe as {
        sourceEvidence?: DiscoverySourceEvidence; verificationDurationMinutes?: number;
      } | undefined;
      if (!prepared || recovery.preparedRecipeHash !== recipeHash ||
          canonical(prepared.sourceEvidence) !== canonical(sourceEvidence) ||
          prepared.verificationDurationMinutes !== selectedDuration) conflict();
    }
    if (selectedDuration !== undefined && !request.demand) conflict();
    const durationSelection = selectedDuration === undefined ? undefined : durationSelectionSchema.parse({
      searchId: request.demand!.searchId, alertGeneration: request.demand!.alertGeneration, minutes: selectedDuration });
    await assertAnyDurationDemand(tx, source, request, now, durationSelection);
    if (job.candidateHash === recipeHash && job.verification) {
      const verification = verificationSchema.parse(job.verification);
      if (canonical(durationSelection) !== canonical(verification.durationSelection)) conflict();
      await assertVerificationDuration(tx, source, request, now, verification);
      if (sourceEvidence && canonical(sourceEvidence) !== canonical(verification.sourceEvidence)) conflict();
      bindRecipe(recipe, source, verification.sourceEvidence, job.request as unknown as DiscoveryRequest);
      return { recipeHash, challenges: verification.challenges.map(challenge => ({ id: challenge.id, recipeHash: challenge.recipeHash, input: challenge.input, issuedAt: challenge.issuedAt, completed: Boolean(challenge.result) })) };
    }
    bindRecipe(recipe, source, sourceEvidence, job.request as unknown as DiscoveryRequest);
    const input = accessExecutionInputSchema.parse((job.request as unknown as DiscoveryRequest).input);
    // Selection grants no source proof. Both fixed executor challenges must
    // independently verify this actual public rental length before activation.
    if (durationSelection) input.durationMinutes = durationSelection.minutes;
    // Verification inputs never become customer demand or customer matches.
    // A neighboring outdoor party tests parameterization, not universal party support.
    const alternate = { ...input, players: source.offering ? input.players : input.players < 4 ? input.players + 1 : input.players - 1 };
    if (source.offering) {
      const next = new Date(`${input.date}T12:00:00.000Z`);
      next.setUTCDate(next.getUTCDate() + 1);
      alternate.date = next.toISOString().slice(0, 10);
    }
    const challenges = [input, alternate].map(value => ({ id: randomUUID(), recipeHash, input: accessExecutionInputSchema.parse(value), issuedAt: now.toISOString() }));
    await tx.courseDiscoveryJob.update({ where: { id: job.id }, data: { candidate: json(recipe), candidateHash: recipeHash,
      verification: json({ version: 1, challenges,
        ...(readLearningExecutionRuntime(job.result) ? { executionRuntimeVersion: readLearningExecutionRuntime(job.result) } : {}),
        ...(durationSelection ? { durationSelection } : {}), ...(sourceEvidence ? { sourceEvidence } : {}) }) } });
    return { recipeHash, challenges: challenges.map(challenge => ({ ...challenge, completed: false })) };
  });
}

/** Only the fixed HMAC-authenticated executor calls this; model proposals cannot supply proofs. */
export async function recordDiscoveryVerification(input: { jobId: string; leaseToken: string; challengeId: string; recipeHash: string; input: AccessExecutionInput; result: unknown }) {
  const result = accessExecutionResultSchema.parse(input.result);
  return transaction(async tx => {
    const { job, now, source } = await owned(tx, input.jobId, input.leaseToken);
    const recipe = parseAccessRecipe(job.candidate);
    const verification = verificationSchema.parse(job.verification);
    await assertVerificationDuration(tx, source, job.request as unknown as DiscoveryRequest, now, verification);
    bindRecipe(recipe, source, verification.sourceEvidence, job.request as unknown as DiscoveryRequest);
    const challenge = verification.challenges.find(item => item.id === input.challengeId);
    if (!challenge || input.recipeHash !== job.candidateHash || result.evidence.recipeHash !== job.candidateHash ||
      hashAccessRecipe(recipe) !== job.candidateHash || canonical(input.input) !== canonical(challenge.input)) conflict();
    if (challenge.result) {
      if (canonical(challenge.result) !== canonical(result)) conflict();
      return { verifiedCount: verification.challenges.filter(item => item.result).length };
    }
    const observed = Date.parse(result.observedAt);
    if (!isReaderObservationCurrent(observed, Date.parse(challenge.issuedAt), now.getTime()) ||
      result.sourceUrl !== recipe.source.bookingUrl || !result.complete || !["AVAILABLE", "EMPTY"].includes(result.status) ||
      !result.evidence.venueVerified || !result.evidence.dateVerified || !source.offering && !result.evidence.capacityVerified ||
      !result.evidence.durationVerified || !result.evidence.completeVerified ||
      (result.status === "AVAILABLE") !== (result.slots.length > 0)) conflict();
    for (const slot of result.slots) {
      const start = localSlotTime(slot.startsAt, challenge.input.timeZone);
      const correctBookingLink = recipe.engine === "EXISTING_ADAPTER" && recipe.adapter.family === "CHRONOGOLF"
        ? isChronogolfRecipeSlotLink(recipe.source.bookingUrl, recipe.adapter, challenge.input.date, slot)
        : recipe.engine === "EXISTING_ADAPTER" && recipe.adapter.family === "YOUCANBOOKME"
          ? isYouCanBookRecipeSlotLink(recipe.source.bookingUrl, recipe.adapter, slot)
        : new URL(slot.bookingUrl).origin === new URL(recipe.source.bookingUrl).origin;
      if (start.date !== challenge.input.date || start.time < challenge.input.startTime || start.time >= challenge.input.endTime ||
        !correctBookingLink) conflict();
      if (recipe.engine === "EXISTING_ADAPTER" && recipe.adapter.family === "TEEITUP" &&
          !isTeeItUpRecipeSlotLink(recipe.source.bookingUrl, challenge.input.date, recipe.adapter.facilityIds, slot)) conflict();
      if (!source.offering && slot.availableSpots < challenge.input.players) conflict();
      if (challenge.input.durationMinutes) {
        if (!slot.endsAt || Date.parse(slot.endsAt) - Date.parse(slot.startsAt) !== challenge.input.durationMinutes * 60_000) conflict();
        const windowEnd = parseCourseLocalWindowEnd(challenge.input.date, challenge.input.endTime, challenge.input.timeZone);
        if (Date.parse(slot.endsAt) > windowEnd.getTime()) conflict();
      }
    }
    challenge.result = result;
    challenge.receivedAt = now.toISOString();
    await tx.courseDiscoveryJob.update({ where: { id: job.id }, data: { verification: json(verification) } });
    return { verifiedCount: verification.challenges.filter(item => item.result).length };
  });
}

export async function activateDiscoveryRecipe(jobId: string, leaseToken: string) {
  return transaction(async tx => {
    const completed = await tx.courseDiscoveryJob.findUnique({ where: { id: jobId } });
    if (completed?.status === "SUCCEEDED" && completed.leaseToken === leaseToken) return activationSchema.parse(completed.result);
    const { job, now, source } = await owned(tx, jobId, leaseToken);
    const recovery = readLearningRepairRecoveryOf(job.result);
    const recoveryOwner = recovery ? await learningRepairReadOwner(tx, job, now) : null;
    if (recovery && recoveryOwner?.kind !== "OWNED_REPAIR") conflict();
    const recipe = parseAccessRecipe(job.candidate);
    const verification = verificationSchema.parse(job.verification);
    await assertVerificationDuration(tx, source, job.request as unknown as DiscoveryRequest, now, verification);
    bindRecipe(recipe, source, verification.sourceEvidence, job.request as unknown as DiscoveryRequest);
    if (hashAccessRecipe(recipe) !== job.candidateHash || verification.challenges.some(challenge => !challenge.result || !challenge.receivedAt || challenge.recipeHash !== job.candidateHash)) conflict();
    const verifiedDurations = verification.challenges.flatMap(challenge => challenge.input.durationMinutes ? [challenge.input.durationMinutes] : []);
    if (source.offering && verifiedDurations.length !== verification.challenges.length) conflict();
    const latest = await tx.courseAccessRecipe.findFirst({ where: { targetKey: job.targetKey }, orderBy: { version: "desc" }, select: { version: true } });
    const stored = await tx.courseAccessRecipe.create({ data: { targetKey: job.targetKey, courseId: job.courseId,
      offeringId: job.offeringId, version: (latest?.version ?? 0) + 1, hash: job.candidateHash!, sourceFingerprint: job.sourceFingerprint,
      payload: json(recipe), verification: json(verification) } });
    const updated = source.offering
      ? await tx.courseOffering.updateMany({ where: { id: source.offering.id, activeAccessRecipeId: job.baseRecipeId }, data: {
          activeAccessRecipeId: stored.id, monitoringRevision: { increment: 1 }, publicAccessStatus: "PUBLIC",
          automationEligibility: "ALLOWED",
          verifiedAt: now, evidenceUrl: recipe.source.officialUrl, bookingUrl: recipe.source.bookingUrl,
          supportedDurationsMinutes: [...new Set([...source.offering.supportedDurationsMinutes, ...verifiedDurations])].sort((a, b) => a - b),
        } })
      : await tx.course.updateMany({ where: { id: source.course.id, activeAccessRecipeId: job.baseRecipeId }, data: {
          activeAccessRecipeId: stored.id, bookingMethod: "PUBLIC_ONLINE", bookingAccessMode: "PUBLIC_SIGNED_OUT",
          automationEligibility: "ALLOWED", automationReason: "NONE", detectedBookingUrl: recipe.source.bookingUrl,
        } });
    if (updated.count !== 1) conflict();
    // The recipe row has not left this transaction. Bind it to the final
    // proven access facts before publishing the active pointer.
    const adopted = await loadSource(tx, source.target);
    await tx.courseAccessRecipe.update({ where: { id: stored.id }, data: { sourceFingerprint: adopted.sourceFingerprint } });
    const result = { jobId, target: source.target, recipeId: stored.id, version: stored.version, hash: stored.hash };
    await tx.courseDiscoveryJob.update({ where: { id: job.id }, data: {
      // Retain the finished token solely to make an ambiguous activation response
      // idempotent. No operation can renew or write a SUCCEEDED job.
      status: "SUCCEEDED", activeTargetKey: null, leaseExpiresAt: null, completedAt: now, outcome: "RECIPE_READY", result: json(result),
    } });
    if (recovery && recoveryOwner?.kind === "OWNED_REPAIR" && recoveryOwner.simulatorOfferingId) {
      const ownerRun = await tx.automationRun.findUniqueOrThrow({ where: { id: recovery.batchId } });
      const marker = learningRecipeHandoffSchema.parse({ version: 1, phase: "METHOD_REPLAYED_MONITORING_PENDING",
        recovery, recipeId: stored.id, recipeHash: stored.hash, sourceFingerprint: adopted.sourceFingerprint,
        handedOffAt: now.toISOString() });
      const saved = await tx.automationRun.updateMany({ where: { id: ownerRun.id, status: "RUNNING",
        audit: { equals: ownerRun.audit as Prisma.InputJsonValue } },
        data: { status: "COMPLETED", completedAt: now, outcome: "simulator_method_replayed",
          audit: json({ ...(ownerRun.audit as Record<string, unknown>), learningRecoveryHandoff: marker }) } });
      if (saved.count !== 1) conflict();
    } else if (recovery && recoveryOwner?.kind === "OWNED_REPAIR") {
      const codingOwner = await tx.courseSupportBatch.findUnique({ where: { id: recovery.batchId },
        select: { leaseToken: true, ownerThreadId: true } });
      if (!codingOwner || codingOwner.ownerThreadId !== recovery.ownerThreadId ||
          codingOwner.ownerThreadId !== recoveryOwner.ownerThreadId) conflict();
      await handoffLearningRecipeInTransaction(tx, { batchId: recovery.batchId, leaseToken: codingOwner.leaseToken,
        ownerThreadId: recovery.ownerThreadId, releaseSha: recovery.releaseSha,
        originalJobId: recovery.originalJobId, jobId: job.id }, true);
    }
    return result;
  });
}

export async function getActiveAccessRecipe(target: { courseId: string; offeringId?: string }) {
  return transaction(tx => getActiveAccessRecipeInTransaction(tx, target));
}

// A site's public link can redirect from its tenant root to the exact calendar
// a previous check verified. Only the signed browser retry uses this comparison.
// Do not change discovery admission, recipe execution or the stored source.
export async function matchesSavedCpsCalendar(courseId: string, recipeId: string, root: string) {
  const tenant = /^https:\/\/([a-z0-9-]+)\.cps\.golf\/$/u.exec(root)?.[1];
  if (!tenant) return false;
  return transaction(async tx => {
    const source = await loadSource(tx, { courseId });
    const { course } = source;
    if (source.activeRecipeId !== recipeId || course.detectedBookingUrl !== root ||
        course.providerFamilyKey !== "CPS" || !course.isPublic || course.monitoringMode !== "AUTOMATIC" ||
        course.bookingMethod !== "PUBLIC_ONLINE" || course.bookingAccessMode !== "PUBLIC_SIGNED_OUT" ||
        course.automationEligibility !== "ALLOWED" || course.automationReason !== "NONE" ||
        !source.identity.officialUrl || !course.address || !source.trustedContext.canonicalCoursePhone) return false;
    const stored = await tx.courseAccessRecipe.findUnique({ where: { id: recipeId } });
    const bookingUrl = root + "onlineresweb/search-teetime";
    if (!stored || stored.targetKey !== targetKey(source.target) ||
        getDiscoverySourceFingerprint({ ...course, detectedBookingUrl: bookingUrl }) !== stored.sourceFingerprint) return false;
    const recipe = parseAccessRecipe(stored.payload);
    if (recipe.engine !== "EXISTING_ADAPTER" || recipe.adapter.family !== "CPS" ||
        recipe.adapter.publicCatalogMode !== "OFFICIAL_NAMED_ONLINE_COURSES" ||
        recipe.adapter.tenant !== tenant || !recipe.source.venueAddress || recipe.source.bookingUrl !== bookingUrl) return false;
    bindRecipe(recipe, { ...source, identity: { ...source.identity, bookingUrl } });
    return hashAccessRecipe(recipe) === stored.hash;
  }).catch((error: unknown) => {
    if (error instanceof z.ZodError || error instanceof DiscoveryConflictError) return false;
    throw error;
  });
}

/** Read the current method in the caller's transaction without acquiring ownership or mutating it. */
export async function getActiveAccessRecipeInTransaction(tx: Pick<Tx, "course" | "courseOffering" | "courseAccessRecipe">,
  target: { courseId: string; offeringId?: string }) {
  const source = await loadSource(tx, target);
  if (!source.activeRecipeId) return null;
  const stored = await tx.courseAccessRecipe.findUnique({ where: { id: source.activeRecipeId } });
  if (!stored || stored.targetKey !== targetKey(target)) return null;
  const binding = savedBindingSource(stored, source);
  if (!binding) return null;
  try {
    const recipe = parseAccessRecipe(stored.payload);
    bindRecipe(recipe, binding);
    return hashAccessRecipe(recipe) === stored.hash ? { record: stored, recipe, trustedContext: source.trustedContext } : null;
  } catch (error) {
    // An obsolete or invalid recipe is missing coverage. Let admission clear
    // its pointer and repair it, while database/runtime failures still surface.
    if (error instanceof z.ZodError || error instanceof DiscoveryConflictError) return null;
    throw error;
  }
}
export const getActiveRecipe = getActiveAccessRecipe;

/** Called inside the search result transaction, before canonical match writes. */
export async function assertActiveAccessRecipeInTransaction(tx: Tx, target: { courseId: string; offeringId?: string }, recipeId: string) {
  await lockSource(tx, target.courseId);
  const source = await loadSource(tx, target);
  if (source.activeRecipeId !== recipeId) conflict();
  const record = await tx.courseAccessRecipe.findUnique({ where: { id: recipeId } });
  if (!record || record.targetKey !== targetKey(target)) conflict();
  const binding = savedBindingSource(record, source);
  if (!binding) conflict();
  const recipe = parseAccessRecipe(record.payload);
  bindRecipe(recipe, binding);
  if (hashAccessRecipe(recipe) !== record.hash) conflict();
  return record;
}

export async function degradeRecipe(target: { courseId: string; offeringId?: string }, recipeId: string) {
  return transaction(async tx => {
    await lockSource(tx, target.courseId);
    const source = await loadSource(tx, target);
    if (source.activeRecipeId !== recipeId) return false;
    const updated = source.offering
      ? await tx.courseOffering.updateMany({ where: { id: source.offering.id, activeAccessRecipeId: recipeId }, data: { activeAccessRecipeId: null, monitoringRevision: { increment: 1 } } })
      : await tx.course.updateMany({ where: { id: source.course.id, activeAccessRecipeId: recipeId }, data: { activeAccessRecipeId: null } });
    return updated.count === 1;
  });
}
