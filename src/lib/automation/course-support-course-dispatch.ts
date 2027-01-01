import { createHash, randomUUID } from "node:crypto";
import { isAbsolute, posix, win32 } from "node:path";

import { Prisma, type CourseSupportBatchStatus } from "@prisma/client";

import { prisma } from "@/lib/prisma";
import { AUTOMATION_WORKERS } from "./worker-state";
import { earliestPotentiallyActiveSearchDate, isSearchWindowActive } from "./date-boundary";
import { getSyntheticMultiCycleExpiresAt } from "./synthetic-test-window";
import { listSimulatorSupportDispatchCandidates, reconcileSimulatorCapabilityWakeups, validateSimulatorEngineeringAuthority } from "./simulator-support-incidents";
import { createSimulatorSupportIntentDigest, isCurrentSimulatorSupportSource, isValidSimulatorEngineeringAuthority, isValidSimulatorSupportClaim, simulatorSupportReservesImplementation, SIMULATOR_SUPPORT_SOURCE_SELECT, type SimulatorEngineeringAuthority, type SimulatorSupportClaim, type SimulatorSupportSource } from "./simulator-support-policy";
import { deferredOutdoorImplementations } from "./outdoor-season-review";
import { getSimulatorOfferingSourceFingerprint } from "@/lib/simulators/source-fingerprint";
import { readSimulatorResearchFailureMemory, type SimulatorResearchFailureMemory, type SimulatorResearchState } from "./simulator-support-research-policy";
import {
  confirmCourseSupportContinuationSent,
  COURSE_SUPPORT_CONTINUATION_POLICY_VERSION,
  COURSE_SUPPORT_CONTINUATION_TICK_MS,
  assessCourseSupportContinuationCandidate,
  readCourseSupportContinuationLedger,
  latestConfirmedNativeContinuation,
  reserveCourseSupportContinuationReceipt,
  type CourseSupportContinuationCheckpoint,
  type CourseSupportContinuationLedger,
  type CourseSupportReviewedToolingRepair,
} from "./course-support-continuation";
import {
  COURSE_DISPATCH_SOURCE_SELECT,
  createCourseDispatchIntentDigest,
  isCurrentCourseDispatchSource,
  isNaturallyCompletedCourseDispatchSource,
  type CourseDispatchSourceRef,
} from "./course-support-dispatch-intent";
import { archivedEndedDemandDispatch, createCourseSupportSearchExecutionFenceInput, isEndedDemandExecutionSettled } from "./course-support-search-execution-fence";
import { acquireCourseMonitoringWriteLockInTransaction, parkCourseSupportIncidentAfterEndedDemand } from "./course-monitoring";
import { normalizeProviderFamilyKey } from "./provider-capabilities";
import {
  listCourseSupportDispatchCandidates,
  courseSupportAssignedCandidateConflicts,
  MAX_CONCURRENT_COURSE_SUPPORT_BATCHES,
  runWithCourseSupportWriterTransitionLease,
  isRetryableCourseSupportWriteConflict,
  withCourseSupportWriteConflictRetry,
  readCourseSupportRemediationDirective,
  readCourseSupportRemediationClaimAttempt,
  courseSupportBatchReservesCheckout,
  isRuntimeBearingCourseSupportPath,
  courseSupportRecoveryBatchesConflict,
  courseSupportRecoveryPathsConflict,
} from "./course-support-batches";
import { allowsRetainedFullRepairResearch, fullRepairContinuationMode, fullRepairSourceContinuation, hasStoppedFullRepairVerification, interruptedClaimedFullRepairPaths, interruptedRegisteredFullRepairPaths, isPendingOwnedImplementation, retainedContractImplementationPaths } from "./course-support-full-repair";
import { readCourseSupportLineage } from "./course-support-lineage";
import { readOwnedFailedLearningProgress } from "./course-support-learning-followthrough";
import { isCourseSupportVerificationRuntimeHeld, readCourseSupportVerificationRuntimeHold } from "./course-support-runtime-hold";
import { retryCourseSupportWriterAdmission } from "./course-support-writer-admission";
import { COURSE_DISPATCH_INCIDENT_SNAPSHOT_SELECT, isCourseDispatchIncidentSnapshotCurrent } from "./course-support-dispatch-snapshot";
import { buildCourseSupportProviderSnapshotFingerprint } from "./course-support-verification";
import { assertCourseSupportWriterCommitHeadroom, assertCourseSupportWriterTransactionStart, courseSupportWriterTransactionOptions } from "./course-support-writer-budget";
import type { PostgresAdvisoryLeaseContext } from "./lease";
import { readSimulatorFullRepair, type SimulatorFullRepair } from "./simulator-full-repair";

export const COURSE_DISPATCH_PROMPT_VERSION = "course-support-course-dispatch-v1";
const RESERVATION_MS = 10 * 60 * 1000;
const TICK_MS = 10 * 60 * 1000;
const ENDED_DEMAND_ACTIVE_SEARCH_READ_LIMIT = 128;
export const COURSE_SUPPORT_STARTUP_TIMEOUT_MS = 15 * 60 * 1000;

/** Unclaimed launch authority is finite even if the native process disappears. */
export function isCourseSupportLaunchAuthorityCurrent(audit: CourseDispatchAudit, now: Date) {
  const deadline = audit.state === "RESERVED" ? Date.parse(audit.expiresAt) :
    audit.state === "STARTING" ? Date.parse(audit.launchStartedAt ?? audit.reservedAt) + COURSE_SUPPORT_STARTUP_TIMEOUT_MS :
    audit.state === "BOUND" ? Date.parse(audit.boundAt ?? audit.launchStartedAt ?? audit.reservedAt) + COURSE_SUPPORT_STARTUP_TIMEOUT_MS : NaN;
  return Number.isFinite(deadline) && deadline > now.getTime();
}

type DispatchState = "RESERVED" | "STARTING" | "BOUND" | "CONSUMED" | "CANCELLED" | "EXPIRED";
export type CourseDispatchAudit = {
  schemaVersion: 1;
  tickRef: string;
  assignmentRef: string;
  state: DispatchState;
  ownerThreadId: string;
  childThreadId: string | null;
  launcherReceiptPath?: string;
  controlledRetryOf?: string;
  baseSha: string;
  reservedAt: string;
  expiresAt: string;
  launchStartedAt?: string;
  boundAt?: string;
  consumedAt?: string;
  simulatorClaim?: SimulatorSupportClaim;
  simulatorResearch?: SimulatorResearchState;
  simulatorResearchPriorFailures?: SimulatorResearchFailureMemory;
  simulatorContinuation?: CourseSupportContinuationLedger;
  target: {
    mode?: "SIMULATOR";
    offeringId?: string;
    offeringSourceFingerprint?: string;
    incidentId: string;
    courseId: string;
    cycle: number;
    providerFamilyKey: string;
    failureFingerprint: string;
    updatedAt: string;
    incidentFingerprint?: string;
    detachedOutdoor?: true;
    formerDemand?: true;
    searchRefs: CourseDispatchSourceRef[];
    trafficClass: "REAL" | "SYNTHETIC";
    engineeringAuthority?: SimulatorEngineeringAuthority;
    fullRepair?: SimulatorFullRepair;
  };
};

export function parseCourseDispatchAudit(value: unknown): CourseDispatchAudit | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const audit = value as Partial<CourseDispatchAudit>;
  if (
    audit.schemaVersion !== 1 ||
    typeof audit.assignmentRef !== "string" ||
    typeof audit.tickRef !== "string" ||
    typeof audit.ownerThreadId !== "string" ||
    typeof audit.baseSha !== "string" ||
    !["RESERVED", "STARTING", "BOUND", "CONSUMED", "CANCELLED", "EXPIRED"].includes(audit.state ?? "") ||
    !audit.target ||
    typeof audit.target.incidentId !== "string" ||
    typeof audit.target.courseId !== "string" ||
    typeof audit.target.cycle !== "number" ||
    typeof audit.target.providerFamilyKey !== "string" ||
    typeof audit.target.failureFingerprint !== "string" ||
    typeof audit.target.updatedAt !== "string" ||
    !Array.isArray(audit.target.searchRefs)
  ) return null;
  if (!/^[a-f0-9]{40}$/i.test(audit.baseSha) ||
      !Number.isInteger(audit.target.cycle) || audit.target.cycle < 1 ||
      !audit.target.providerFamilyKey || !audit.target.failureFingerprint ||
      !["REAL", "SYNTHETIC"].includes(audit.target.trafficClass) ||
      !audit.ownerThreadId ||
      !Number.isFinite(Date.parse(audit.reservedAt ?? "")) ||
      !Number.isFinite(Date.parse(audit.expiresAt ?? "")) ||
      (audit.launchStartedAt !== undefined && !Number.isFinite(Date.parse(audit.launchStartedAt))) ||
      (audit.boundAt !== undefined && !Number.isFinite(Date.parse(audit.boundAt))) ||
      !Number.isFinite(Date.parse(audit.target.updatedAt)) ||
      (audit.target.incidentFingerprint !== undefined && (typeof audit.target.incidentFingerprint !== "string" || !/^[a-f0-9]{64}$/u.test(audit.target.incidentFingerprint))) ||
      (audit.target.formerDemand !== undefined && (audit.target.formerDemand !== true || !audit.target.detachedOutdoor)) ||
      (audit.target.detachedOutdoor !== undefined
        ? audit.target.detachedOutdoor !== true || audit.target.mode !== undefined ||
          audit.target.trafficClass !== "SYNTHETIC" || !audit.target.incidentFingerprint ||
          audit.target.searchRefs.length !== 0
        : audit.target.searchRefs.length < 1) || audit.target.searchRefs.length > 3 ||
      audit.target.searchRefs.some((ref) => !ref || typeof ref.id !== "string" || !ref.id ||
        !Number.isInteger(ref.scheduleVersion) || ref.scheduleVersion < 0 ||
        !Number.isInteger(ref.alertGeneration) || ref.alertGeneration < 0 ||
        (ref.intentDigest !== undefined &&
          (typeof ref.intentDigest !== "string" || !/^[a-f0-9]{64}$/i.test(ref.intentDigest)))) ||
      new Set(audit.target.searchRefs.map((ref) => ref.id)).size !== audit.target.searchRefs.length ||
      (["BOUND", "CONSUMED"].includes(audit.state ?? "") && (typeof audit.childThreadId !== "string" || !audit.childThreadId)) ||
      (["RESERVED", "STARTING"].includes(audit.state ?? "") && audit.childThreadId !== null)) return null;
  if (audit.target.mode !== undefined && audit.target.mode !== "SIMULATOR") return null;
  // Neon retains the original native host's path; a deployed reader may use another OS.
  // This parses provenance only. Local binding and artifact access retain their own guards.
  if (audit.launcherReceiptPath !== undefined && (typeof audit.launcherReceiptPath !== "string" ||
      !(posix.isAbsolute(audit.launcherReceiptPath) || win32.isAbsolute(audit.launcherReceiptPath)) ||
      !audit.launcherReceiptPath.endsWith("launcher.receipt.private.json"))) return null;
  if (audit.target.mode === "SIMULATOR" &&
      (typeof audit.target.offeringId !== "string" || !audit.target.offeringId || !/^[a-f0-9]{64}$/i.test(audit.target.offeringSourceFingerprint ?? "") ||
       (audit.state === "CONSUMED" && !isValidSimulatorSupportClaim(audit.simulatorClaim)))) return null;
  if (audit.target.engineeringAuthority !== undefined &&
      (audit.target.mode !== "SIMULATOR" || audit.target.trafficClass !== "SYNTHETIC" ||
       !isValidSimulatorEngineeringAuthority(audit.target.engineeringAuthority) ||
       audit.target.engineeringAuthority.sourceFingerprint !== audit.target.offeringSourceFingerprint)) return null;
  if (audit.target.fullRepair !== undefined) {
    const repair = readSimulatorFullRepair(audit.target.fullRepair);
    if (!repair || audit.target.mode !== "SIMULATOR" || audit.controlledRetryOf ||
        repair.incidentId !== audit.target.incidentId || repair.offeringSourceFingerprint !== audit.target.offeringSourceFingerprint) return null;
  }
  if (audit.simulatorContinuation !== undefined) {
    try { readCourseSupportContinuationLedger(audit.simulatorContinuation); } catch { return null; }
    if (audit.target.mode !== "SIMULATOR" || audit.state !== "CONSUMED") return null;
  }
  if (audit.simulatorResearchPriorFailures !== undefined) {
    try { readSimulatorResearchFailureMemory(audit.simulatorResearchPriorFailures); } catch { return null; }
    if (audit.target.mode !== "SIMULATOR" || audit.state !== "CONSUMED") return null;
  }
  return audit as CourseDispatchAudit;
}

function assertIdentity(ownerThreadId: string, baseSha?: string) {
  if (!ownerThreadId.trim()) throw new Error("Course dispatch requires a native parent task id.");
  if (baseSha !== undefined && !/^[a-f0-9]{40}$/i.test(baseSha)) {
    throw new Error("Course dispatch requires the exact base SHA.");
  }
}

function tickRef(now: Date) {
  return `course-${Math.floor(now.getTime() / TICK_MS)}`;
}

type PriorDispatchSource = {
  courseId: string;
  mode?: "SIMULATOR";
  offeringId?: string;
  trafficClass?: "REAL" | "SYNTHETIC";
  ref: CourseDispatchSourceRef;
};

export function collectCurrentCourseDispatchSourceUsage(input: {
  priorSources: readonly PriorDispatchSource[];
  searches: ReadonlyMap<string, SimulatorSupportSource>;
  courseTimeZones: ReadonlyMap<string, string>;
  now: Date;
}) {
  const coursesBySearch = new Map<string, Set<string>>();
  for (const prior of input.priorSources) {
    const search = input.searches.get(prior.ref.id);
    const timeZone = input.courseTimeZones.get(prior.courseId);
    if (!search || !timeZone) continue;
    const trafficClass = prior.trafficClass ??
      (["TEST", "AUTOMATION"].includes(search.trafficClass) ? "SYNTHETIC" : "REAL");
    const current = prior.mode === "SIMULATOR"
      ? Boolean(prior.offeringId && search.preferences.some(preference =>
        preference.courseId === prior.courseId && preference.offeringId === prior.offeringId) && isCurrentSimulatorSupportSource({
        search, ref: prior.ref, offeringId: prior.offeringId, trafficClass, timeZone, now: input.now,
      }))
      : search.preferences.some(preference => preference.courseId === prior.courseId) &&
        isCurrentCourseDispatchSource({
          search, ref: prior.ref, trafficClass, courseTimeZone: timeZone, now: input.now,
        });
    if (!current) continue;
    const courses = coursesBySearch.get(search.id) ?? new Set<string>();
    courses.add(prior.courseId);
    coursesBySearch.set(search.id, courses);
  }
  return {
    priorSearchIds: new Set(coursesBySearch.keys()),
    priorSearchCounts: new Map([...coursesBySearch].map(([id, courses]) => [id, courses.size])),
  };
}

function readBatchDispatchSourceRefs(summary: unknown): CourseDispatchSourceRef[] {
  if (!summary || typeof summary !== "object" || Array.isArray(summary)) return [];
  const refs = (summary as Record<string, unknown>).dispatchSourceSearchRefs;
  if (!Array.isArray(refs)) return [];
  return refs.filter((ref): ref is CourseDispatchSourceRef => Boolean(
    ref && typeof ref === "object" && typeof ref.id === "string" && ref.id &&
    Number.isInteger(ref.scheduleVersion) && ref.scheduleVersion >= 0 &&
    Number.isInteger(ref.alertGeneration) && ref.alertGeneration >= 0 &&
    (ref.intentDigest === undefined || (typeof ref.intentDigest === "string" && /^[a-f0-9]{64}$/i.test(ref.intentDigest))),
  ));
}

function matchesOriginalDispatchSourceRefs(summary: unknown, assignmentRefs: readonly CourseDispatchSourceRef[]) {
  const summaryRefs = readBatchDispatchSourceRefs(summary);
  return summaryRefs.length === assignmentRefs.length && assignmentRefs.every((ref, index) => {
    const saved = summaryRefs[index];
    return saved.id === ref.id && saved.scheduleVersion === ref.scheduleVersion &&
      saved.alertGeneration === ref.alertGeneration && saved.intentDigest === ref.intentDigest;
  });
}

export function selectCourseDispatchTargets<T extends {
  formerDemand?: boolean;
  interrupted?: boolean;
  recentlyAssigned?: boolean;
  lastOutdoorAttemptMs?: number;
  finishOutdoorProof?: boolean;
  seasonReviewPending?: boolean;
  outdoorPriority?: number;
  connecticut?: boolean;
  updatedAt?: string;
  courseId: string;
  activeRealSearchCount: number;
  engineeringOnly?: boolean;
  incidentFingerprint?: string;
  selectionKey?: string;
  engineeringAuthority?: SimulatorEngineeringAuthority;
}>(input: {
  candidates: readonly T[];
  sourceSearchesByCourse: ReadonlyMap<string, readonly (CourseDispatchSourceRef & { trafficClass: string })[]>;
  occupiedCourses: ReadonlySet<string>;
  priorSearchIds: ReadonlySet<string>;
  priorSearchCounts?: ReadonlyMap<string, number>;
  maxStarts: number;
}) {
  const admitted = new Set(input.priorSearchIds);
  const searchCounts = new Map(input.priorSearchCounts ?? []);
  const seen = new Set(input.occupiedCourses);
  const selected: { candidate: T; source?: CourseDispatchSourceRef & { trafficClass: string } }[] = [];
  let eligibleCount = 0;
  const ordered = [...input.candidates].sort((a, b) =>
    Number(b.activeRealSearchCount > 0) - Number(a.activeRealSearchCount > 0) ||
    Number(Boolean(a.engineeringAuthority)) - Number(Boolean(b.engineeringAuthority)) ||
    a.courseId.localeCompare(b.courseId));
  for (const candidate of ordered) {
    if (seen.has(candidate.courseId)) continue;
    if (candidate.engineeringAuthority) {
      seen.add(candidate.courseId);
      eligibleCount += 1;
      if (selected.length < input.maxStarts) selected.push({ candidate });
      continue;
    }
    const sources = input.sourceSearchesByCourse.get(candidate.selectionKey ?? candidate.courseId) ?? [];
    const source = sources.find((ref) => admitted.has(ref.id) && (searchCounts.get(ref.id) ?? 0) < 5) ??
      (admitted.size < 3 ? sources.find((ref) => (searchCounts.get(ref.id) ?? 0) < 5) : undefined);
    if (!source) continue;
    seen.add(candidate.courseId);
    admitted.add(source.id);
    searchCounts.set(source.id, (searchCounts.get(source.id) ?? 0) + 1);
    eligibleCount += 1;
    if (selected.length < input.maxStarts) selected.push({ candidate, source });
  }
  // An interrupted reservation conveys priority only. Always reserve a fresh
  // assignment against the current base, incident and occupancy checks.
  // Each new background worker installs a private dependency tree. Leave
  // capacity for active demand and avoid five competing cold installs.
  let backgroundStarts = 0;
  let continuation: T | undefined;
  const firstBackground = selected.length;
  for (const candidate of ordered.sort((a,b) =>
    (a.lastOutdoorAttemptMs ?? 0) - (b.lastOutdoorAttemptMs ?? 0) ||
    Number(Boolean(a.recentlyAssigned)) - Number(Boolean(b.recentlyAssigned)) ||
    Number(Boolean(b.connecticut)) - Number(Boolean(a.connecticut)) ||
    (b.outdoorPriority ?? 0) - (a.outdoorPriority ?? 0) ||
    Number(Boolean(b.interrupted)) - Number(Boolean(a.interrupted)) ||
    (a.updatedAt ?? "").localeCompare(b.updatedAt ?? ""))) {
    if (seen.has(candidate.courseId) || candidate.selectionKey || candidate.engineeringAuthority || candidate.seasonReviewPending ||
        !(candidate.engineeringOnly || (candidate.engineeringOnly === false && candidate.formerDemand)) ||
        candidate.activeRealSearchCount !== 0 ||
        !/^[a-f0-9]{64}$/u.test(candidate.incidentFingerprint ?? "") ||
        input.sourceSearchesByCourse.get(candidate.courseId)?.length) continue;
    seen.add(candidate.courseId);
    eligibleCount++;
    if (candidate.finishOutdoorProof && (!continuation || (candidate.connecticut && !continuation.connecticut)))
      continuation = candidate;
    if (selected.length < input.maxStarts && backgroundStarts < 2) {
      selected.push({ candidate });
      backgroundStarts++;
    }
  }
  // Keep the oldest eligible course. Only spend the second background
  // slot on finishing evidence that would otherwise age across releases.
  if (backgroundStarts === 2 && continuation &&
      !selected.slice(firstBackground).some(row => row.candidate.finishOutdoorProof))
    selected[firstBackground + 1] = { candidate: continuation };
  return { selected, eligibleCount, admittedSearchCount: admitted.size };
}

async function transaction<T>(operation: (tx: Prisma.TransactionClient) => Promise<T>, writerLease?: PostgresAdvisoryLeaseContext,
  maxAttempts?: number) {
  return withCourseSupportWriteConflictRetry(() =>
    prisma.$transaction(async tx => {
      if (writerLease) assertCourseSupportWriterTransactionStart(writerLease);
      const result = await operation(tx);
      if (writerLease) assertCourseSupportWriterCommitHeadroom(writerLease);
      return result;
    }, {
      isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
      ...(writerLease ? courseSupportWriterTransactionOptions(writerLease) : { timeout: 15_000 }),
    }),
    { maxAttempts },
  );
}

// The router can still authorize the one-shot implementation after a release.
// Bound priority to the first two discovery starts, even across releases.
export function shouldContinueOutdoorWork(
  candidate: { pendingOutdoorImplementation: boolean; pendingOutdoorProof: boolean },
  currentReleaseStarts: number, cycleStarts: number,
) {
  if (candidate.pendingOutdoorImplementation) return cycleStarts === 1 || cycleStarts === 2;
  return candidate.pendingOutdoorProof && currentReleaseStarts === 1;
}

async function getCourseDispatchDatabaseNow(tx: Prisma.TransactionClient) {
  const [row] = await tx.$queryRaw<Array<{ now: Date }>>(
    Prisma.sql`SELECT clock_timestamp() AS "now"`,
  );
  if (!(row?.now instanceof Date) || !Number.isFinite(row.now.getTime())) {
    throw new Error("Course dispatch database time is unavailable.");
  }
  return row.now;
}

async function readRuns(tx: Prisma.TransactionClient, since?: Date) {
  const runs = await tx.automationRun.findMany({
    where: {
      promptVersion: COURSE_DISPATCH_PROMPT_VERSION,
      OR: [{ status: "RUNNING" }, ...(since ? [{ startedAt: { gte: since } }] : [])],
    },
    orderBy: [{ startedAt: "desc" }, { id: "desc" }],
    take: 64,
    select: { id: true, promptVersion: true, audit: true, status: true },
  });
  const dispatchRuns = runs.filter((run) => run.promptVersion === COURSE_DISPATCH_PROMPT_VERSION);
  if (runs.length === 64 || dispatchRuns.some((run) => !parseCourseDispatchAudit(run.audit))) {
    throw new Error("Course dispatch history reached the bounded read limit.");
  }
  return dispatchRuns.map((run) => ({ ...run, parsed: parseCourseDispatchAudit(run.audit) }));
}

async function expireUnlaunched(
  tx: Prisma.TransactionClient,
  now: Date,
  currentBaseSha: string,
  runs: Awaited<ReturnType<typeof readRuns>>,
) {
  for (const run of runs) {
    if (run.status !== "RUNNING" || !run.parsed || !["RESERVED", "STARTING", "BOUND"].includes(run.parsed.state)) continue;
    // Bound outdoor workers check ancestry at claim. Never extend their startup deadline.
    const pinned = run.parsed.state === "BOUND" && run.parsed.target.mode !== "SIMULATOR";
    const baseChanged = !pinned && run.parsed.baseSha !== currentBaseSha;
    if (!baseChanged && isCourseSupportLaunchAuthorityCurrent(run.parsed, now)) continue;
    const previousState = run.parsed.state;
    const {recordDispatchOwnerGap}=await import("./responder-progress-owner-gaps");
    const deadline=previousState==="RESERVED"?new Date(run.parsed.expiresAt):
      new Date(Date.parse(previousState==="BOUND"?run.parsed.boundAt!:run.parsed.launchStartedAt!)+COURSE_SUPPORT_STARTUP_TIMEOUT_MS);
    await recordDispatchOwnerGap(tx,run.id,run.parsed,deadline,now);
    const audit: CourseDispatchAudit = { ...run.parsed, state: "EXPIRED" };
    await tx.automationRun.update({
      where: { id: run.id },
      data: { audit: audit as unknown as Prisma.InputJsonValue, status: "COMPLETED", completedAt: now,
        outcome: baseChanged ? "base_changed_before_claim" : previousState === "RESERVED" ? "reservation_expired" :
          previousState === "STARTING" ? "worker_startup_expired" : "worker_claim_expired" },
    });
    run.status = "COMPLETED";
    run.parsed = audit;
  }
}

async function revokeStaleBound(
  tx: Prisma.TransactionClient,
  now: Date,
  currentBaseSha: string,
  runs: Awaited<ReturnType<typeof readRuns>>,
) {
  for (const run of runs) {
    const audit = run.parsed;
    if (run.status !== "RUNNING" || !audit || audit.state !== "BOUND") continue;
    const baseChanged = audit.baseSha !== currentBaseSha;
    if (audit.target.mode === "SIMULATOR") {
      const incident = baseChanged ? null : await tx.simulatorSupportIncident.findUnique({ where: { id: audit.target.incidentId }, include: { offering: { include: { course: { select: { timeZone: true } } } } } });
      const searches = incident && !audit.target.engineeringAuthority ? await tx.teeSearch.findMany({ where: { id: { in: audit.target.searchRefs.map(ref => ref.id) } }, select: SIMULATOR_SUPPORT_SOURCE_SELECT }) : [];
      let stale = !incident || incident.status !== "AUTO_INVESTIGATING" || incident.offeringId !== audit.target.offeringId ||
        incident.updatedAt.toISOString() !== audit.target.updatedAt ||
        getSimulatorOfferingSourceFingerprint(incident.offering) !== audit.target.offeringSourceFingerprint ||
        (!audit.target.engineeringAuthority && searches.length !== audit.target.searchRefs.length) || searches.some(search => {
          const ref = audit.target.searchRefs.find(candidate => candidate.id === search.id);
          return !ref || !isCurrentSimulatorSupportSource({ search, ref, offeringId: incident.offeringId, trafficClass: audit.target.trafficClass, timeZone: incident.offering.course.timeZone, now });
        });
      if (!stale && incident && audit.target.engineeringAuthority) {
        try { await validateSimulatorEngineeringAuthority(tx, audit.target.engineeringAuthority, audit.target, now); }
        catch (error) {
          if (!(error instanceof Error) || !error.message.startsWith("Simulator engineering authority")) throw error;
          stale = true;
        }
        const real = await tx.teeSearch.findMany({ where: { mode: "SIMULATOR", status: "ACTIVE", trafficClass: { notIn: ["TEST", "AUTOMATION"] },
          preferences: { some: { offeringId: incident.offeringId } } }, select: SIMULATOR_SUPPORT_SOURCE_SELECT, take: 1024 });
        if (real.length === 1024) throw new Error("Simulator engineering priority read reached its bounded limit.");
        stale ||= real.some(search => isCurrentSimulatorSupportSource({ search, ref: { id: search.id, scheduleVersion: search.scheduleVersion,
          alertGeneration: search.alertGeneration, intentDigest: createSimulatorSupportIntentDigest(search) }, offeringId: incident.offeringId,
          trafficClass: "REAL", timeZone: incident.offering.course.timeZone, now }));
      }
      if (stale) {
        const updated: CourseDispatchAudit = { ...audit, state: "CANCELLED" };
        await tx.automationRun.update({ where: { id: run.id }, data: { audit: updated as unknown as Prisma.InputJsonValue, status: "COMPLETED", completedAt: now, outcome: "stale_simulator_assignment" } });
        run.status = "COMPLETED"; run.parsed = updated;
      }
      continue;
    }
    const incident = await tx.courseSupportIncident.findUnique({
      where: { id: audit.target.incidentId },
      select: {
        ...COURSE_DISPATCH_INCIDENT_SNAPSHOT_SELECT, updatedAt: true, course: true,
      },
    });
    let stale = !incident || incident.courseId !== audit.target.courseId ||
      incident.cycle !== audit.target.cycle ||
      incident.providerFamilyKey !== audit.target.providerFamilyKey ||
      incident.failureFingerprint !== audit.target.failureFingerprint ||
      !isCourseDispatchIncidentSnapshotCurrent(audit.target, incident, audit.target.incidentFingerprint
        ? buildCourseSupportProviderSnapshotFingerprint(incident.course) : "") ||
      incident.activeBatchId !== null || (audit.target.detachedOutdoor && incident.engineeringOnly === Boolean(audit.target.formerDemand));
    if (!stale) {
      const searches = await tx.coursePreference.findMany({
        where: { courseId: audit.target.courseId, teeSearchId: { in: audit.target.searchRefs.map((ref) => ref.id) }, teeSearch: { mode: "OUTDOOR" } },
        select: { teeSearch: { select: COURSE_DISPATCH_SOURCE_SELECT } },
      });
      const course = await tx.course.findUnique({ where: { id: audit.target.courseId }, select: { timeZone: true } });
      stale = !course || searches.length !== audit.target.searchRefs.length ||
        searches.some(({ teeSearch }) => {
          const ref = audit.target.searchRefs.find((entry) => entry.id === teeSearch.id);
          return !ref || !isCurrentCourseDispatchSource({
            ref, search: teeSearch, trafficClass: audit.target.trafficClass,
            courseTimeZone: course!.timeZone, now,
          });
        });
    }
    if (!stale) continue;
    const updated: CourseDispatchAudit = { ...audit, state: "CANCELLED" };
    await tx.automationRun.update({
      where: { id: run.id },
      data: { audit: updated as unknown as Prisma.InputJsonValue,
        status: "COMPLETED", completedAt: now,
        outcome: "stale_bound_assignment" },
    });
    run.status = "COMPLETED";
    run.parsed = updated;
  }
}

const SPORTS_HAUS_FAILED_ASSIGNMENT = "course-assignment-e95a61ec-95a8-437f-95c8-8b47cb13ae70";
const SPORTS_HAUS_OFFERING_ID = "cmwedc5w6000508l6ebtykh6y";

async function readSportsHausRetry(tx: Prisma.TransactionClient, assignmentRef: string) {
  if (assignmentRef !== SPORTS_HAUS_FAILED_ASSIGNMENT) throw new Error("Sports Haus retry requires the original database failure assignment.");
  const rows = await tx.automationRun.findMany({
    where: { promptVersion: COURSE_DISPATCH_PROMPT_VERSION, OR: [
      { audit: { path: ["controlledRetryOf"], equals: assignmentRef } },
      { audit: { path: ["assignmentRef"], equals: assignmentRef } },
    ] },
    select: { status: true, outcome: true, audit: true }, take: 2,
  });
  if (rows.length !== 1) return null;
  const row = rows[0];
  const audit = parseCourseDispatchAudit(row.audit);
  const recovery = row.audit as { simulatorFailureRecovery?: { failure?: { code?: string } } };
  if (!audit || audit.controlledRetryOf || audit.assignmentRef !== assignmentRef ||
      row.status !== "COMPLETED" || row.outcome !== "simulator_research_failed" ||
      audit.state !== "CONSUMED" || audit.target.mode !== "SIMULATOR" ||
      audit.target.offeringId !== SPORTS_HAUS_OFFERING_ID ||
      audit.simulatorClaim?.phase !== "CLAIMED" || audit.simulatorClaim.plannedPaths.length ||
      audit.simulatorClaim.releaseSha || !audit.target.offeringSourceFingerprint ||
      recovery.simulatorFailureRecovery?.failure?.code !== "DATABASE_OPERATION_FAILED") return null;
  return { incidentId: audit.target.incidentId, offeringId: SPORTS_HAUS_OFFERING_ID,
    sourceFingerprint: audit.target.offeringSourceFingerprint, searchRefs: audit.target.searchRefs };
}

export async function planCourseSupportCourseDispatch(input: {
  outdoorBackground?: boolean;
  outdoorAlerts?: boolean;
  allCourses?: boolean;
  ownerThreadId: string;
  baseSha: string;
  now?: Date;
  maxStarts?: number;
  controlledRetryOf?: string;
}) {
  assertIdentity(input.ownerThreadId, input.baseSha);
  const maxStarts = input.controlledRetryOf ? 1 : input.maxStarts ?? 5;
  if (!Number.isInteger(maxStarts) || maxStarts < 1 || maxStarts > 15) {
    throw new Error("Course dispatch maxStarts must be from 1 through 15.");
  }
  // Terminal learning failures enter the existing code-capable responder before
  // its ordinary bounded selection. This does not reopen a discovery attempt.
  const { reconcileDiscoveryEngineeringHandoffs } = await import("@/lib/course-discovery/engineering-repair");
  if ([input.outdoorBackground, input.outdoorAlerts, input.allCourses].filter(Boolean).length > 1) throw new Error("Choose one outdoor scope.");
  const outdoorOnly = input.outdoorBackground === true || input.outdoorAlerts === true;
  const scheduledScope = outdoorOnly || input.allCourses === true;
  if (scheduledScope && input.controlledRetryOf) throw new Error("Outdoor dispatch cannot retry simulator work.");
  const handoffs = input.controlledRetryOf || input.outdoorBackground ? undefined :
    await reconcileDiscoveryEngineeringHandoffs(input.now, input.outdoorAlerts ? "OUTDOOR" : "ALL");
  const buildPlan = async (tx: Prisma.TransactionClient) => {
    const now = input.now ?? await getCourseDispatchDatabaseNow(tx);
    const runs = await readRuns(tx, new Date(Math.floor(now.getTime() / TICK_MS) * TICK_MS));
    // Count every occupied slot, but only maintain assignments within this schedule's scope.
    const managed = outdoorOnly ? runs.filter(r => r.parsed?.target.mode !== "SIMULATOR") : runs;
    await expireUnlaunched(tx, now, input.baseSha, managed);
    await revokeStaleBound(tx, now, input.baseSha, managed);
    const { reconcileExpiredSimulatorMetadataVerification, reconcileExpiredSimulatorResearchExecutions } = await import("./simulator-support-ownership");
    if (!outdoorOnly) await reconcileExpiredSimulatorResearchExecutions(tx, now, runs);
    const expiredSimulatorVerifications = outdoorOnly ? 0 : await reconcileExpiredSimulatorMetadataVerification(tx, now, runs);
    const tick = tickRef(now);
    const retryOf = input.controlledRetryOf;
    const retryTarget = retryOf ? await readSportsHausRetry(tx, retryOf) : null;
    const sameTick = runs.filter((run) => run.parsed?.tickRef === tick);
    const activeBatches = await tx.courseSupportBatch.findMany({
      where: { status: { in: ["CLAIMED", "IMPLEMENTING", "VERIFYING"] } },
      select: { id: true, status: true, ownerThreadId: true, releaseSha: true, leaseExpiresAt: true, providerFamilyKey: true, failureFingerprint: true,
        summary: true, verificationRuntimeHold: true, incidents: { select: { courseId: true } } },
    });
    const live = runs.filter((run) => run.status === "RUNNING" &&
      (["RESERVED", "STARTING", "BOUND"].includes(run.parsed?.state ?? "") ||
       (run.parsed?.target.mode === "SIMULATOR" && run.parsed.state === "CONSUMED")));
    const capacityBatches = activeBatches.filter(batch => !isCourseSupportVerificationRuntimeHeld(batch.verificationRuntimeHold));
    const batchCourseIds = (batch: (typeof activeBatches)[number]) => batch.incidents.length > 0
      ? batch.incidents.map((entry) => entry.courseId) : [batch.id];
    const capacityCourses = new Set(capacityBatches.flatMap(batchCourseIds));
    const occupiedCourses = new Set([
      ...capacityCourses,
      ...live.map((run) => run.parsed!.target.courseId),
    ]);
    // A runtime hold frees a worker slot. It keeps the original course and
    // source cohort under the original owner's protection.
    const ownedCourses = new Set([...occupiedCourses, ...activeBatches.flatMap(batchCourseIds)]);
    const availableCapacity = Math.max(0, Math.min(
      MAX_CONCURRENT_COURSE_SUPPORT_BATCHES - occupiedCourses.size,
      MAX_CONCURRENT_COURSE_SUPPORT_BATCHES - capacityBatches.length - live.length,
    ));
    const availableStarts = Math.max(0, Math.min(maxStarts - sameTick.length, availableCapacity));
    let eligibleCount = 0;
    // Count admissible active-future work even when this tick has exhausted its
    // launch budget. The legacy background fallback must not interpret a zero
    // launch list as evidence that no active-alert course is waiting.
    if (availableStarts > 0 || live.length === 0) {
      const outdoorCandidates = retryOf ? [] : (await listCourseSupportDispatchCandidates(now, tx, {
        parkExhaustedOrchestration: true,
        occupiedCourseIds: ownedCourses,
      }))
        .filter(candidate => !activeBatches.some(batch => courseSupportAssignedCandidateConflicts(candidate, batch)));
      const dueSimulatorCandidates = outdoorOnly || (retryOf && !retryTarget) ? [] : await listSimulatorSupportDispatchCandidates(now, tx, retryTarget ?? undefined);
      const awakened = !outdoorOnly && !retryOf && await reconcileSimulatorCapabilityWakeups(now, tx);
      const simulatorCandidates = (awakened ? await listSimulatorSupportDispatchCandidates(now, tx) : dueSimulatorCandidates)
        .map(candidate => ({ ...candidate, selectionKey: `simulator:${candidate.offeringId}` }));
      const outdoorIds = outdoorCandidates.filter(c => c.activeRealSearchCount === 0).map(c => c.courseId);
      const [recent, pending, priority] = outdoorIds.length ? await Promise.all([
        tx.automationRun.findMany({
          // At two starts per ten minutes, twelve hours covers 144 courses.
          // Keep CT first among fresh courses, then rotate oldest attempts first.
          where: { promptVersion: COURSE_DISPATCH_PROMPT_VERSION,
            startedAt: { gte: new Date(now.getTime() - (scheduledScope ? 12 : 2) * 3600000) } },
          orderBy: [{ startedAt: "desc" }, { id: "desc" }], take: scheduledScope ? 360 : 64,
          select: { audit: true, outcome: true, startedAt: true },
        }),
        tx.coursePreference.findMany({ where: { courseId: { in: outdoorIds },
          teeSearch: { mode: "OUTDOOR", status: { in: ["ACTIVE", "PAUSED"] },
            NOT: {status:"PAUSED", trafficClass:"TEST", date:{lt:new Date(now.getTime()-172800000)}} } }, select: { courseId: true } }),
        tx.course.findMany({where:{id:{in:outdoorIds},stateCode:"CT"},select:{id:true,stateCode:true}}),
      ]) : [[], [], []];
      const ct = new Set(priority.filter(row=>row.stateCode==="CT").map(row=>row.id));
      const busy = new Set(pending.map(p => p.courseId));
      const deferred = await deferredOutdoorImplementations(tx,
        input.allCourses || input.outdoorBackground
          ? outdoorCandidates.filter(c => c.checkOutdoorSeason && c.activeRealSearchCount === 0 &&
              !busy.has(c.courseId)).map(c => c.courseId) : [], now);
      const latest = new Map<string, string | undefined>();
      const recentAttempts = new Set<string>();
      const lastOutdoorAttempts = new Map<string, number>();
      const proofStarts = new Map<string, number>();
      const cycleStarts = new Map<string, number>();
      for (const run of recent) {
        const prior = parseCourseDispatchAudit(run.audit);
        const target = prior?.target;
        if (scheduledScope && target?.detachedOutdoor && prior?.state === "CONSUMED" &&
            run.outcome === "claimed") {
          const key = target.incidentId + ":" + target.cycle;
          cycleStarts.set(key, (cycleStarts.get(key) ?? 0) + 1);
          if (prior.baseSha === input.baseSha)
            proofStarts.set(key, (proofStarts.get(key) ?? 0) + 1);
        }
        if (scheduledScope && target?.detachedOutdoor && run.outcome !== "base_changed_before_claim" &&
            !lastOutdoorAttempts.has(target.courseId)) {
          lastOutdoorAttempts.set(target.courseId, run.startedAt.getTime());
        }
        if (target && !target.mode && !latest.has(target.incidentId)) {
          if (target.detachedOutdoor && run.outcome !== "base_changed_before_claim" &&
              run.startedAt > new Date(now.getTime() - 30 * 60000)) recentAttempts.add(target.incidentId);
          latest.set(target.incidentId, target.detachedOutdoor && run.outcome === "base_changed_before_claim"
            ? target.incidentFingerprint : undefined);
        }
      }
      // A local worklist only breaks ties between eligible, unclaimed
      // background courses. It never authorizes claims or provider writes.
      const worklist = new Set(scheduledScope ? (process.env.TEE_TIME_OUTDOOR_WORKLIST ?? "")
        .split(",").slice(0,100).filter(id=>/^c[a-z0-9]{20,32}$/.test(id)) : []);
      const candidates = [...outdoorCandidates.map(c => ({ ...c,
        outdoorPriority: worklist.has(c.courseId) ? 1 : 0,
        seasonReviewPending: c.checkOutdoorSeason && deferred.has(c.courseId),
        connecticut: ct.has(c.courseId),
        lastOutdoorAttemptMs: lastOutdoorAttempts.get(c.courseId),
        finishOutdoorProof: shouldContinueOutdoorWork(c,
          proofStarts.get(c.incidentId + ":" + c.cycle) ?? 0,
          cycleStarts.get(c.incidentId + ":" + c.cycle) ?? 0),
        recentlyAssigned: recentAttempts.has(c.incidentId),
        formerDemand: !c.engineeringOnly && !busy.has(c.courseId),
        interrupted: Boolean(c.incidentFingerprint && latest.get(c.incidentId) === c.incidentFingerprint),
      })), ...simulatorCandidates];
      const candidateCourses = [...new Set(candidates.map((candidate) => candidate.courseId))];
      const [courses, preferences] = await Promise.all([
        tx.course.findMany({ where: { id: { in: candidateCourses } }, select: { id: true, timeZone: true } }),
        tx.coursePreference.findMany({
          where: {
            courseId: { in: candidateCourses },
            teeSearch: {
              status: "ACTIVE",
              mode: "OUTDOOR",
              OR: [
                { trafficClass: { notIn: ["TEST", "AUTOMATION"] } },
                { trafficClass: "TEST", syntheticMultiCycle: true },
              ],
            },
          },
          select: {
            courseId: true,
            teeSearch: { select: COURSE_DISPATCH_SOURCE_SELECT },
          },
        }),
      ]);
      const timezoneByCourse = new Map(courses.map((course) => [course.id, course.timeZone]));
      const refsByCourse = new Map<string, typeof preferences>();
      for (const preference of preferences) {
        const timeZone = timezoneByCourse.get(preference.courseId);
        const syntheticExpiry = getSyntheticMultiCycleExpiresAt(preference.teeSearch, now);
        if ((syntheticExpiry && syntheticExpiry <= now) ||
          (preference.teeSearch.trafficClass === "TEST" && !syntheticExpiry) ||
          !timeZone || !isSearchWindowActive({
          date: preference.teeSearch.date,
          endTime: preference.teeSearch.endTime,
          courseTimeZones: [timeZone],
          fallbackTimeZone: preference.teeSearch.userTimeZone,
          now,
        })) continue;
        refsByCourse.set(preference.courseId, [...(refsByCourse.get(preference.courseId) ?? []), preference]);
      }
      // Only live customer demand can use the new alert lane. Retain the
      // complete reference list below to keep active test courses out of
      // detached background work as well.
      const sourceSearchesByCourse = new Map([...refsByCourse].map(([courseId, refs]) =>
        [courseId, refs.filter(ref => !(input.outdoorAlerts || input.allCourses) || ref.teeSearch.trafficClass !== "TEST").map((ref) => ({
          id: ref.teeSearch.id,
          scheduleVersion: ref.teeSearch.scheduleVersion,
          alertGeneration: ref.teeSearch.alertGeneration,
          intentDigest: createCourseDispatchIntentDigest(ref.teeSearch),
          trafficClass: ref.teeSearch.trafficClass,
        }))] as const));
      for (const candidate of simulatorCandidates) sourceSearchesByCourse.set(candidate.selectionKey, candidate.sources);
      const priorSources: PriorDispatchSource[] = [
        ...[...live, ...sameTick].filter(run => !run.parsed!.target.engineeringAuthority).flatMap(run => run.parsed!.target.searchRefs.map(ref => ({
          courseId: run.parsed!.target.courseId,
          mode: run.parsed!.target.mode,
          offeringId: run.parsed!.target.offeringId,
          trafficClass: run.parsed!.target.trafficClass,
          ref,
        }))),
        ...activeBatches.flatMap(batch => batch.incidents.flatMap(incident =>
          readBatchDispatchSourceRefs(batch.summary).map(ref => ({ courseId: incident.courseId, ref })))),
      ];
      const [priorSearches, priorCourses] = await Promise.all([
        tx.teeSearch.findMany({
          where: { id: { in: [...new Set(priorSources.map(source => source.ref.id))] } },
          select: SIMULATOR_SUPPORT_SOURCE_SELECT,
        }),
        tx.course.findMany({
          where: { id: { in: [...new Set(priorSources.map(source => source.courseId))] } },
          select: { id: true, timeZone: true },
        }),
      ]);
      // An uncertain native launch still owns its physical slot. Only current,
      // active-future demand consumes the separate three-alert cohort budget.
      const priorUsage = collectCurrentCourseDispatchSourceUsage({
        priorSources,
        searches: new Map(priorSearches.map(search => [search.id, search])),
        courseTimeZones: new Map(priorCourses.map(course => [course.id, course.timeZone])),
        now,
      });
      const selection = selectCourseDispatchTargets({
        candidates: candidates.filter(c => {
          if (input.outdoorBackground) return c.activeRealSearchCount === 0 && !refsByCourse.has(c.courseId);
          if ((input.outdoorAlerts || input.allCourses) && refsByCourse.has(c.courseId)) return Boolean(sourceSearchesByCourse.get(c.courseId)?.length);
          return true;
        }),
        sourceSearchesByCourse,
        occupiedCourses: ownedCourses,
        ...priorUsage,
        maxStarts: availableStarts,
      });
      eligibleCount = selection.eligibleCount;
      for (const { candidate, source } of selection.selected) {
        const audit: CourseDispatchAudit = {
          schemaVersion: 1,
          ...(retryOf ? { controlledRetryOf: retryOf } : {}),
          tickRef: tick,
          assignmentRef: `course-assignment-${randomUUID()}`,
          state: "RESERVED",
          ownerThreadId: input.ownerThreadId,
          childThreadId: null,
          baseSha: input.baseSha,
          reservedAt: now.toISOString(),
          expiresAt: new Date(now.getTime() + RESERVATION_MS).toISOString(),
          target: {
            ...("mode" in candidate && candidate.mode === "SIMULATOR" ? {
              mode: "SIMULATOR" as const, offeringId: candidate.offeringId,
              offeringSourceFingerprint: candidate.offeringSourceFingerprint,
              ...(candidate.engineeringAuthority ? { engineeringAuthority: candidate.engineeringAuthority } : {}),
              ...(candidate.fullRepair ? { fullRepair: candidate.fullRepair } : {}),
            } : {}),
            incidentId: candidate.incidentId,
            courseId: candidate.courseId,
            cycle: candidate.cycle,
            providerFamilyKey: candidate.providerFamilyKey,
            failureFingerprint: candidate.failureFingerprint,
            updatedAt: candidate.updatedAt,
            ...("incidentFingerprint" in candidate && candidate.incidentFingerprint ? { incidentFingerprint: candidate.incidentFingerprint } : {}),
            ...(!source && !("mode" in candidate) ? { detachedOutdoor: true as const,
              ...(candidate.formerDemand ? { formerDemand: true as const } : {}) } : {}),
            searchRefs: "engineeringSearchRefs" in candidate && candidate.engineeringAuthority ? candidate.engineeringSearchRefs! : !source ? [] : [{
              id: source!.id,
              scheduleVersion: source!.scheduleVersion,
              alertGeneration: source!.alertGeneration,
              intentDigest: source!.intentDigest,
            }],
            trafficClass: !source || ["TEST", "AUTOMATION"].includes(source.trafficClass) ? "SYNTHETIC" : "REAL",
          },
        };
        const run = await tx.automationRun.create({
          data: {
            promptVersion: COURSE_DISPATCH_PROMPT_VERSION,
            kind: "OTHER",
            status: "RUNNING",
            ownerThreadId: input.ownerThreadId,
            runtimeVersion: input.baseSha,
            auditSchemaVersion: 1,
            audit: audit as unknown as Prisma.InputJsonValue,
            startedAt: now,
          },
          select: { id: true },
        });
        runs.unshift({
          id: run.id,
          promptVersion: COURSE_DISPATCH_PROMPT_VERSION,
          audit: audit as unknown as Prisma.JsonValue,
          status: "RUNNING",
          parsed: audit,
        });
        occupiedCourses.add(candidate.courseId);
      }
    }
    const continuation = outdoorOnly || retryOf ? { continuationItems: [], attentionCount: 0 } : await collectCourseSupportContinuationCandidates({ ownerThreadId: input.ownerThreadId, now, runs, tx });
    const repairAttention = { contractMissingRuntimePathCount: 0, unconfirmedLaunchCount: 0 };
    const fullRepairContinuationItems = input.outdoorBackground || retryOf ? [] :
      await collectOwnedFullRepairContinuations(tx, activeBatches, now, repairAttention);
    // activeCount measures occupied capacity. It includes overdue owners
    // whose paths remain protected even though their lease has ended.
    // Report the lease evidence independently, without changing admission.
    const repairExpiries = [
      ...activeBatches.map(batch => batch.leaseExpiresAt?.getTime() ?? NaN),
      ...live.flatMap(run => run.parsed?.state === "CONSUMED"
        ? [Date.parse(run.parsed.simulatorClaim?.leaseExpiresAt ?? "")] : []),
    ];
    return {
      tickRef: tick,
      repairActivity: {
        activeRepairLeases: repairExpiries.filter(expiry => expiry > +now).length,
        expiredProtectedOwners: repairExpiries.filter(expiry => expiry <= +now).length,
        unknownLeaseCount: repairExpiries.filter(expiry => !Number.isFinite(expiry)).length,
        activeCountIncludesExpiredOwners: true,
      },
      activeCount: capacityBatches.length,
      activeCourseCount: capacityCourses.size,
      occupiedCourseCount: occupiedCourses.size,
      reservedCount: runs.filter(run => run.status === "RUNNING" &&
        (["RESERVED", "STARTING", "BOUND"].includes(run.parsed?.state ?? "") ||
         (run.parsed?.target.mode === "SIMULATOR" && run.parsed.state === "CONSUMED"))).length,
      attention: {
        startingCount: runs.filter((run) => run.status === "RUNNING" && run.parsed?.state === "STARTING").length,
        boundCount: runs.filter((run) => run.status === "RUNNING" && run.parsed?.state === "BOUND").length,
        runtimeHoldCount: activeBatches.length - capacityBatches.length,
        expiredRecoveredImplementationCount: countExpiredRecoveredImplementations(capacityBatches, now),
        ...(repairAttention.contractMissingRuntimePathCount ? { contractMissingRuntimePathCount: repairAttention.contractMissingRuntimePathCount } : {}),
        ...(repairAttention.unconfirmedLaunchCount ? { unconfirmedLaunchCount: repairAttention.unconfirmedLaunchCount } : {}),
        expiredBatchCount: capacityBatches.filter((batch) => batch.leaseExpiresAt <= now).length +
          live.filter(run => run.parsed?.simulatorClaim && new Date(run.parsed.simulatorClaim.leaseExpiresAt) <= now).length,
      },
      eligibleCount,
      ...(input.allCourses ? { scope: "ALL_COURSES", courseAlertHandoffs: handoffs } : {}),
      ...(input.outdoorAlerts ? { outdoorAlertHandoffs: handoffs } : {}),
      continuationItems: continuation.continuationItems,
      continuationAttentionCount: continuation.attentionCount,
      continuationEligibleCount: continuation.continuationItems.length,
      expiredSimulatorVerifications,
      fullRepairContinuationItems,
      // Count all owners against the tick budget and keep in-progress work
      // visible. Only the reserving parent can receive a new launch.
      launchItems: runs.filter((run) => run.parsed?.tickRef === tick &&
        (!outdoorOnly || (run.parsed.target.mode !== "SIMULATOR" && (!input.outdoorBackground || !run.parsed.target.searchRefs.length) &&
          run.parsed.ownerThreadId === input.ownerThreadId)) &&
        (run.parsed.state !== "RESERVED" || run.parsed.ownerThreadId === input.ownerThreadId) &&
        (retryOf ? run.parsed.controlledRetryOf === retryOf && run.parsed.ownerThreadId === input.ownerThreadId &&
          Boolean(retryTarget) : !run.parsed.controlledRetryOf) &&
        run.status === "RUNNING" && ["RESERVED", "STARTING", "BOUND"].includes(run.parsed.state))
        .map((run) => ({ assignmentRef: run.parsed!.assignmentRef, state: run.parsed!.state,
          ...(run.parsed!.state === "RESERVED" ? { baseSha: run.parsed!.baseSha } : {}),
          ...(run.parsed!.target.mode === "SIMULATOR" ? { mode: "SIMULATOR" as const } : {}) })),
    };
  };
  if (!input.allCourses) return runWithCourseSupportWriterTransitionLease(() => transaction(buildPlan));

  // Reconcile handoffs once. Only a definite refusal before entering the
  // protected plan can be retried. Never replay a possible reservation.
  let entered = false;
  return retryCourseSupportWriterAdmission(async timeout => {
    const result = await runWithCourseSupportWriterTransitionLease(async writerLease => {
      if (entered) throw new Error("Course dispatch already entered the writer.");
      entered = true;
      return transaction(buildPlan, writerLease, 1);
    }, { timeout });
    if (entered !== result?.acquired) throw new Error("Course dispatch writer admission was ambiguous.");
    return result;
  });
}

/** Read-only control projection. It never claims, extends or transfers a lease.
 * Only the original Desktop owner may recover or continue its own packet. */
type RecoveryContinuationBatch = {
  id: string; status: CourseSupportBatchStatus; leaseExpiresAt: Date;
  providerFamilyKey: string; failureFingerprint: string; summary: Prisma.JsonValue | null;
  verificationRuntimeHold?: Prisma.JsonValue | null;
};

// A recovered owner may have imported main or left work on their claimed
// paths. Its next expiry is not another first wake, even on a machine that
// lacks the local send receipt. This is a veto only, never a closeout.
function contractOwnerHistory(batch: { summary: unknown; ownerThreadId: string | null }, now: Date) {
  const lineage = readCourseSupportLineage(batch.summary);
  if (lineage?.completeness !== "COMPLETE_FROM_CLAIM" || !batch.ownerThreadId ||
      lineage.events.some(event => event.ownerThreadId !== batch.ownerThreadId || Date.parse(event.observedAt) > now.getTime())) {
    return "unconfirmed";
  }
  if (lineage.events.length === 1 && !(batch.summary as Prisma.JsonObject).backgroundRecoveryRunV1) return "original";
  return lineage.events.some(event => event.kind === "RECOVERY_TRANSFER" && event.previousOwnerThreadId === batch.ownerThreadId)
    ? "recovered" : "unconfirmed";
}

/** A subset of expiredBatchCount. Never subtract these owners from capacity. */
export function countExpiredRecoveredImplementations(batches: readonly {
  status: CourseSupportBatchStatus; ownerThreadId: string | null; summary: Prisma.JsonValue | null;
  releaseSha: string | null; leaseExpiresAt: Date;
}[], now: Date) {
  return batches.filter(batch => batch.status === "IMPLEMENTING" && batch.releaseSha === null &&
    batch.leaseExpiresAt <= now && readCourseSupportRemediationDirective(batch.summary)?.reason === "IMPLEMENTATION_REQUIRED" &&
    contractOwnerHistory(batch, now) === "recovered").length;
}

/** Admission readiness only, never recovery authority. Do not consume a native
 * continuation's one-use marker just to discover an already known writer
 * conflict. Reconsider on the next normal tick after that owner releases it. */
export function isOwnedFullRepairContinuationReady(batch: RecoveryContinuationBatch,
  activeBatches: readonly RecoveryContinuationBatch[], now: Date) {
  if (batch.verificationRuntimeHold != null || !Number.isFinite(now.getTime())) return false;
  return !activeBatches.some(other => {
    if (other.id === batch.id || !["CLAIMED", "IMPLEMENTING", "VERIFYING"].includes(other.status)) return false;
    const expiresAt = other.leaseExpiresAt.getTime();
    if (Number.isFinite(expiresAt) && expiresAt <= now.getTime()) return courseSupportRecoveryPathsConflict(batch, other);
    return courseSupportBatchReservesCheckout(batch) && courseSupportBatchReservesCheckout(other) ||
      courseSupportRecoveryBatchesConflict(batch, other);
  });
}

async function hasUnsettledEndedDemandExecution(tx: Prisma.TransactionClient, input: {
  batchId: string; courseId: string; courseTimeZone: string; providerFamilyKey: string; summary: unknown;
  originalFamily: string; archived: ReturnType<typeof archivedEndedDemandDispatch>;
  recheckDispatchKey: string | null; recheckDispatchStartedAt: Date | null; recheckDispatchedAt: Date | null; now: Date;
}) {
  const { courseId, courseTimeZone, now } = input;
  const { recheckDispatchKey, recheckDispatchStartedAt, recheckDispatchedAt } = input;
  if ((recheckDispatchKey || recheckDispatchStartedAt || recheckDispatchedAt) &&
      (!recheckDispatchKey || !recheckDispatchStartedAt || !recheckDispatchedAt ||
        recheckDispatchStartedAt > recheckDispatchedAt || recheckDispatchedAt > now)) return true;
  const [activeSearches, activeCheck, activeLearner, activeVerification, activeReader, activeProvider, settled, monitoring] = await Promise.all([
    tx.coursePreference.findMany({ where: { courseId, teeSearch: { status: "ACTIVE", date: { gte: earliestPotentiallyActiveSearchDate(now) } } },
      select: { teeSearch: { select: { date: true, endTime: true, userTimeZone: true } } }, take: ENDED_DEMAND_ACTIVE_SEARCH_READ_LIMIT + 1 }),
    tx.teeSearch.findFirst({ where: { preferences: { some: { courseId } }, OR: [
      { checkLeaseExpiresAt: { gt: now } }, { checkLeaseToken: { not: null }, checkLeaseExpiresAt: null },
      { status: "ACTIVE", checkStatus: { in: ["QUEUED", "CHECKING"] } }, { status: "ACTIVE", recheckRequestedAt: { not: null } },
    ] }, select: { id: true } }),
    tx.courseDiscoveryJob.findFirst({ where: { courseId, status: { in: ["QUEUED", "RUNNING"] } }, select: { id: true } }),
    tx.courseSupportVerificationRequest.findFirst({ where: { courseId, status: { in: ["QUEUED", "CHECKING", "RETRYABLE_FAILED"] } }, select: { id: true } }),
    tx.localReaderJob.findFirst({ where: { courseId, OR: [
      { status: "PENDING", jobExpiresAt: { gt: now } }, { status: "LEASED", leaseExpiresAt: { gt: now } },
    ] }, select: { id: true } }),
    tx.providerRequestLease.findFirst({ where: { providerFamilyKey: { in: [input.originalFamily, input.providerFamilyKey].map(normalizeProviderFamilyKey) },
      leaseExpiresAt: { gt: now } }, select: { slot: true } }),
    isEndedDemandExecutionSettled(tx, input.archived ?? createCourseSupportSearchExecutionFenceInput({ ...input, courseIds: [courseId] })),
    tx.courseMonitoringStatus.findUnique({ where: { courseId }, select: { state: true } }),
  ]);
  return Boolean(activeCheck || activeLearner || activeVerification || activeReader || activeProvider || !settled ||
    !monitoring || !["UNKNOWN", "DEGRADED_RETRYING", "AUTO_INVESTIGATING", "ENGINEERING_VERIFICATION_NEEDED"].includes(monitoring.state) ||
    activeSearches.length > ENDED_DEMAND_ACTIVE_SEARCH_READ_LIMIT || activeSearches.some(({ teeSearch }) => isSearchWindowActive({
      date: teeSearch.date, endTime: teeSearch.endTime, fallbackTimeZone: teeSearch.userTimeZone, courseTimeZones: [courseTimeZone], now,
    })));
}

export async function collectOwnedFullRepairContinuations(tx: Prisma.TransactionClient,
  activeBatches: readonly RecoveryContinuationBatch[], now: Date,
  attention?: { contractMissingRuntimePathCount: number; unconfirmedLaunchCount?: number }, onlyBatchId?: string) {
  const ids = activeBatches.filter(batch => (onlyBatchId === undefined || batch.id === onlyBatchId) &&
    ["CLAIMED", "VERIFYING", "IMPLEMENTING"].includes(batch.status) &&
    (batch.status === "CLAIMED" ? batch.leaseExpiresAt <= now &&
      readCourseSupportRemediationDirective(batch.summary)?.workMode === "IMPLEMENT_REUSABLE_SUPPORT"
      : readCourseSupportRemediationDirective(batch.summary)?.reason === "FAILED_LEARNER_IMPLEMENTATION_HANDOFF" ||
        batch.status === "IMPLEMENTING" && batch.leaseExpiresAt <= now &&
        readCourseSupportRemediationDirective(batch.summary)?.reason === "IMPLEMENTATION_REQUIRED") &&
    (batch.verificationRuntimeHold == null ? isOwnedFullRepairContinuationReady(batch, activeBatches, now) :
      batch.status === "VERIFYING" && batch.leaseExpiresAt <= now && isCourseSupportVerificationRuntimeHeld(batch.verificationRuntimeHold))).map(batch => batch.id);
  if (!ids.length) return [];
  const batches = await tx.courseSupportBatch.findMany({
    where: { id: { in: ids }, status: { in: ["CLAIMED", "VERIFYING", "IMPLEMENTING"] }, completedAt: null },
    select: { id: true, status: true, reference: true, ownerThreadId: true, revision: true, baseSha: true, releaseSha: true, deployedAt: true, createdAt: true, summary: true,
      providerFamilyKey: true, failureFingerprint: true,
      leaseExpiresAt: true, verificationRuntimeHold: true, recheckDispatchKey: true, recheckDispatchStartedAt: true, recheckDispatchedAt: true,
      incidents: { select: { courseId: true, incidentId: true, cycle: true, result: true, course: true, postProbeId: true, verifiedAt: true,
        verificationRequests: { select: { id: true } },
        incident: { select: { cycle: true, status: true, engineeringOnly: true, activeRealSearchCount: true, activeBatchId: true, providerFamilyKey: true, failureFingerprint: true,
          resolution: true, resolvedAt: true, decisionAt: true, lastSeenAt: true, updatedAt: true } } } } },
  });
  const refs = batches.flatMap(batch => {
    const summary = batch.summary && typeof batch.summary === "object" && !Array.isArray(batch.summary) ? batch.summary : {};
    return typeof summary.dispatchAssignmentRef === "string" && /^course-assignment-[a-f0-9-]{36}$/u.test(summary.dispatchAssignmentRef)
      ? [summary.dispatchAssignmentRef] : [];
  });
  if (!refs.length) return [];
  // Consumed outdoor launch runs are complete; they intentionally are not in
  // the running-reservation inventory. Read only these original audit refs.
  const uniqueRefs = [...new Set(refs)];
  const byRef = (ref: string) => ({ audit: { path: ["assignmentRef"], equals: ref } });
  const originalRuns = await tx.automationRun.findMany({ where: { promptVersion: COURSE_DISPATCH_PROMPT_VERSION,
    OR: uniqueRefs.map(byRef) }, select: { audit: true }, take: uniqueRefs.length + 1 });
  // Count raw receipts first. A malformed duplicate or a missing neighbour
  // cannot make an ambiguous launch unique. Only overflow needs extra reads.
  const audits = new Map<string, CourseDispatchAudit>();
  for (const ref of uniqueRefs) {
    let matches = originalRuns.filter(({ audit }) => audit && typeof audit === "object" &&
      !Array.isArray(audit) && audit.assignmentRef === ref);
    if (originalRuns.length > uniqueRefs.length && matches.length < 2) {
      matches = await tx.automationRun.findMany({ where: { promptVersion: COURSE_DISPATCH_PROMPT_VERSION,
        ...byRef(ref) }, select: { audit: true }, take: 2 });
    }
    const audit = matches.length === 1 && refs.indexOf(ref) === refs.lastIndexOf(ref)
      ? parseCourseDispatchAudit(matches[0].audit) : null;
    if (audit && audit.assignmentRef === ref && audit.state === "CONSUMED" && audit.target.mode === undefined &&
        audit.childThreadId && audit.launcherReceiptPath) audits.set(ref, audit);
    else if (attention) attention.unconfirmedLaunchCount = (attention.unconfirmedLaunchCount ?? 0) + 1;
  }
  const items = [];
  const writerPriority = new Map<string, number>();
  let simulatorImplementationBusy: boolean | undefined;
  for (const batch of batches) {
    const summary = batch.summary && typeof batch.summary === "object" && !Array.isArray(batch.summary) ? batch.summary : {};
    const audit = typeof summary.dispatchAssignmentRef === "string" ? audits.get(summary.dispatchAssignmentRef) : undefined;
    if (!audit) continue;
    if (audit.childThreadId !== batch.ownerThreadId || audit.baseSha !== batch.baseSha) {
      if (attention) attention.unconfirmedLaunchCount = (attention.unconfirmedLaunchCount ?? 0) + 1;
      continue;
    }
    const entry = batch.incidents[0];
    const paths = Array.isArray(summary.plannedPaths) ? summary.plannedPaths : null;
    const directive = readCourseSupportRemediationDirective(batch.summary);
    const claim = entry && readCourseSupportRemediationClaimAttempt({ summary: batch.summary, courseId: entry.courseId, expectedAttemptCount: 1 });
    const pendingImplementation = entry && isPendingOwnedImplementation({ ...batch, result: entry.result, summary, now,
      workMode: directive?.workMode, primaryAction: claim?.actionPlan?.primaryAction }) && !entry.verificationRequests.length;
    const registeredPaths = entry && interruptedRegisteredFullRepairPaths({ ...batch, result: entry.result, summary, now });
    const firstClaimedPaths = entry && interruptedClaimedFullRepairPaths({ ...batch, result: entry.result, summary, now });
    // Ordinary implementation owners may have stopped after claiming a file
    // but before writing code. Never route them into a learner investigation.
    const contract = batch.status === "IMPLEMENTING" && directive?.reason === "IMPLEMENTATION_REQUIRED";
    if (contract && (contractOwnerHistory(batch, now) !== "original" ||
        !audit || !entry || !claim || !firstClaimedPaths || entry.verificationRequests.length ||
        entry.postProbeId !== null || entry.verifiedAt !== null || batch.verificationRuntimeHold !== null ||
        entry.incident.resolvedAt !== null || entry.incident.decisionAt !== null ||
        batch.providerFamilyKey !== audit.target.providerFamilyKey || batch.failureFingerprint !== audit.target.failureFingerprint ||
        entry.course.providerFamilyKey !== batch.providerFamilyKey || claim.failureFingerprint !== batch.failureFingerprint ||
        audit.target.detachedOutdoor && entry.incident.activeRealSearchCount !== 0 ||
        !retainedContractImplementationPaths({ directive, actionPlan: claim.actionPlan, paths: firstClaimedPaths }))) continue;
    // This one-use continuation cannot add a path. Registration requires a
    // runtime change, so a test-only owner needs review, not a spent wake.
    if (contract && !firstClaimedPaths?.some(isRuntimeBearingCourseSupportPath)) {
      if (attention) attention.contractMissingRuntimePathCount++;
      continue;
    }
    const interruptedPaths = registeredPaths ?? firstClaimedPaths;
    const continuationMode = contract ? "CONTRACT_IMPLEMENTATION" as const :
      pendingImplementation ? "PENDING_IMPLEMENTATION" as const : registeredPaths ? "REGISTERED_IMPLEMENTATION" as const
      : firstClaimedPaths ? "CLAIMED_IMPLEMENTATION" as const : fullRepairContinuationMode({ ...batch, plannedPaths: paths, now });
    const publishedImplementation = continuationMode === "PUBLISHED_IMPLEMENTATION";
    const runtimeHold = readCourseSupportVerificationRuntimeHold(batch.verificationRuntimeHold);
    if (batch.verificationRuntimeHold != null && (!runtimeHold || !publishedImplementation ||
        batch.status !== "VERIFYING" || runtimeHold.ownerThreadId !== batch.ownerThreadId || runtimeHold.releaseSha !== batch.releaseSha ||
        !entry || runtimeHold.incidentId !== entry.incidentId || runtimeHold.cycle !== entry.cycle ||
        !batch.deployedAt || Date.parse(runtimeHold.observedAt) < batch.deployedAt.getTime() || Date.parse(runtimeHold.heldAt) > now.getTime())) continue;
    // This projection changes no implementation/recovery authority. The local
    // helper must additionally prove that the exact clean release is on main.
    if (batch.incidents.length !== 1 || !entry || !continuationMode ||
        entry.courseId !== audit.target.courseId || entry.incidentId !== audit.target.incidentId ||
        entry.cycle !== audit.target.cycle || entry.incident.cycle !== entry.cycle ||
        entry.incident.status !== "AUTO_INVESTIGATING" || entry.incident.activeBatchId !== batch.id) continue;
    const sameFailure = entry.incident.providerFamilyKey === audit.target.providerFamilyKey &&
      entry.incident.failureFingerprint === audit.target.failureFingerprint;
    if (!directive || !claim) continue;
    if (!contract && interruptedPaths && (directive.workMode !== "IMPLEMENT_REUSABLE_SUPPORT" ||
        claim.actionPlan?.primaryAction !== "IMPLEMENT_REUSABLE_SUPPORT" || !claim.actionPlan.allowedActions.includes("INVESTIGATE_PUBLIC_SOURCE"))) continue;
    const sourcePurpose = fullRepairSourceContinuation({ mode: continuationMode, result: entry.result,
      claimedFingerprint: claim.providerSnapshotFingerprint,
      currentFingerprint: buildCourseSupportProviderSnapshotFingerprint(entry.course) });
    // A booking-link correction after expiry changes both fingerprints.
    // Only an archived, settled alert may be parked in this case. Never issue
    // a research, verification or implementation continuation on stale facts.
    const archived = publishedImplementation && !runtimeHold && batch.leaseExpiresAt <= now
      ? archivedEndedDemandDispatch({ ...batch, batchId: batch.id, courseId: entry.courseId,
          original: audit.target.searchRefs, now }) : null;
    const correctedAfterExpiry = archived && !sourcePurpose && !sameFailure &&
      batch.providerFamilyKey === audit.target.providerFamilyKey && batch.failureFingerprint === audit.target.failureFingerprint &&
      entry.incident.providerFamilyKey === entry.course.providerFamilyKey &&
      entry.incident.lastSeenAt <= batch.leaseExpiresAt && entry.course.updatedAt > batch.leaseExpiresAt &&
      entry.incident.updatedAt >= entry.course.updatedAt && entry.course.bookingMethod === "UNKNOWN" &&
      entry.course.bookingAccessMode === "UNKNOWN" && entry.course.automationEligibility === "NEEDS_REVIEW" &&
      entry.course.detectedBookingUrl?.startsWith("https://");
    if ((!sourcePurpose || !sameFailure) && !correctedAfterExpiry) continue;
    const searches = await tx.coursePreference.findMany({
      where: { courseId: entry.courseId, teeSearchId: { in: audit.target.searchRefs.map(ref => ref.id) }, teeSearch: { mode: "OUTDOOR" } },
      select: { teeSearch: { select: COURSE_DISPATCH_SOURCE_SELECT } },
    });
    if (searches.length !== audit.target.searchRefs.length ||
        (!searches.length && !(audit.target.detachedOutdoor && entry.incident.engineeringOnly !== Boolean(audit.target.formerDemand)))) continue;
    const boundSources = searches.flatMap(({ teeSearch }) => {
      const ref = audit.target.searchRefs.find(value => value.id === teeSearch.id);
      return ref ? [{ ref, search: teeSearch, courseTimeZone: entry.course.timeZone, now }] : [];
    });
    if (boundSources.length !== searches.length) continue;
    const currentDemand = boundSources.every(source => isCurrentCourseDispatchSource({ ...source, trafficClass: audit.target.trafficClass }));
    const originalDemandEnded = !currentDemand &&
      (sourcePurpose === "CONTINUE_REPAIR" || Boolean(correctedAfterExpiry)) && audit.target.trafficClass === "REAL" &&
      boundSources.every(isNaturallyCompletedCourseDispatchSource);
    let publishedDemandEnded = originalDemandEnded && publishedImplementation && batch.status === "VERIFYING" &&
      entry.result === "PENDING" && entry.incident.resolution === null && entry.incident.resolvedAt === null && entry.incident.decisionAt === null &&
      batch.leaseExpiresAt <= now && directive.workMode === "IMPLEMENT_REUSABLE_SUPPORT" && claim.failureFingerprint === audit.target.failureFingerprint &&
      claim.actionPlan?.primaryAction === "IMPLEMENT_REUSABLE_SUPPORT" && claim.actionPlan.allowedActions.includes("INVESTIGATE_PUBLIC_SOURCE") &&
      matchesOriginalDispatchSourceRefs(batch.summary, audit.target.searchRefs);
    if (publishedDemandEnded && runtimeHold) {
      const [{ discoveryEngineeringReceipt }, { getDiscoverySourceFingerprint }] = await Promise.all([
        import("@/lib/course-discovery/engineering-repair"), import("@/lib/course-discovery/service"),
      ]);
      const originalJob = await tx.courseDiscoveryJob.findFirst({ where: { id: runtimeHold.originalJobId, courseId: entry.courseId,
        offeringId: null, sourceFingerprint: runtimeHold.sourceFingerprint, status: { in: ["FAILED", "TIMED_OUT"] },
        completedAt: { lte: new Date(runtimeHold.heldAt) } }, select: { result: true } });
      const engineering = discoveryEngineeringReceipt(originalJob?.result);
      publishedDemandEnded = engineering?.incidentId === entry.incidentId && engineering.sourceFingerprint === runtimeHold.sourceFingerprint &&
        Date.parse(engineering.queuedAt) <= Date.parse(runtimeHold.heldAt) && getDiscoverySourceFingerprint(entry.course) === runtimeHold.sourceFingerprint;
    }
    if (publishedDemandEnded) publishedDemandEnded = !await hasUnsettledEndedDemandExecution(tx, {
      ...batch, batchId: batch.id, courseId: entry.courseId, courseTimeZone: entry.course.timeZone,
      providerFamilyKey: entry.incident.providerFamilyKey, originalFamily: batch.providerFamilyKey, archived, now,
    });
    const expiredDemandRecoveryOnly = originalDemandEnded && (Boolean(registeredPaths) || publishedDemandEnded);
    if (correctedAfterExpiry && !publishedDemandEnded) continue;
    if (runtimeHold && !expiredDemandRecoveryOnly) continue;
    if (!currentDemand && !expiredDemandRecoveryOnly) continue;
    const observeOnly = pendingImplementation && batch.revision === 1 && audit.target.detachedOutdoor &&
      entry.incident.engineeringOnly && summary.backgroundRecoveryRunV1 && batch.leaseExpiresAt <= now;
    // A pathless assigned claim does not yet reserve the checkout. Its first
    // claim-path would nevertheless be refused by any live implementation.
    if (pendingImplementation && !observeOnly && activeBatches.some(other =>
      other.id !== batch.id && ["CLAIMED", "IMPLEMENTING", "VERIFYING"].includes(other.status) &&
      !(other.leaseExpiresAt < now) && courseSupportBatchReservesCheckout(other))) continue;
    if (!observeOnly && !expiredDemandRecoveryOnly && sourcePurpose === "CONTINUE_REPAIR" &&
        (pendingImplementation || contract || continuationMode === "DATA_ONLY" || courseSupportBatchReservesCheckout(batch))) {
      simulatorImplementationBusy ??= await hasSimulatorSupportImplementationOwnership(tx);
      if (simulatorImplementationBusy) continue;
    }
    if ((pendingImplementation || contract) && await tx.providerRequestLease.findFirst({
      where: { providerFamilyKey: { in: [batch.providerFamilyKey, entry.incident.providerFamilyKey].map(normalizeProviderFamilyKey) },
        leaseExpiresAt: { gt: now } }, select: { slot: true },
    })) continue;
    // Read-only progress from a reciprocal terminal child, after revalidating
    // the original owner, provider and active demand. This can wake diagnosis;
    // it never creates/retries a job or grants another public read.
    const failedLearningProgress = publishedImplementation && !publishedDemandEnded ? await readOwnedFailedLearningProgress(tx, {
      batchId: batch.id, batchReference: batch.reference, ownerThreadId: batch.ownerThreadId!, releaseSha: batch.releaseSha!,
      deployedAt: batch.deployedAt!, courseId: entry.courseId, incidentId: entry.incidentId, cycle: entry.cycle,
      sourceFingerprint: (await import("@/lib/course-discovery/service")).getDiscoverySourceFingerprint(entry.course),
      searchRefs: audit.target.searchRefs, now,
    }) : null;
    if (!pendingImplementation && !interruptedPaths && !publishedDemandEnded && !allowsRetainedFullRepairResearch({ reason: directive.reason, workMode: directive.workMode,
      batchStatus: batch.status, result: entry.result, allowedActions: claim.actionPlan?.allowedActions ?? [],
      pendingVerificationStopped: Boolean(failedLearningProgress) || hasStoppedFullRepairVerification({ summary: batch.summary,
        batchCreatedAt: batch.createdAt, deployedAt: batch.deployedAt, now }) })) continue;
    if (!observeOnly && !expiredDemandRecoveryOnly && continuationMode !== "DATA_ONLY" &&
        (pendingImplementation || courseSupportBatchReservesCheckout(batch))) {
      writerPriority.set(audit.assignmentRef, boundSources.length && audit.target.trafficClass === "REAL" ? 0 :
        entry.course.stateCode === "CT" ? 1 : 2);
    }
    items.push({ kind: "OWNED_OUTDOOR_FULL_REPAIR" as const, assignmentRef: audit.assignmentRef,
      threadId: audit.childThreadId!, launcherReceiptPath: audit.launcherReceiptPath!, batchReference: batch.reference,
      baseSha: batch.baseSha, releaseSha: batch.releaseSha,
      ...(observeOnly
        ? { observeExpiredRecovery: { revision: 1, leaseExpiresAt: batch.leaseExpiresAt.toISOString() } } : {}),
      continuationTrigger: "UNFINISHED_FULL_REPAIR" as const,
      ...(sourcePurpose === "RECONCILE_SOURCE" ? { sourceReconciliationOnly: true as const } : {}),
      ...(expiredDemandRecoveryOnly ? { expiredDemandRecoveryOnly: true as const } : {}),
      ...(failedLearningProgress ? { failedLearningProgress } : {}),
      continuationMode, ...(interruptedPaths ? { plannedPaths: interruptedPaths }
        : ["CLAIMED_IMPLEMENTATION", "PUBLISHED_IMPLEMENTATION"].includes(continuationMode) ? { plannedPaths: paths as string[] } : {}) });
    // Return the current original-owner inventory. Native activity and one-use
    // markers are qualified locally; an early cutoff would let the same idle
    // or already-requested owners hide later eligible repairs on every tick.
  }
  if (writerPriority.size < 2) return items;
  // Only the local helper knows which owners can actually wake. Keep all
  // candidates, with one shared gate for writers from this database tick.
  const sharedWriterTick = tickRef(now);
  const writers = items.filter(item => writerPriority.has(item.assignmentRef))
    .sort((a, b) => writerPriority.get(a.assignmentRef)! - writerPriority.get(b.assignmentRef)!);
  let nextWriter = 0;
  return items.map(item => writerPriority.has(item.assignmentRef) ? { ...writers[nextWriter++], sharedWriterTick } : item);
}

// A normal plan can be several minutes old by the time an idle Desktop
// owner is found. Reapply its eligibility rules to just this original
// assignment. Other owners supply conflicts only. Never rerun the planner,
// reclaim a lease or return a private launcher path on this command.
export async function currentImplementationWake(tx: Prisma.TransactionClient, assignmentRef: string, now: Date) {
  const active = await tx.courseSupportBatch.findMany({
    where: { status: { in: ["CLAIMED", "IMPLEMENTING", "VERIFYING"] } },
    select: { id: true, status: true, ownerThreadId: true, releaseSha: true, leaseExpiresAt: true,
      providerFamilyKey: true, failureFingerprint: true, summary: true, verificationRuntimeHold: true },
  });
  const targets = active.filter(batch => batch.summary && typeof batch.summary === "object" &&
    !Array.isArray(batch.summary) && batch.summary.dispatchAssignmentRef === assignmentRef);
  if (targets.length !== 1) return null;
  const [target] = targets;
  if (target.releaseSha !== null || target.leaseExpiresAt > now || target.verificationRuntimeHold != null ||
      (target.status !== "CLAIMED" && (target.status !== "IMPLEMENTING" ||
        readCourseSupportRemediationDirective(target.summary)?.reason !== "IMPLEMENTATION_REQUIRED" ||
        contractOwnerHistory(target, now) !== "original"))) return null;
  const items = await collectOwnedFullRepairContinuations(tx, active, now, undefined, target.id);
  const [item] = items;
  if (items.length !== 1 || item.assignmentRef !== assignmentRef || item.observeExpiredRecovery ||
      (item.continuationMode !== "PENDING_IMPLEMENTATION" && item.continuationMode !== "CONTRACT_IMPLEMENTATION")) return null;
  // These two projections contain only scalar values and a list of paths.
  // Sort keys to preserve equality through the scheduler's JSON round trip.
  return createHash("sha256").update(JSON.stringify(item, Object.keys(item).sort())).digest("hex");
}

export async function readImplementationWake(assignmentRef: string, baseSha: string, database = prisma) {
  return database.$transaction(async tx => {
    await tx.$executeRaw`SET TRANSACTION READ ONLY`;
    const now = await getCourseDispatchDatabaseNow(tx);
    const worker = await tx.automationWorkerState.findUnique({
      where: { workerKey: AUTOMATION_WORKERS.COURSE_SUPPORT.workerKey }, select: { desiredState: true, runnerVersion: true },
    });
    const digest = worker?.desiredState === "ACTIVE" && worker.runnerVersion === baseSha
      ? await currentImplementationWake(tx, assignmentRef, now) : null;
    return { outcome: "implementation_wake_checked", baseSha, digest, tick: tickRef(now), checkedAt: now.toISOString() };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 10_000 });
}

/** Only the same original Desktop owner may close an expired, completed-alert
 * claim. There is no lease extension, recipe activation or search write. */
export async function closeExpiredCourseSupportDemand(input: {
  ownerThreadId: string; batchRef: string; registeredReleaseSha: string;
}) {
  assertIdentity(input.ownerThreadId);
  const expiredDemandReleased = { outcome: "expired_demand_released", durableCloseoutRecorded: true,
    monitoringVerified: false, deliveryVerified: false } as const;
  return retryCourseSupportWriterAdmission(timeout => runWithCourseSupportWriterTransitionLease(writerLease => transaction(async tx => {
    const now = await getCourseDispatchDatabaseNow(tx);
    const batch = await tx.courseSupportBatch.findFirst({
      where: { reference: input.batchRef, ownerThreadId: input.ownerThreadId, releaseSha: input.registeredReleaseSha, OR: [
        { status: "VERIFYING", completedAt: null, leaseExpiresAt: { lte: now } }, { status: "PARTIAL", completedAt: { not: null } },
      ] },
      select: { id: true, status: true, revision: true, completedAt: true, ownerAutomationRunId: true, leaseExpiresAt: true, providerFamilyKey: true,
        failureFingerprint: true, summary: true, verificationRuntimeHold: true,
        incidents: { select: { id: true, incidentId: true, courseId: true, cycle: true, result: true } } },
    });
    const entry = batch?.incidents[0];
    if (!batch || batch.incidents.length !== 1 || !entry) throw new Error("EXPIRED_COURSE_DEMAND_PROOF_REQUIRED");
    const summary = batch.summary as Prisma.JsonObject | null;
    const publishedCloseoutProof = {
      version: 1, courseId: entry.courseId, incidentId: entry.incidentId, cycle: entry.cycle,
      ownerThreadId: input.ownerThreadId, releaseSha: input.registeredReleaseSha,
    };
    if (batch.status === "PARTIAL" && batch.completedAt && entry.result === "NEEDS_HUMAN" && batch.verificationRuntimeHold == null) {
      const closeout = summary?.closeout as Prisma.JsonObject | undefined;
      const proof = closeout?.publishedEndedDemandV1 as Prisma.JsonObject | undefined;
      if (closeout?.reason === "expired_original_alert" && closeout.retryCount === 0 &&
          proof?.completedAt === batch.completedAt.toISOString() && Object.entries(publishedCloseoutProof).every(([key, value]) => proof[key] === value)) {
        const event = await tx.courseMonitoringEvent.findUnique({ where: { idempotencyKey: `ended-demand:${batch.id}:${entry.cycle}` },
          select: { courseId: true, incidentId: true, eventType: true, source: true, occurredAt: true, audit: true } });
        const audit = event?.audit as Prisma.JsonObject | undefined;
        if (event?.courseId === entry.courseId && event.incidentId === entry.incidentId && event.eventType === "HUMAN_REVIEW_REQUESTED" &&
            event.source === "COURSE_SUPPORT_RESPONDER" && event.occurredAt.getTime() === batch.completedAt.getTime() &&
            audit?.reason === "ORIGINAL_DEMAND_ENDED" && audit.batchId === batch.id && audit.cycle === entry.cycle) return expiredDemandReleased;
      }
      throw new Error("EXPIRED_COURSE_DEMAND_PROOF_REQUIRED");
    }
    await acquireCourseMonitoringWriteLockInTransaction(tx, entry.courseId);
    const [candidate] = await collectOwnedFullRepairContinuations(tx, [batch], now);
    if (!candidate?.expiredDemandRecoveryOnly || candidate.threadId !== input.ownerThreadId ||
        candidate.releaseSha !== input.registeredReleaseSha) throw new Error("EXPIRED_COURSE_DEMAND_PROOF_REQUIRED");
    const published = candidate.continuationMode === "PUBLISHED_IMPLEMENTATION";
    if (!published && (
        await tx.courseDiscoveryJob.findFirst({ where: { courseId: entry.courseId, status: { in: ["QUEUED", "RUNNING"] } }, select: { id: true } }) ||
        await tx.courseSupportVerificationRequest.findFirst({ where: { batchIncidentId: entry.id,
          status: { in: ["QUEUED", "CHECKING", "RETRYABLE_FAILED"] } }, select: { id: true } }))) {
      throw new Error("EXPIRED_COURSE_DEMAND_PROOF_REQUIRED");
    }
    const message = "The original alert ended before verification. Its results and published code remain available.";
    const runtimeHold = readCourseSupportVerificationRuntimeHold(batch.verificationRuntimeHold);
    const outcome = published ? "needs_human" : "retryable_failed";
    const closeout = { outcome, derivedOutcome: outcome, reason: "expired_original_alert",
      terminalCount: 0, retryCount: published ? 0 : 1, needsHumanCount: published ? 1 : 0, monitoringVerified: false, deliveryVerified: false,
      ...(published ? { publishedEndedDemandV1: { ...publishedCloseoutProof, completedAt: now.toISOString() } } : {}),
    };
    const closed = await tx.courseSupportBatch.updateMany({
      where: { id: batch.id, ownerThreadId: input.ownerThreadId, revision: batch.revision, status: "VERIFYING",
        releaseSha: input.registeredReleaseSha, completedAt: null, leaseExpiresAt: { lte: now },
        verificationRuntimeHold: { equals: runtimeHold ?? Prisma.DbNull } },
      data: { status: published ? "PARTIAL" : "RETRYABLE_FAILED", completedAt: now, revision: { increment: 1 },
        ...(runtimeHold ? { verificationRuntimeHold: Prisma.DbNull } : {}),
        summary: { ...summary, closeout, ...(runtimeHold ? { endedDemandVerificationRuntimeHoldV1: runtimeHold } : {}) } },
    });
    if (closed.count !== 1) throw new Error("EXPIRED_COURSE_DEMAND_CHANGED");
    const released = published ? await parkCourseSupportIncidentAfterEndedDemand(tx, {
      incidentId: entry.incidentId, courseId: entry.courseId, cycle: entry.cycle, batchId: batch.id, now,
    }) : (await tx.courseSupportIncident.updateMany({
      where: { id: entry.incidentId, cycle: entry.cycle, status: "AUTO_INVESTIGATING", activeBatchId: batch.id },
      data: { activeBatchId: null, nextAttemptAt: new Date(now.getTime() + 5 * 60_000), nextAction: message, revision: { increment: 1 } },
    })).count === 1;
    const recorded = await tx.courseSupportBatchIncident.updateMany({
      where: { id: entry.id, result: "PENDING" }, data: { result: published ? "NEEDS_HUMAN" : "RETRY_SCHEDULED", message },
    });
    if (!released || recorded.count !== 1) throw new Error("EXPIRED_COURSE_DEMAND_CHANGED");
    if (batch.ownerAutomationRunId) await tx.automationRun.updateMany({
      where: { id: batch.ownerAutomationRunId, completedAt: null },
      data: { kind: "COURSE_SUPPORT", status: "COMPLETED", completedAt: now,
        outcome: closeout.outcome, notes: JSON.stringify({ schemaVersion: 1, lifecycle: "closeout", ...closeout }) },
    });
    return expiredDemandReleased;
  }, writerLease), { timeout }));
}

async function transition(input: { ownerThreadId: string; assignmentRef: string; baseSha?: string; childThreadId?: string; launcherReceiptPath?: string; confirmedNotCreated?: boolean; next: DispatchState }) {
  assertIdentity(input.ownerThreadId);
  return retryCourseSupportWriterAdmission((timeout) => runWithCourseSupportWriterTransitionLease(async writerLease => transaction(async (tx) => {
    const transitionNow = await getCourseDispatchDatabaseNow(tx);
    const runs = await readRuns(tx);
    const run = runs.find((entry) => entry.parsed?.assignmentRef === input.assignmentRef);
    const audit = run?.parsed;
    if (!run || !audit || audit.ownerThreadId !== input.ownerThreadId || run.status !== "RUNNING") {
      throw new Error("Course dispatch assignment is unavailable.");
    }
    if (input.next !== "CANCELLED" && !isCourseSupportLaunchAuthorityCurrent(audit, transitionNow)) {
      throw new Error("Course dispatch launch authority expired.");
    }
    // The selected checkout may have advanced after planning. Leave the
    // reservation untouched for expireUnlaunched on the next normal tick.
    if (input.next === "STARTING" && input.baseSha !== audit.baseSha) {
      throw new Error("Course dispatch reservation belongs to an earlier release.");
    }
    if (input.next === "BOUND" && audit.state === "BOUND" &&
        audit.childThreadId === input.childThreadId) {
      if (input.launcherReceiptPath && audit.launcherReceiptPath !== input.launcherReceiptPath) throw new Error("Original launcher receipt changed after binding.");
      return { assignmentRef: audit.assignmentRef, state: audit.state, baseSha: audit.baseSha };
    }
    const allowed = input.next === "STARTING" ? audit.state === "RESERVED" &&
      new Date(audit.expiresAt).getTime() > transitionNow.getTime() :
      input.next === "BOUND" ? audit.state === "STARTING" && Boolean(input.childThreadId) :
      input.next === "CANCELLED" ? audit.state === "RESERVED" ||
        (audit.state === "STARTING" && input.confirmedNotCreated === true) : false;
    if (!allowed) throw new Error("Course dispatch assignment transition is invalid.");
    if (input.next === "BOUND") {
      const previousChildAssignment = await tx.automationRun.findFirst({
        where: {
          promptVersion: COURSE_DISPATCH_PROMPT_VERSION,
          audit: { path: ["childThreadId"], equals: input.childThreadId },
        },
        select: { id: true, audit: true },
      });
      if (previousChildAssignment && previousChildAssignment.id !== run.id) {
        throw new Error("Course dispatch child task already owns another assignment.");
      }
    }
    const transitionAt = transitionNow.toISOString();
    const updated: CourseDispatchAudit = {
      ...audit, state: input.next,
      childThreadId: input.childThreadId ?? audit.childThreadId,
      ...(input.next === "STARTING" ? { launchStartedAt: transitionAt } : {}),
      ...(input.next === "BOUND" ? { boundAt: transitionAt } : {}),
      ...(input.next === "BOUND" && input.launcherReceiptPath ? { launcherReceiptPath: input.launcherReceiptPath } : {}),
    };
    await tx.automationRun.update({
      where: { id: run.id },
      data: {
        audit: updated as unknown as Prisma.InputJsonValue,
        ...(input.next === "CANCELLED" ? { status: "COMPLETED", completedAt: transitionNow, outcome: "cancelled_before_start" } : {}),
      },
    });
    return { assignmentRef: updated.assignmentRef, state: updated.state, baseSha: updated.baseSha };
  }, writerLease), { timeout }));
}

export function beginCourseSupportCourseDispatch(input: { ownerThreadId: string; assignmentRef: string; baseSha: string }) {
  return transition({ ...input, next: "STARTING" });
}

export function bindCourseSupportCourseDispatch(input: { ownerThreadId: string; assignmentRef: string; childThreadId: string; launcherReceiptPath?: string }) {
  if (!input.childThreadId.trim()) throw new Error("Course dispatch requires the native child task id.");
  if (input.childThreadId === input.ownerThreadId) throw new Error("Course dispatch child must be a distinct native task.");
  if (input.launcherReceiptPath && (!isAbsolute(input.launcherReceiptPath) ||
      !input.launcherReceiptPath.endsWith("launcher.receipt.private.json"))) throw new Error("Original launcher receipt path is invalid.");
  return transition({ ...input, next: "BOUND" });
}

export function cancelCourseSupportCourseDispatch(input: { ownerThreadId: string; assignmentRef: string; confirmedNotCreated?: boolean }) {
  return transition({ ...input, next: "CANCELLED" });
}

export async function loadBoundCourseSupportDispatchAssignment(input: { assignmentRef: string; childThreadId: string; mode?: "SIMULATOR" }) {
  if (!input.childThreadId.trim()) throw new Error("Course dispatch requires the native child task id.");
  const runs = await readRuns(prisma);
  const audit = runs.find((run) => run.parsed?.assignmentRef === input.assignmentRef)?.parsed;
  if (!audit || audit.state !== "BOUND" || audit.childThreadId !== input.childThreadId || audit.target.mode !== input.mode ||
      !isCourseSupportLaunchAuthorityCurrent(audit, await getCourseDispatchDatabaseNow(prisma))) {
    throw new Error("Course dispatch assignment is not bound to this task.");
  }
  return audit;
}

export async function getCourseSupportCourseDispatchAssignment(input: { assignmentRef: string; childThreadId: string }) {
  if (!input.childThreadId.trim()) throw new Error("Course dispatch requires the native child task id.");
  const runs = await readRuns(prisma);
  const audit = runs.find((run) => run.parsed?.assignmentRef === input.assignmentRef)?.parsed;
  if (audit && !isCourseSupportLaunchAuthorityCurrent(audit, await getCourseDispatchDatabaseNow(prisma))) {
    throw new Error("Course dispatch launch authority expired.");
  }
  if (audit?.state === "STARTING" && audit.childThreadId === null) {
    return { outcome: "awaiting_binding" as const, assignmentRef: audit.assignmentRef, state: audit.state };
  }
  if (!audit || audit.state !== "BOUND" || audit.childThreadId !== input.childThreadId) {
    throw new Error("Course dispatch assignment is not bound to this task.");
  }
  return { outcome: "bound" as const, assignmentRef: audit.assignmentRef, baseSha: audit.baseSha, state: audit.state, tickRef: audit.tickRef,
    ...(audit.target.mode === "SIMULATOR" ? { mode: "SIMULATOR" as const } : {}) };
}

export async function listLiveCourseSupportDispatchReservations(tx: Prisma.TransactionClient) {
  const runs = await readRuns(tx);
  return runs.filter((run) => run.status === "RUNNING" &&
    (["RESERVED", "STARTING", "BOUND"].includes(run.parsed?.state ?? "") ||
     (run.parsed?.target.mode === "SIMULATOR" && run.parsed.state === "CONSUMED")))
    .map((run) => ({ runId: run.id, audit: run.parsed! }));
}

export async function consumeBoundCourseSupportDispatchAssignment(
  tx: Prisma.TransactionClient,
  input: { assignmentRef: string; childThreadId: string; baseSha: string; now: Date },
) {
  const live = await listLiveCourseSupportDispatchReservations(tx);
  const assignment = live.find((entry) => entry.audit.assignmentRef === input.assignmentRef);
  if (!assignment || assignment.audit.target.mode === "SIMULATOR" || assignment.audit.state !== "BOUND" ||
      assignment.audit.childThreadId !== input.childThreadId ||
      assignment.audit.baseSha !== input.baseSha ||
      !isCourseSupportLaunchAuthorityCurrent(assignment.audit, input.now)) {
    throw new Error("Course dispatch assignment changed before atomic claim.");
  }
  const next: CourseDispatchAudit = { ...assignment.audit, state: "CONSUMED", consumedAt: input.now.toISOString() };
  await tx.automationRun.update({
    where: { id: assignment.runId },
    data: {
      audit: next as unknown as Prisma.InputJsonValue,
      status: "COMPLETED",
      completedAt: input.now,
      outcome: "claimed",
    },
  });
  return next;
}

export async function hasSimulatorSupportImplementationOwnership(tx: Prisma.TransactionClient, exceptAssignmentRef?: string) {
  const live = await listLiveCourseSupportDispatchReservations(tx);
  return live.some(({ audit }) => audit.assignmentRef !== exceptAssignmentRef && audit.target.mode === "SIMULATOR" &&
    audit.state === "CONSUMED" && simulatorSupportReservesImplementation(audit.simulatorClaim));
}

/** Private references only; RUNNING is never proof of a native turn. */
async function collectCourseSupportContinuationCandidates(input: {
  ownerThreadId: string; now: Date; runs: Awaited<ReturnType<typeof readRuns>>; tx: Prisma.TransactionClient;
}) {
  const continuationItems: Array<{ mode: "SIMULATOR"; assignmentRef: string; threadId: string;
    originalParentThreadId: string; branch: string; baseSha: string;
    launcherReceiptPath?: string; claimToken?: string; claimRevision?: number; sourceFingerprint?: string;
    plannedPaths?: string[]; releaseSha?: string | null; checkpoint?: CourseSupportContinuationCheckpoint;
    simulatorLearningRecovery?: true;
    simulatorRegisteredRelease?: true;
    simulatorOwnedRecovery?: "RESEARCH" | "SETTLED_READ_FAILURE";
    failedLearningProgress?: NonNullable<Awaited<ReturnType<typeof readOwnedFailedLearningProgress>>>;
    expectedNativeContinuation?: { turnId: string; key: string; receiptPath: string } | null }> = [];
  let attentionCount = 0;
  if (!input.runs.some(run => run.status === "RUNNING" && run.parsed?.target.mode === "SIMULATOR" && run.parsed.state === "CONSUMED")) {
    return { continuationItems, attentionCount };
  }
  const { readSimulatorSupportContinuationContext } = await import("./simulator-support-ownership");
  for (const run of input.runs) {
    const audit = run.parsed;
    if (run.status !== "RUNNING" || !audit || audit.controlledRetryOf || audit.target.mode !== "SIMULATOR" || audit.state !== "CONSUMED") continue;
    if (!audit.childThreadId || audit.childThreadId === input.ownerThreadId) { attentionCount += 1; continue; }
    const ledger = readCourseSupportContinuationLedger(audit.simulatorContinuation);
    if (ledger.receipts.some(receipt => receipt.status === "PENDING")) { attentionCount += 1; continue; }
    try {
      const context = await readSimulatorSupportContinuationContext(input.tx, audit, input.now);
      if (!context.checkpoint || !assessCourseSupportContinuationCandidate({
        checkpoint: { ...context.checkpoint, providerReadInFlight: context.providerReadInFlight },
        ledger, sourceFingerprint: audit.simulatorClaim!.sourceFingerprint,
      }).candidate) { attentionCount += 1; continue; }
      if (context.checkpoint.kind === "EXPIRED_OWNED_STAGE" && !audit.launcherReceiptPath) { attentionCount += 1; continue; }
      const expiredPublishedRepair = context.checkpoint.kind === "EXPIRED_OWNED_STAGE" &&
        context.checkpoint.ownedStage?.phase === "VERIFYING" && context.providerReadInFlight === false &&
        audit.target.fullRepair && !latestConfirmedNativeContinuation(ledger);
      const deploymentPending = expiredPublishedRepair && audit.simulatorClaim!.deployment === null;
      const recovery = expiredPublishedRepair
        ? await (await import("./simulator-full-repair")).loadSimulatorRecoveryClaim(input.tx, run.id, input.now, true, Boolean(deploymentPending))
        : null;
      const history = recovery
        ? (await import("@/lib/course-discovery/learning-repair-recovery")).readLearningRepairRecoveries(recovery.failure.job.result)
        : null;
      const priorRecovery = recovery && history?.some(link => link.batchId === run.id && link.releaseSha === recovery.claim.releaseSha);
      const failedLearningProgress = recovery?.claim.deployment && priorRecovery ? await readOwnedFailedLearningProgress(input.tx, {
        batchId: run.id, batchReference: audit.assignmentRef, ownerThreadId: audit.childThreadId,
        releaseSha: recovery.claim.releaseSha!, deployedAt: new Date(recovery.claim.deployment!.deployedAt),
        courseId: audit.target.courseId, offeringId: audit.target.offeringId, simulatorAssignmentRef: audit.assignmentRef,
        incidentId: audit.target.incidentId, cycle: audit.target.cycle, sourceFingerprint: recovery.failure.job.sourceFingerprint,
        searchRefs: audit.target.searchRefs, now: input.now,
      }) : null;
      const simulatorOwnedRecovery = context.checkpoint.kind === "EXPIRED_OWNED_STAGE" &&
          !latestConfirmedNativeContinuation(ledger) && !context.providerReadInFlight
        ? context.checkpoint.ownedStage?.phase === "CLAIMED" && !context.checkpoint.requestId
          ? "RESEARCH" as const
          : recovery?.claim.deployment && context.settledOwnedResearchFailure
            ? "SETTLED_READ_FAILURE" as const : undefined
        : undefined;
      const simulatorContinuation = !simulatorOwnedRecovery && recovery && history &&
        (deploymentPending || !priorRecovery || failedLearningProgress) &&
        (!simulatorSupportReservesImplementation(recovery.claim) || !await hasSimulatorSupportImplementationOwnership(input.tx, audit.assignmentRef));
      continuationItems.push({ mode: "SIMULATOR", assignmentRef: audit.assignmentRef, threadId: audit.childThreadId,
        originalParentThreadId: audit.ownerThreadId, branch: audit.simulatorClaim!.branch, baseSha: audit.baseSha,
        ...(context.checkpoint.kind === "EXPIRED_OWNED_STAGE" ? {
          launcherReceiptPath: audit.launcherReceiptPath, claimToken: audit.simulatorClaim!.token,
          claimRevision: audit.simulatorClaim!.revision, sourceFingerprint: audit.simulatorClaim!.sourceFingerprint,
          plannedPaths: audit.simulatorClaim!.plannedPaths, releaseSha: audit.simulatorClaim!.releaseSha,
          expectedNativeContinuation: latestConfirmedNativeContinuation(ledger),
          ...(simulatorContinuation ? (deploymentPending ? { simulatorRegisteredRelease: true as const }
            : { simulatorLearningRecovery: true as const }) : {}),
          ...(simulatorContinuation && failedLearningProgress ? { failedLearningProgress } : {}),
          ...(simulatorOwnedRecovery ? { simulatorOwnedRecovery } : {}),
          checkpoint: { ...context.checkpoint, providerReadInFlight: context.providerReadInFlight,
            ...(simulatorOwnedRecovery === "SETTLED_READ_FAILURE" ? { requestId: context.settledOwnedResearchFailure } : {}),
            ...(simulatorContinuation || simulatorOwnedRecovery ? { ownedStage: {
              ...context.checkpoint.ownedStage!, leaseExpiresAt: audit.simulatorClaim!.leaseExpiresAt,
              fullRepair: audit.target.fullRepair,
            } } : {}),
          },
        } : {}) });
    } catch (error) {
      // PostgreSQL has aborted this transaction. Let the existing bounded
      // transaction retry see the conflict before issuing another query.
      if (isRetryableCourseSupportWriteConflict(error)) throw error;
      attentionCount += 1;
    }
  }
  return { continuationItems, attentionCount };
}

export async function reserveCourseSupportContinuation(input: {
  ownerThreadId: string;
  assignmentRef: string;
  policyVersion: typeof COURSE_SUPPORT_CONTINUATION_POLICY_VERSION;
  currentMainSha: string;
  nativeCompletion: unknown;
  readiness: unknown;
  expectedClaim?: { token: string; revision: number };
  reviewedToolingRepair?: CourseSupportReviewedToolingRepair;
}) {
  assertIdentity(input.ownerThreadId, input.currentMainSha);
  if (input.policyVersion !== COURSE_SUPPORT_CONTINUATION_POLICY_VERSION) {
    throw new Error("Continuation requires the current human-approved same-worker policy.");
  }
  return runWithCourseSupportWriterTransitionLease(() => transaction(async tx => {
    const now = await getCourseDispatchDatabaseNow(tx);
    const runs = await readRuns(tx);
    const row = runs.find(run => run.parsed?.assignmentRef === input.assignmentRef);
    const audit = row?.parsed;
    if (!row || row.status !== "RUNNING" || !audit || audit.target.mode !== "SIMULATOR" ||
        audit.state !== "CONSUMED" || !audit.childThreadId || audit.childThreadId === input.ownerThreadId ||
        !audit.simulatorClaim) return { reserved: false as const, reason: "ORIGINAL_ASSIGNMENT_NOT_CURRENT" };
    if (input.expectedClaim && (audit.simulatorClaim.token !== input.expectedClaim.token ||
        audit.simulatorClaim.revision !== input.expectedClaim.revision)) {
      return { reserved: false as const, reason: "ORIGINAL_CLAIM_REVISION_CHANGED" };
    }
    const { readSimulatorSupportContinuationContext } = await import("./simulator-support-ownership");
    const context = await readSimulatorSupportContinuationContext(tx, audit, now);
    if (!context.checkpoint || context.currentClaimRevision !== audit.simulatorClaim.revision) {
      return { reserved: false as const, reason: "ORIGINAL_CHECKPOINT_NOT_CURRENT" };
    }
    if (context.checkpoint.kind === "EXPIRED_OWNED_STAGE" && !input.expectedClaim) {
      return { reserved: false as const, reason: "ORIGINAL_CLAIM_PROOF_REQUIRED" };
    }
    const tick = `continuation-${Math.floor(now.getTime() / COURSE_SUPPORT_CONTINUATION_TICK_MS)}`;
    // A worker may finish after its continuation was reserved. Its older dispatch
    // run must still consume this tick, even when readRuns no longer includes it.
    const previousTickReceipt = await tx.automationRun.findFirst({
      where: { promptVersion: COURSE_DISPATCH_PROMPT_VERSION,
        audit: { path: ["simulatorContinuation", "receipts"], array_contains: [{ tickRef: tick }] } },
      select: { id: true },
    });
    const tickAlreadyUsed = Boolean(previousTickReceipt) || runs.some(run => readCourseSupportContinuationLedger(run.parsed?.simulatorContinuation)
      .receipts.some(receipt => receipt.tickRef === tick));
    const result = reserveCourseSupportContinuationReceipt({
      assignmentRef: audit.assignmentRef, childThreadId: audit.childThreadId,
      parentThreadId: input.ownerThreadId, sourceFingerprint: audit.simulatorClaim.sourceFingerprint,
      currentMainSha: input.currentMainSha, currentSource: context.currentSource, originalPrivateChild: true,
      nativeCompletion: input.nativeCompletion, readiness: input.readiness,
      checkpoint: { ...context.checkpoint, providerReadInFlight: context.providerReadInFlight },
      ledger: audit.simulatorContinuation, tickAlreadyUsed, reviewedToolingRepair: input.reviewedToolingRepair, now,
    });
    if (!result.reserved) return result;
    await tx.automationRun.update({ where: { id: row.id }, data: {
      audit: { ...audit, simulatorContinuation: result.ledger } as unknown as Prisma.InputJsonValue,
    } });
    return { reserved: true as const, mode: "SIMULATOR" as const, assignmentRef: audit.assignmentRef,
      threadId: audit.childThreadId, continuationKey: result.receipt.key, scope: result.receipt.scope };
  }));
}

export async function recordCourseSupportContinuationSent(input: {
  ownerThreadId: string; assignmentRef: string; continuationKey: string; childThreadId: string; toolReceipt: unknown;
}) {
  assertIdentity(input.ownerThreadId);
  return runWithCourseSupportWriterTransitionLease(() => transaction(async tx => {
    const now = await getCourseDispatchDatabaseNow(tx);
    const row = await tx.automationRun.findFirst({
      where: { promptVersion: COURSE_DISPATCH_PROMPT_VERSION,
        audit: { path: ["assignmentRef"], equals: input.assignmentRef } },
      select: { id: true, audit: true },
    });
    const audit = parseCourseDispatchAudit(row?.audit);
    if (!row || !audit || audit.target.mode !== "SIMULATOR" || audit.state !== "CONSUMED" ||
        audit.childThreadId !== input.childThreadId) throw new Error("Continuation no longer refers to the original native worker.");
    const ledger = confirmCourseSupportContinuationSent({ ledger: audit.simulatorContinuation, key: input.continuationKey,
      parentThreadId: input.ownerThreadId, childThreadId: input.childThreadId, toolReceipt: input.toolReceipt, now });
    await tx.automationRun.update({ where: { id: row.id }, data: {
      audit: { ...audit, simulatorContinuation: ledger } as unknown as Prisma.InputJsonValue,
    } });
    return { outcome: "same_worker_message_recorded" as const, assignmentRef: audit.assignmentRef,
      threadId: audit.childThreadId, monitoringVerified: false as const };
  }));
}
