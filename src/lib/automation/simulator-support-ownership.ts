import { randomUUID } from "node:crypto";
import { assertNotDiscoveryPilotTarget } from "@/lib/course-discovery/legacy-exclusion";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { getSimulatorOfferingSourceFingerprint } from "@/lib/simulators/source-fingerprint";
import { runWithCourseSupportWriterTransitionLease, withCourseSupportWriteConflictRetry, MAX_CONCURRENT_COURSE_SUPPORT_BATCHES, isRuntimeBearingCourseSupportPath } from "./course-support-batches";
import { retryCourseSupportWriterAdmission } from "./course-support-writer-admission";
import { isCourseSupportVerificationRuntimeHeld } from "./course-support-runtime-hold";
import { SIMULATOR_IMPLEMENTATION_BUSY } from "./simulator-support-path-admission";
import { currentSimulatorFullRepair, hasConsumedSimulatorFullRepair, loadSimulatorRecoveryClaim, readSimulatorFullRepair } from "./simulator-full-repair";
import { assertCourseSupportWriterCommitHeadroom, assertCourseSupportWriterTransactionStart, courseSupportWriterTransactionOptions } from "./course-support-writer-budget";
import type { CourseDispatchAudit } from "./course-support-course-dispatch";
import { assertSimulatorSupportDeployment, createSimulatorSupportIntentDigest, isCurrentSimulatorSupportSource, isValidSimulatorImplementationWait, simulatorSupportReservesImplementation, SIMULATOR_SUPPORT_LEASE_MS, SIMULATOR_SUPPORT_SOURCE_SELECT, validateSimulatorSupportPath, type SimulatorSupportClaim } from "./simulator-support-policy";
import type { GitDeploymentProof } from "@/lib/deployments/wait-for-git-deployment";
import { parseSimulatorOfferingManifest } from "../../../scripts/automation/manage-simulator-offerings";
import { getSafeCustomerBookingUrl } from "@/lib/email/customer-booking-url";
import { z } from "zod";
import { collectSimulatorSupportResearch, type SimulatorResearchDependencies, type SimulatorResearchResult } from "./simulator-support-research";
export { summarizeSimulatorSupportPublicHtml } from "./simulator-support-research";
import { evaluateSimulatorSupportProgress } from "./simulator-support-progress";
import { assertSimulatorInteractiveFallback, assertSimulatorResearchFallbackBeforeRetry, getSimulatorResearchGuide, getSimulatorResearchRetryGuide, getSimulatorResearchObservationFingerprint, getSimulatorResearchImplementationVersion, readSettledSimulatorPublicCheckpoint, readSimulatorResearchState, selectSimulatorResearchTarget, mergeSimulatorResearchBlockedRoutes, readSimulatorResearchFailureMemory, currentSimulatorResearchBlockedRoutes, type SimulatorResearchBlockedRoute, type SimulatorResearchSource, type SimulatorResearchState } from "./simulator-support-research-policy";
import { classifySimulatorSupportFailure, type SimulatorSupportFailure } from "./simulator-support-failure";
import { validateSimulatorEngineeringAuthority } from "./simulator-support-incidents";
import { readSimulatorEngineeringVerificationState, selectSimulatorEngineeringDuration } from "./simulator-support-engineering-verification-policy";
import { getSimulatorPostRepairResearchBoundary, isProtectedSimulatorResearchDenial, selectRecoveredSimulatorResearchRoutes } from "./simulator-support-research-recovery";
import { buildSimulatorResearchConfigurationCandidate } from "./simulator-research-configuration-candidate";
import { collectInteractiveSimulatorResearch, INTERACTIVE_BROWSER_DURATION_MS } from "./simulator-interactive-browser";

type Owner = { assignmentRef: string; ownerThreadId: string; token: string; revision: number };
const acquiredResearchFailureCodes = new Set([
  "SIMULATOR_RESEARCH_PROVIDER_BUSY", "SIMULATOR_RESEARCH_NETWORK_FAILED", "SIMULATOR_RESEARCH_DEADLINE",
]);

async function readPriorFailedResearchRoutes(tx: Pick<Prisma.TransactionClient, "automationRun">, offeringId: string, fingerprint: string, now: Date,
  postRepairResearchBoundary?: Date | null) {
  const where = { promptVersion: "course-support-course-dispatch-v1", status: "COMPLETED" as const,
    outcome: { in: ["simulator_retryable_failed", "simulator_research_failed", "simulator_source_withdrawn", "simulator_source_changed"] },
    AND: [{ audit: { path: ["target", "offeringId"], equals: offeringId } }, { OR: [
      { audit: { path: ["simulatorClaim", "sourceFingerprint"], equals: fingerprint } },
      { audit: { path: ["simulatorResearchPriorFailures", "sourceFingerprint"], equals: fingerprint } },
      { audit: { path: ["simulatorResearch", "history"], array_contains: [{ sourceFingerprint: fingerprint }] } },
    ] }] };
  const latest = await tx.automationRun.findFirst({ where, orderBy: [{ completedAt: "desc" }, { id: "desc" }], select: { audit: true } });
  const memory = latest ? readSimulatorResearchFailureMemory((latest.audit as Record<string, unknown>).simulatorResearchPriorFailures) : undefined;
  // Reconcile actual recent observations before inherited memory. This also enriches
  // legacy checkpoints only from their matching owned, current-source history.
  const previous = await tx.automationRun.findMany({ where,
    orderBy: [{ completedAt: "desc" }, { id: "desc" }], take: 64, select: { audit: true } });
  if (memory?.sourceFingerprint !== fingerprint && previous.length === 64) throw new Error("Simulator research legacy history reached its bounded import limit.");
  const routes = previous.flatMap(run => {
    const audit = run.audit as Record<string, unknown>;
    const research = readSimulatorResearchState(audit.simulatorResearch, fingerprint);
    const claim = audit.simulatorClaim as SimulatorSupportClaim | undefined;
    return [...research.history].reverse().filter(entry => getSimulatorResearchObservationFingerprint(entry, research, claim?.originalSourceFingerprint) === fingerprint &&
      (entry.outcome === "HARD_FAILED" || [401, 403, 404].includes(entry.httpStatus) ||
      (entry.publicReadEvidence?.accessControls.length ?? 0) > 0 ||
      entry.outcome === "READ" && entry.httpStatus >= 200 && entry.httpStatus < 300 && entry.rendered))
      .map(entry => ({ url: entry.requestedUrl, rendered: entry.rendered, httpStatus: entry.httpStatus,
        observedAt: entry.observedAt, ...(entry.requestId ? { requestId: entry.requestId } : {}),
        ...(entry.failure ? { failure: entry.failure } : {}),
        ...(entry.researchImplementationVersion ? { researchImplementationVersion: entry.researchImplementationVersion } : {}),
        ...(entry.renderWarning ? { renderWarning: entry.renderWarning } : {}), ...(entry.configurationDiagnostic ? { configurationDiagnostic: entry.configurationDiagnostic } : {}),
        ...(entry.bodyLimitDiagnostics ? { bodyLimitDiagnostics: entry.bodyLimitDiagnostics } : {}),
        ...(entry.bodyLimitDiagnosticsTruncated ? { bodyLimitDiagnosticsTruncated: true as const } : {}),
        ...(entry.blockedResourceDiagnostics ? { blockedResourceDiagnostics: entry.blockedResourceDiagnostics } : {}),
        ...(entry.blockedResourceDiagnosticsTruncated ? { blockedResourceDiagnosticsTruncated: true as const } : {}),
        ...(entry.failedReadDiagnostics ? { failedReadDiagnostics: entry.failedReadDiagnostics } : {}),
        ...(entry.outcome === "READ" ? {
          outcome: "READ" as const,
          ...(entry.publicReadEvidence ? { accessControlsObserved: entry.publicReadEvidence.accessControlsObserved,
            accessControls: entry.publicReadEvidence.accessControls,
            ...(entry.publicReadEvidence.renderComplete !== undefined ? { renderComplete: entry.publicReadEvidence.renderComplete } : {}) } : {}),
        } : {}) }));
  });
  const inherited = memory?.sourceFingerprint === fingerprint ? memory.routes : [];
  const recovered = selectRecoveredSimulatorResearchRoutes({ actualRoutes: routes, inheritedRoutes: inherited, now, postRepairResearchBoundary });
  const key = (route: SimulatorResearchBlockedRoute) => `${new URL(route.url).href}:${route.rendered}`;
  const inheritedByKey = new Map(inherited.map(route => [key(route), route]));
  const sameDiagnostic = (actual: SimulatorResearchBlockedRoute, copied: SimulatorResearchBlockedRoute) =>
    actual.httpStatus === copied.httpStatus && JSON.stringify(actual.failure) === JSON.stringify(copied.failure) &&
    actual.researchImplementationVersion === copied.researchImplementationVersion && actual.renderWarning === copied.renderWarning &&
    JSON.stringify(actual.configurationDiagnostic) === JSON.stringify(copied.configurationDiagnostic);
  const denial = (route: SimulatorResearchBlockedRoute) => Boolean(route.failure || route.httpStatus === 0 ||
    [401, 403, 404].includes(route.httpStatus) || (route.accessControls?.length ?? 0) > 0);
  const actualByKey = new Map<string, SimulatorResearchBlockedRoute>();
  for (const route of routes) {
    const previous = actualByKey.get(key(route));
    if (!previous || !isProtectedSimulatorResearchDenial(previous) && isProtectedSimulatorResearchDenial(route) ||
      !denial(previous) && denial(route)) actualByKey.set(key(route), route);
  }
  for (const [routeKey, positive] of recovered) actualByKey.set(routeKey, positive);
  const actual = mergeSimulatorResearchBlockedRoutes([...actualByKey.values()]);
  const provenComplete = (route: SimulatorResearchBlockedRoute) => route.outcome === "READ" && route.httpStatus >= 200 && route.httpStatus < 300 &&
    !route.failure && !route.renderWarning && route.accessControlsObserved === true && route.accessControls?.length === 0 &&
    route.renderComplete === true && Boolean(route.requestId) && Boolean(route.observedAt) && Date.parse(route.observedAt!) <= now.getTime();
  const reconciled = actual.map(route => {
    if (recovered.has(key(route))) return route;
    const copied = inheritedByKey.get(key(route));
    if (!copied) return route;
    if (isProtectedSimulatorResearchDenial(copied)) return copied;
    if (isProtectedSimulatorResearchDenial(route) || denial(route)) return route;
    if (denial(copied)) return copied;
    if (copied.observedAt && (!route.observedAt || Date.parse(route.observedAt) < Date.parse(copied.observedAt))) return copied;
    if (sameDiagnostic(route, copied)) return route;
    // A copied legacy checkpoint has no clock. Only its exact original diagnostic
    // can supply missing cooldown evidence; conflicting incomplete evidence stays fenced.
    if (!copied.observedAt) return copied;
    return route;
  });
  return mergeSimulatorResearchBlockedRoutes([...reconciled, ...inherited])
    .filter(route => {
      // Recovery authorizes investigation of this exact URL/mode only. Keeping
      // a legacy partial in active denial memory would fence it again because
      // that original receipt has no warning/version. Its audit stays intact.
      if (recovered.has(key(route))) return false;
      if (!provenComplete(route)) return true;
      const copied = inheritedByKey.get(key(route));
      return Boolean(copied && (denial(copied) || copied.httpStatus < 200 || copied.httpStatus >= 300));
    });
}

async function withTransition<T>(operation: (tx: Prisma.TransactionClient, now: Date) => Promise<T>) {
  return retryCourseSupportWriterAdmission((timeout) => runWithCourseSupportWriterTransitionLease(writerLease => withCourseSupportWriteConflictRetry(() => prisma.$transaction(async tx => {
    assertCourseSupportWriterTransactionStart(writerLease);
    const [clock] = await tx.$queryRaw<Array<{ now: Date }>>(Prisma.sql`SELECT clock_timestamp() AS "now"`);
    if (!(clock?.now instanceof Date)) throw new Error("Simulator support database time is unavailable.");
    const result = await operation(tx, clock.now);
    assertCourseSupportWriterCommitHeadroom(writerLease);
    return result;
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, ...courseSupportWriterTransactionOptions(writerLease) })), { timeout }));
}

async function loadAssignment(tx: Prisma.TransactionClient, assignmentRef: string) {
  const dispatch = await import("./course-support-course-dispatch");
  const live = await dispatch.listLiveCourseSupportDispatchReservations(tx);
  const row = live.find(entry => entry.audit.assignmentRef === assignmentRef);
  if (!row || row.audit.target.mode !== "SIMULATOR" || !row.audit.target.offeringId) throw new Error("Simulator assignment is unavailable.");
  return row;
}

async function lockSource(tx: Prisma.TransactionClient, audit: CourseDispatchAudit, now: Date, allowSourceChange = false) {
  const refs = audit.target.searchRefs;
  if (!audit.target.engineeringAuthority) await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "TeeSearch" WHERE "id" IN (${Prisma.join(refs.map(ref => ref.id))}) ORDER BY "id" FOR UPDATE`);
  await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "CourseOffering" WHERE "id" = ${audit.target.offeringId!} FOR UPDATE`);
  await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "SimulatorSupportIncident" WHERE "id" = ${audit.target.incidentId} FOR UPDATE`);
  const offering = await tx.courseOffering.findUnique({ where: { id: audit.target.offeringId }, include: { course: { select: { name: true, address: true, website: true, timeZone: true, googlePlaceId: true, latitude: true, longitude: true } } } });
  const incident = await tx.simulatorSupportIncident.findUnique({ where: { id: audit.target.incidentId } });
  const searches = audit.target.engineeringAuthority ? [] : await tx.teeSearch.findMany({ where: { id: { in: refs.map(ref => ref.id) } }, select: SIMULATOR_SUPPORT_SOURCE_SELECT });
  if (!offering || offering.kind !== "SIMULATOR" || !offering.active || offering.publicAccessStatus === "NOT_PUBLIC" ||
      offering.courseId !== audit.target.courseId || !incident || incident.offeringId !== offering.id ||
      incident.status === "RESOLVED" || (!audit.target.engineeringAuthority && searches.length !== refs.length) || searches.some(search => {
        const ref = refs.find(entry => entry.id === search.id);
        return !ref || !isCurrentSimulatorSupportSource({ search, ref, offeringId: offering.id, trafficClass: audit.target.trafficClass, timeZone: offering.course.timeZone, now });
      })) throw new Error("Simulator source demand changed; preserve ownership and stop.");
  if (audit.target.engineeringAuthority) await validateSimulatorEngineeringAuthority(tx, audit.target.engineeringAuthority, audit.target, now);
  const activeSources = audit.target.engineeringAuthority ? await tx.teeSearch.findMany({ where: {
    mode: "SIMULATOR", status: "ACTIVE", preferences: { some: { offeringId: offering.id } },
    OR: [{ trafficClass: { notIn: ["TEST", "AUTOMATION"] } }, { syntheticMultiCycle: true }],
  }, select: SIMULATOR_SUPPORT_SOURCE_SELECT, take: 1024 }) : searches;
  if (activeSources.length === 1024) throw new Error("Simulator active verification targets reached their bounded read limit.");
  const verificationTargets = activeSources.filter(search => isCurrentSimulatorSupportSource({ search,
    ref: { id: search.id, alertGeneration: search.alertGeneration, scheduleVersion: search.scheduleVersion, intentDigest: createSimulatorSupportIntentDigest(search) },
    offeringId: offering.id, trafficClass: ["TEST", "AUTOMATION"].includes(search.trafficClass) ? "SYNTHETIC" : "REAL", timeZone: offering.course.timeZone, now }));
  const fingerprint = getSimulatorOfferingSourceFingerprint(offering);
  if (!allowSourceChange && fingerprint !== (audit.simulatorClaim?.sourceFingerprint ?? audit.target.offeringSourceFingerprint)) throw new Error("Simulator offering source changed; an explicit owner adoption is required.");
  return { offering, incident, searches, verificationTargets, fingerprint };
}

async function loadOwned(tx: Prisma.TransactionClient, input: Owner, now: Date, allowSourceChange = false, allowExpired = false) {
  const row = await loadAssignment(tx, input.assignmentRef);
  const claim = row.audit.simulatorClaim;
  if (row.audit.state !== "CONSUMED" || row.audit.childThreadId !== input.ownerThreadId || !claim ||
      claim.token !== input.token || claim.revision !== input.revision || (!allowExpired && new Date(claim.leaseExpiresAt) <= now)) throw new Error("Simulator support owner, revision or lease is stale.");
  const source = await lockSource(tx, row.audit, now, allowSourceChange);
  if (claim.phase === "WAITING_IMPLEMENTATION" && (source.fingerprint !== claim.sourceFingerprint ||
      source.offering.monitoringRevision !== claim.offeringRevision)) throw new Error("Simulator source demand changed; preserve ownership and stop.");
  return { ...row, claim, source };
}

export type SimulatorEngineeringVerificationContext = {
  tx: Prisma.TransactionClient;
  now: Date;
  runId: string;
  audit: CourseDispatchAudit;
  claim: SimulatorSupportClaim;
  offering: Awaited<ReturnType<typeof lockSource>>["offering"];
  timeZone: string;
  customerDemandPresent: boolean;
  save: (auditChanges: Record<string, unknown>) => ReturnType<typeof saveClaim>;
};

/** Authenticated deployed verification derives the original native owner from durable authority. */
export function withSimulatorEngineeringVerificationTransition<T>(input: Omit<Owner, "ownerThreadId"> & { runtimeVersion: string; allowCustomerDemandSettlement?: true },
  operation: (context: SimulatorEngineeringVerificationContext) => Promise<T>) {
  return withTransition(async (tx, now) => {
    const assignment = await loadAssignment(tx, input.assignmentRef);
    if (!assignment.audit.childThreadId) throw new Error("Simulator engineering verification lacks its original native owner.");
    const row = await loadOwned(tx, { ...input, ownerThreadId: assignment.audit.childThreadId }, now);
    if (!row.audit.target.engineeringAuthority || row.audit.target.trafficClass !== "SYNTHETIC") throw new Error("Simulator engineering verification requires durable engineering incident authority.");
    const customerDemandPresent = row.source.verificationTargets.some(search => !["TEST", "AUTOMATION"].includes(search.trafficClass));
    const pending = readSimulatorEngineeringVerificationState((row.audit as CourseDispatchAudit & { simulatorEngineeringVerification?: unknown }).simulatorEngineeringVerification)?.inFlight;
    if (customerDemandPresent && (!input.allowCustomerDemandSettlement || !pending)) throw new Error("SIMULATOR_ENGINEERING_CUSTOMER_CHECK_REQUIRED");
    if (row.claim.phase !== "VERIFYING" || !row.claim.releaseSha || !row.claim.deployment || row.claim.releaseSha !== input.runtimeVersion ||
        (row.audit as CourseDispatchAudit & { simulatorRepairPending?: unknown }).simulatorRepairPending) throw new Error("Simulator engineering verification requires the exact deployed owner release.");
    assertSimulatorSupportDeployment(row.claim.deployment, row.claim.releaseSha, now);
    return operation({ tx, now, runId: row.runId, audit: row.audit, claim: row.claim, offering: row.source.offering,
      timeZone: row.source.offering.course.timeZone, customerDemandPresent, save: changes => saveClaim(tx, row, now, {}, undefined, changes) });
  });
}

/** Read-only continuation evidence under the caller's writer transition lease. */
export async function readSimulatorSupportContinuationContext(tx: Prisma.TransactionClient, audit: CourseDispatchAudit, now: Date) {
  if (audit.state !== "CONSUMED" || audit.target.mode !== "SIMULATOR" || !audit.simulatorClaim) throw new Error("Simulator continuation requires the original consumed native claim.");
  const source = await lockSource(tx, audit, now);
  const research = readSimulatorResearchState(audit.simulatorResearch, audit.simulatorClaim.sourceFingerprint);
  if (research.sourceFingerprint !== source.fingerprint) throw new Error("Simulator research navigation belongs to an older source; adopt the reviewed source before research.");
  const last = research.history.at(-1);
  const pending = research.inFlight;
  const claim = audit.simulatorClaim;
  const fullRepair = readSimulatorFullRepair(audit.target.fullRepair);
  const currentFullRepair = fullRepair && claim.phase === "CLAIMED" ? await currentSimulatorFullRepair(tx, {
    courseId: source.offering.courseId, offeringId: source.offering.id, incidentId: source.incident.id,
    offeringSourceFingerprint: source.fingerprint }, now) : null;
  const fullRepairInvestigation = Boolean(currentFullRepair && JSON.stringify(currentFullRepair) === JSON.stringify(fullRepair));
  const implementationWaiting = isValidSimulatorImplementationWait(claim);
  if (implementationWaiting && source.offering.monitoringRevision !== claim.offeringRevision)
    throw new Error("Simulator source demand changed; preserve ownership and stop.");
  const implementationCapacityBusy = implementationWaiting && await simulatorImplementationCapacityBusy(tx, audit.assignmentRef);
  const postRepairResearchBoundary = getSimulatorPostRepairResearchBoundary({ claim, baseSha: audit.baseSha,
    sourceFingerprint: source.fingerprint, now });
  const ownedWork = implementationWaiting || fullRepairInvestigation ||
    ["IMPLEMENTING", "VERIFYING"].includes(claim.phase) && (claim.plannedPaths.length > 0 || claim.releaseSha !== null);
  const expiredPending = pending && new Date(pending.expiresAt) <= now;
  const expiredOwnedStage = ownedWork && new Date(claim.leaseExpiresAt) <= now && (!pending || expiredPending);
  const settledFailure = !ownedWork && !pending && Boolean(last?.failure && ["HARD_FAILED", "NETWORK_FAILED", "CAPACITY_BUSY"].includes(last.outcome)) &&
    last?.requestId !== research.lastRecoveredFailureRequestId;
  const settledPublic = audit.simulatorClaim.phase === "CLAIMED" && !audit.simulatorClaim.plannedPaths.length &&
    !audit.simulatorClaim.releaseSha && new Date(audit.simulatorClaim.leaseExpiresAt) <= now
    ? readSettledSimulatorPublicCheckpoint(research, now) : null;
  const failure: SimulatorSupportFailure = { stage: "PUBLIC_READ", category: "UNKNOWN", code: "RESEARCH_RESERVATION_INTERRUPTED" };
  const routeState: SimulatorResearchState = expiredPending ? { ...research, inFlight: null, history: [...research.history, {
    source: pending.source, requestedUrl: pending.url, sourceUrl: pending.url, observedAt: now.toISOString(),
    httpStatus: 0, rendered: pending.rendered, outcome: "HARD_FAILED", requestId: pending.requestId, failure,
  }] } : research;
  const checkpoint = !implementationCapacityBusy && (expiredOwnedStage || settledFailure || expiredPending || settledPublic) ? {
    kind: expiredOwnedStage ? "EXPIRED_OWNED_STAGE" as const : settledFailure ? "SETTLED_FAILURE" as const : expiredPending ? "EXPIRED_UNFINISHED_READ" as const : "EXPIRED_SETTLED_PUBLIC_READ" as const,
    observedAt: expiredOwnedStage ? claim.claimedAt : settledFailure ? last!.observedAt : expiredPending ? pending!.expiresAt : settledPublic!.observedAt,
    readCount: research.readCount,
    requestId: expiredOwnedStage ? pending?.requestId ?? null : settledFailure ? last!.requestId! : expiredPending ? pending!.requestId : settledPublic!.requestId,
    failure: expiredOwnedStage ? null : settledFailure ? last!.failure! : null,
    claimLeaseExpired: new Date(audit.simulatorClaim.leaseExpiresAt) <= now,
    researchOnlyClaim: audit.simulatorClaim.phase === "CLAIMED" && !audit.simulatorClaim.plannedPaths.length && !audit.simulatorClaim.releaseSha,
    ...(expiredOwnedStage ? { ownedStage: {
      phase: claim.phase as "CLAIMED" | "WAITING_IMPLEMENTATION" | "IMPLEMENTING" | "VERIFYING", claimedAt: claim.claimedAt,
      plannedPaths: claim.plannedPaths, releaseSha: claim.releaseSha, deployment: claim.deployment,
      recheckQueuedAt: claim.recheckQueuedAt, verificationCycle: claim.verificationCycle,
      sourceFingerprint: claim.sourceFingerprint, originalSourceFingerprint: claim.originalSourceFingerprint,
      offeringRevision: claim.offeringRevision, branch: claim.branch,
      ...(implementationWaiting ? { pendingImplementation: claim.pendingImplementation, leaseExpiresAt: claim.leaseExpiresAt } : {}),
      ...(fullRepairInvestigation ? { fullRepair: fullRepair!, leaseExpiresAt: claim.leaseExpiresAt } : {}),
    } } : {}),
    ...(settledPublic ? { publicReadEvidence: settledPublic.publicReadEvidence } : {}),
    allowedResearchRouteCount: implementationWaiting ? 0 : getSimulatorResearchGuide({ state: routeState,
      officialUrl: source.offering.course.website ?? source.offering.evidenceUrl,
      bookingUrl: source.offering.bookingUrl, evidenceUrl: source.offering.evidenceUrl, now, postRepairResearchBoundary,
      priorFailedRoutes: currentSimulatorResearchBlockedRoutes(await readPriorFailedResearchRoutes(tx, source.offering.id, source.fingerprint, now,
        postRepairResearchBoundary), now, postRepairResearchBoundary),
    }).suggestedReads.length,
  } : null;
  return { currentSource: true as const, currentClaimRevision: audit.simulatorClaim.revision, implementationWaiting, implementationCapacityBusy,
    leaseValid: new Date(audit.simulatorClaim.leaseExpiresAt) > now,
    providerReadInFlight: Boolean(pending && !expiredPending), checkpoint,
    settledOwnedResearchFailure: !pending && last?.failure && last.outcome === "HARD_FAILED" &&
      last.requestId !== research.lastRecoveredFailureRequestId ? last.requestId : undefined };
}

async function saveClaim(tx: Prisma.TransactionClient, row: { runId: string; audit: CourseDispatchAudit; claim: SimulatorSupportClaim }, now: Date, changes: Partial<SimulatorSupportClaim> = {}, research?: SimulatorResearchState, auditChanges?: Record<string, unknown>) {
  const claim: SimulatorSupportClaim = { ...row.claim, ...changes, revision: row.claim.revision + 1, leaseExpiresAt: new Date(now.getTime() + SIMULATOR_SUPPORT_LEASE_MS).toISOString() };
  await tx.automationRun.update({ where: { id: row.runId }, data: { audit: { ...row.audit, simulatorClaim: claim, ...(research ? { simulatorResearch: research } : {}), ...auditChanges } as unknown as Prisma.InputJsonValue } });
  return { assignmentRef: row.audit.assignmentRef, token: claim.token, revision: claim.revision, phase: claim.phase, leaseExpiresAt: claim.leaseExpiresAt };
}

async function queueOwnedSourceRechecks(tx: Prisma.TransactionClient, row: Awaited<ReturnType<typeof loadOwned>>, now: Date, stage: string) {
  for (const search of row.source.searches) {
    const key = `simulator-remediated:${row.runId}:${row.claim.sourceFingerprint.slice(0, 20)}:${row.claim.releaseSha ?? "unreleased"}:${stage}`;
    if (search.remediationDispatchKey === key) continue;
    const busy = search.checkStatus === "CHECKING" && search.checkLeaseExpiresAt && search.checkLeaseExpiresAt > now;
    await tx.teeSearch.update({ where: { id: search.id }, data: busy ? { recheckRequestedAt: now, remediationDispatchKey: key, remediationDispatchVersion: search.scheduleVersion } : {
      scheduleVersion: { increment: 1 }, checkStatus: "QUEUED", nextCheckAt: now, workflowRunId: null, checkLeaseToken: null, checkLeaseExpiresAt: null, recheckRequestedAt: null,
      remediationDispatchKey: key, remediationDispatchVersion: search.scheduleVersion + 1,
    } });
  }
}

export async function configureSimulatorSupportOffering(input: Owner & { manifest: unknown; apply: boolean; repair?: boolean;
  expectedFingerprint: string; expectedOfferingRevision: number }) {
  const manifest = structuredClone(input.manifest);
  const configure = (apply: boolean) => withTransition(async (tx, now) => {
    const rows = parseSimulatorOfferingManifest(manifest, { verificationClock: now });
    if (rows.length !== 1) throw new Error("Owned simulator configuration accepts exactly one offering.");
    const facts = rows[0];
    if (facts.publicAccessStatus !== "PUBLIC" || !facts.active ||
        [facts.website, facts.bookingUrl, facts.evidenceUrl].some(url => !getSafeCustomerBookingUrl(url))) throw new Error("Simulator configuration requires reviewed public rental evidence and safe public URLs.");
    selectSimulatorEngineeringDuration(facts.supportedDurationsMinutes);
    const row = await loadOwned(tx, input, now);
    if (row.claim.phase === "WAITING_IMPLEMENTATION") throw new Error("Simulator implementation is waiting; no source configuration is authorized.");
    if (row.audit.controlledRetryOf) throw new Error("Controlled simulator retries are research only.");
    const codeRepair = row.claim.releaseSha && row.claim.phase === "IMPLEMENTING" &&
      Boolean((row.audit as CourseDispatchAudit & { simulatorRepairPending?: unknown }).simulatorRepairPending);
    const metadataRepair = row.claim.releaseSha && row.claim.phase === "VERIFYING" && input.repair === true && !codeRepair;
    if ((row.claim.releaseSha && !codeRepair && !metadataRepair) || (input.repair && !metadataRepair)) {
      throw new Error("Simulator offering configuration is sealed until an original-owner repair is opened.");
    }
    const venue = await tx.course.findUniqueOrThrow({ where: { id: row.source.offering.courseId }, select: { googlePlaceId: true, website: true } });
    if (facts.googlePlaceId !== venue.googlePlaceId || row.source.fingerprint !== input.expectedFingerprint || row.source.offering.monitoringRevision !== input.expectedOfferingRevision ||
        new Date(facts.verifiedAt) > now || new Date(facts.verifiedAt) < new Date(Math.max(Date.parse(row.claim.claimedAt), now.getTime() - 30 * 60_000)) ||
        (row.source.offering.observationToken && row.source.offering.observationExpiresAt && row.source.offering.observationExpiresAt > now) ||
        (venue.website && new URL(facts.website).hostname !== new URL(venue.website).hostname)) throw new Error("Simulator configuration does not match the exact owned venue, source revision or official site.");
    if (!apply) return { mode: "dry-run" as const, offeringId: row.source.offering.id, expectedFingerprint: row.source.fingerprint, expectedOfferingRevision: row.source.offering.monitoringRevision, facts };
    if (metadataRepair && row.claim.plannedPaths.length && !simulatorSupportReservesImplementation(row.claim) &&
        await simulatorImplementationCapacityBusy(tx, input.assignmentRef)) throw new Error(SIMULATOR_IMPLEMENTATION_BUSY);
    const updated = await tx.courseOffering.update({ where: { id: row.source.offering.id }, data: {
      active: true, publicAccessStatus: "PUBLIC", bookingUrl: facts.bookingUrl, evidenceUrl: facts.evidenceUrl, verifiedAt: new Date(facts.verifiedAt),
      providerFamilyKey: facts.providerFamilyKey ?? null, providerMetadata: facts.providerMetadata ?? Prisma.DbNull,
      maxPartySize: facts.maxPartySize, supportedDurationsMinutes: facts.supportedDurationsMinutes, bookingWindowDaysAhead: facts.bookingWindowDaysAhead ?? null,
      monitoringState: "UNKNOWN", monitoringVerifiedAt: null, automationEligibility: "UNKNOWN", observationToken: null, observationExpiresAt: null, monitoringRevision: { increment: 1 },
    } });
    const priorAudit = row.audit as CourseDispatchAudit & { simulatorMetadataRepairHistory?: Array<Record<string, unknown>> };
    const history = priorAudit.simulatorMetadataRepairHistory ?? [];
    if (metadataRepair && (!Array.isArray(history) || history.length >= 8)) throw new Error("Simulator metadata repair history is exhausted.");
    const changes = metadataRepair ? { deployment: null, recheckQueuedAt: null, verificationCycle: 0 } : {};
    const auditChanges = metadataRepair ? { simulatorMetadataRepairHistory: [...history, {
      releaseSha: row.claim.releaseSha, sourceFingerprint: row.claim.sourceFingerprint,
      deployment: row.claim.deployment, recheckQueuedAt: row.claim.recheckQueuedAt,
      verificationCycle: row.claim.verificationCycle, configuredAt: now.toISOString(),
      replacementSourceFingerprint: getSimulatorOfferingSourceFingerprint(updated),
    }] } : undefined;
    return { mode: "applied" as const, ...await saveClaim(tx, row, now, changes, undefined, auditChanges),
      sourceFingerprint: getSimulatorOfferingSourceFingerprint(updated), offeringRevision: updated.monitoringRevision, adoptionRequired: true };
  });
  if (!input.apply) return configure(false);
  // Every owned mutation validates these same parsed facts in a separate
  // no-write transition, then reacquires all source/revision/lease guards.
  const reviewed = await configure(false);
  if (!reviewed.acquired) return reviewed;
  if (reviewed.value.mode !== "dry-run") throw new Error("Simulator configuration dry-run result is invalid.");
  const applied = await configure(true);
  return applied.acquired ? { ...applied, value: { ...applied.value, configurationDryRunVerified: true as const } } : applied;
}

export function readSimulatorSupportConfigurationCandidate(input: Owner) {
  return withTransition(async (tx, now) => {
    const row = await loadOwned(tx, input, now);
    const research = readSimulatorResearchState(row.audit.simulatorResearch, row.source.fingerprint);
    const candidate = buildSimulatorResearchConfigurationCandidate({ course: row.source.offering.course, research,
      sourceFingerprint: row.source.fingerprint, offeringRevision: row.source.offering.monitoringRevision, claimedAt: row.claim.claimedAt, now });
    if (!candidate) throw new Error("Fresh owned simulator configuration candidate is unavailable.");
    return candidate;
  });
}

export async function readSimulatorSupportSource(input: Owner & { source?: SimulatorResearchSource; linkIndex?: number; rendered?: boolean; interactiveChannel?: string }, dependencies: (SimulatorResearchDependencies & { interactive?: typeof collectInteractiveSimulatorResearch }) | typeof fetch = {}) {
  const before = await withTransition(async (tx, now) => {
    const row = await loadOwned(tx, input, now);
    if (row.claim.phase === "WAITING_IMPLEMENTATION") throw new Error("SIMULATOR_IMPLEMENTATION_WAITING");
    const state = readSimulatorResearchState(row.audit.simulatorResearch, row.source.fingerprint);
    if (state.sourceFingerprint !== row.source.fingerprint) throw new Error("Simulator research navigation belongs to an older source; adopt the reviewed source before research.");
    const postRepairResearchBoundary = getSimulatorPostRepairResearchBoundary({ claim: row.claim, baseSha: row.audit.baseSha,
      sourceFingerprint: row.source.fingerprint, now });
    const priorFailedRoutes = currentSimulatorResearchBlockedRoutes(await readPriorFailedResearchRoutes(tx, row.source.offering.id, row.source.fingerprint, now,
      postRepairResearchBoundary), now, postRepairResearchBoundary);
    const selected = selectSimulatorResearchTarget({ state, officialUrl: row.source.offering.course.website ?? row.source.offering.evidenceUrl,
      bookingUrl: row.source.offering.bookingUrl, evidenceUrl: row.source.offering.evidenceUrl, source: input.source, linkIndex: input.linkIndex, rendered: input.rendered ?? false, now, priorFailedRoutes, postRepairResearchBoundary });
    assertSimulatorInteractiveFallback(getSimulatorResearchGuide({ state,
      officialUrl: row.source.offering.course.website ?? row.source.offering.evidenceUrl,
      bookingUrl: row.source.offering.bookingUrl, evidenceUrl: row.source.offering.evidenceUrl,
      now, priorFailedRoutes, postRepairResearchBoundary }), Boolean(input.interactiveChannel));
    const requestId = randomUUID();
    const research: SimulatorResearchState = { ...state, readCount: state.readCount + 1, inFlight: { requestId, startedAt: now.toISOString(), expiresAt: new Date(now.getTime() + (input.interactiveChannel ? INTERACTIVE_BROWSER_DURATION_MS + 30_000 : 60_000)).toISOString(), ...selected } };
    const saved = await saveClaim(tx, row, now);
    await tx.automationRun.update({ where: { id: row.runId }, data: { audit: { ...row.audit,
      simulatorClaim: { ...row.claim, revision: saved.revision, leaseExpiresAt: saved.leaseExpiresAt }, simulatorResearch: research } as unknown as Prisma.InputJsonValue } });
    return { ...saved, ...selected, requestId, sourceFingerprint: row.source.fingerprint };
  });
  if (!before.acquired) return { acquired: false as const };
  let read: SimulatorResearchResult;
  let outcome: "READ" | "NETWORK_FAILED" | "CAPACITY_BUSY" = "READ";
  let failureCode: string | undefined;
  let knownFailure: SimulatorSupportFailure | undefined;
  try {
    read = input.interactiveChannel ? await (typeof dependencies === "function" ? collectInteractiveSimulatorResearch : dependencies.interactive ?? collectInteractiveSimulatorResearch)({ url: before.value.url, channel: input.interactiveChannel,
      assertOwned: async () => { const checked = await withTransition(async (tx, now) => {
        const row = await loadOwned(tx, { ...input, revision: before.value.revision }, now);
        const state = readSimulatorResearchState(row.audit.simulatorResearch, row.source.fingerprint);
        if (row.source.fingerprint !== before.value.sourceFingerprint || state.inFlight?.requestId !== before.value.requestId ||
            Date.parse(state.inFlight.expiresAt) <= now.getTime()) throw new Error("Interactive source authority changed.");
      }); if (!checked.acquired) throw new Error("Interactive source ownership check could not acquire the writer."); } }) : await collectSimulatorSupportResearch({ url: before.value.url, render: before.value.rendered }, typeof dependencies === "function" ? { fetch: dependencies } : dependencies);
  } catch (error) {
    // Only known research/network failures become observations. Programming and ownership failures remain hard errors.
    const message = error instanceof Error ? error.message : "";
    if (!acquiredResearchFailureCodes.has(message) && !(error instanceof Error && ["TimeoutError", "AbortError"].includes(error.name)) && !(error instanceof TypeError && /fetch failed/i.test(message))) {
      const failure = classifySimulatorSupportFailure(error, "PUBLIC_READ");
      const settled = await withTransition(async (tx, now) => {
        const row = await loadOwned(tx, { ...input, revision: before.value.revision }, now);
        if (row.source.fingerprint !== before.value.sourceFingerprint) throw new Error("Simulator source changed during the public read.");
        const state = readSimulatorResearchState(row.audit.simulatorResearch, row.source.fingerprint);
        if (state.inFlight?.requestId !== before.value.requestId) throw new Error("The original simulator source research reservation changed.");
        const research: SimulatorResearchState = { ...state, inFlight: null, history: [...state.history, {
          source: before.value.source, requestedUrl: before.value.url, sourceUrl: before.value.url,
          sourceFingerprint: before.value.sourceFingerprint,
          observedAt: now.toISOString(), httpStatus: 0, rendered: before.value.rendered, outcome: "HARD_FAILED",
          requestId: before.value.requestId, failure, researchImplementationVersion: getSimulatorResearchImplementationVersion(before.value.url),
        }] };
        const saved = await saveClaim(tx, row, now, {}, research);
        const researchOnly = !row.audit.target.fullRepair && row.claim.phase === "CLAIMED" && row.claim.plannedPaths.length === 0 &&
          !row.claim.releaseSha && !row.claim.deployment && !row.claim.recheckQueuedAt;
        // A failed read has no implementation to adopt. Closing this execution
        // fences its old token and lets the ordinary scheduler retry a different
        // allowed route without native-chat resurrection or extra provider I/O.
        const retryAt = researchOnly ? new Date(now.getTime() + 15 * 60_000) : null;
        if (retryAt) await tx.simulatorSupportIncident.update({ where: { id: row.source.incident.id }, data: { retryAt } });
        await tx.automationRun.update({ where: { id: row.runId }, data: {
          outcome: retryAt ? "simulator_research_failed" : "simulator_research_hard_failed",
          ...(retryAt ? { status: "COMPLETED", completedAt: now, audit: {
            ...row.audit, simulatorClaim: { ...row.claim, revision: saved.revision, leaseExpiresAt: saved.leaseExpiresAt }, simulatorResearch: research,
            simulatorFailureRecovery: { version: 1, requestId: before.value.requestId, failure, retryAt: retryAt.toISOString(), readsUsed: research.readCount },
          } as unknown as Prisma.InputJsonValue } : {}),
        } });
        return { ...saved, ...(retryAt ? { durableCloseoutRecorded: true as const, retryAt: retryAt.toISOString() } : {}) };
      });
      if (!settled.acquired) throw new Error("SIMULATOR_RESEARCH_FAILURE_CHECKPOINT_UNAVAILABLE");
      const stopped = new Error("SIMULATOR_RESEARCH_HARD_FAILED") as Error & { revision: number; failure: SimulatorSupportFailure; durableCloseoutRecorded?: true; retryAt?: string };
      stopped.revision = settled.value.revision;
      stopped.failure = failure;
      if ("durableCloseoutRecorded" in settled.value) {
        stopped.durableCloseoutRecorded = settled.value.durableCloseoutRecorded;
        stopped.retryAt = settled.value.retryAt;
      }
      throw stopped;
    }
    failureCode = acquiredResearchFailureCodes.has(message) ? message : "SIMULATOR_RESEARCH_NETWORK_FAILED";
    knownFailure = classifySimulatorSupportFailure(error, "PUBLIC_READ");
    outcome = failureCode === "SIMULATOR_RESEARCH_PROVIDER_BUSY" ? "CAPACITY_BUSY" : "NETWORK_FAILED";
    read = { requestedUrl: before.value.url, url: before.value.url, observedAt: new Date().toISOString(), httpStatus: 0,
      method: before.value.rendered ? "BROWSER" : "HTTP", text: "", links: [] };
  }
  return withTransition(async (tx, now) => {
    const row = await loadOwned(tx, { ...input, revision: before.value.revision }, now);
    if (row.source.fingerprint !== before.value.sourceFingerprint) throw new Error("Simulator source changed during the public read.");
    const state = readSimulatorResearchState(row.audit.simulatorResearch, row.source.fingerprint);
    if (state.inFlight?.requestId !== before.value.requestId) throw new Error("The original simulator source research reservation changed.");
    // The reservation and settlement both use the database clock. Local
    // collector clocks can lead it by milliseconds; never use that clock to
    // decide whether this owned, already-completed read happened in the future.
    // Preserve the collector timestamp as diagnostic provenance.
    const collectorObservedAt = read.observedAt;
    read = { ...read, observedAt: now.toISOString() };
    const usableDocument = read.httpStatus >= 200 && read.httpStatus < 300;
    let navigationLinks = read.links;
    const roleEvidence = new Map<string, string>();
    const venueEvidence = new Map<string, string>();
    if (usableDocument) {
      const isFresh = (observedAt: string) => {
        const timestamp = Date.parse(observedAt);
        return Number.isFinite(timestamp) && timestamp >= now.getTime() - 30 * 60_000 && timestamp <= now.getTime();
      };
      // A successful plain booking handoff may have no outgoing anchors while
      // its own scheduler still needs rendering. Preserve only that exact,
      // already-authorized target and its original evidence timestamp.
      const continuingBookingRole = state.bookingLinkRoles?.find(role => role.url === before.value.url && isFresh(role.observedAt));
      const continuingVenueRole = state.venueLinkRoles?.find(role => role.url === before.value.url && isFresh(role.observedAt));
      if (before.value.source === "link" && !before.value.rendered && read.accessControlsObserved === true &&
          !read.accessControls?.length && (continuingBookingRole || continuingVenueRole)) {
        navigationLinks = [...read.links.filter(url => url !== before.value.url).slice(0, 29), before.value.url];
        if (continuingVenueRole) venueEvidence.set(continuingVenueRole.url, continuingVenueRole.observedAt);
      }
      const linked = new Set(navigationLinks);
      for (const role of state.bookingLinkRoles ?? []) {
        if (linked.has(role.url) && isFresh(role.observedAt)) roleEvidence.set(role.url, role.observedAt);
      }
      if (isFresh(read.observedAt)) {
        for (const url of read.bookingLinks ?? []) {
          if (linked.has(url)) roleEvidence.set(url, read.observedAt);
        }
        for (const url of read.venueLinks ?? []) {
          if (linked.has(url) && !roleEvidence.has(url)) venueEvidence.set(url, read.observedAt);
        }
      }
    }
    const research = readSimulatorResearchState({ ...state, inFlight: null, links: usableDocument ? navigationLinks : state.links,
      bookingLinks: usableDocument ? [...roleEvidence.keys()] : state.bookingLinks,
      bookingLinkRoles: usableDocument ? [...roleEvidence].map(([url, observedAt]) => ({ url, observedAt })) : state.bookingLinkRoles,
      venueLinkRoles: usableDocument ? [...venueEvidence].filter(([url]) => !roleEvidence.has(url)).map(([url, observedAt]) => ({ url, observedAt })) : state.venueLinkRoles,
      linkBaseUrl: usableDocument ? read.url : state.linkBaseUrl,
      history: [...state.history, { source: before.value.source, requestedUrl: before.value.url, sourceUrl: read.url,
        sourceFingerprint: before.value.sourceFingerprint,
        observedAt: read.observedAt, collectorObservedAt, httpStatus: read.httpStatus, rendered: before.value.rendered, outcome,
        requestId: before.value.requestId, researchImplementationVersion: getSimulatorResearchImplementationVersion(before.value.url),
        ...(read.renderWarning ? { renderWarning: read.renderWarning } : {}),
        ...(read.configurationDiagnostic ? { configurationDiagnostic: read.configurationDiagnostic } : {}),
        ...(read.pageSurfaces ? { pageSurfaces: read.pageSurfaces } : {}),
        ...(read.renderActivation ? { renderActivation: read.renderActivation } : {}),
        ...(read.bodyLimitDiagnostics ? { bodyLimitDiagnostics: read.bodyLimitDiagnostics } : {}),
        ...(read.bodyLimitDiagnosticsTruncated ? { bodyLimitDiagnosticsTruncated: true as const } : {}),
        ...(read.blockedRequestDiagnostics ? { blockedRequestDiagnostics: read.blockedRequestDiagnostics } : {}),
        ...(read.blockedRequestDiagnosticsTruncated ? { blockedRequestDiagnosticsTruncated: true as const } : {}),
        ...(read.blockedResourceDiagnostics ? { blockedResourceDiagnostics: read.blockedResourceDiagnostics } : {}),
        ...(read.blockedResourceDiagnosticsTruncated ? { blockedResourceDiagnosticsTruncated: true as const } : {}),
        ...(read.publicConfiguration ? { publicConfiguration: read.publicConfiguration } : {}),
        ...(outcome === "READ" && read.accessControlsObserved === true ? { publicReadEvidence: {
          sourceFingerprint: row.source.fingerprint,
          accessControlsObserved: true as const, accessControls: read.accessControls ?? [], method: read.method,
          ...(read.renderComplete !== undefined ? { renderComplete: read.renderComplete } : {}),
        } } : {}),
        ...(knownFailure ? { failure: knownFailure } : {}) }] }, row.source.fingerprint);
    const saved = await saveClaim(tx, row, now);
    await tx.automationRun.update({ where: { id: row.runId }, data: { audit: { ...row.audit, simulatorClaim: { ...row.claim, revision: saved.revision, leaseExpiresAt: saved.leaseExpiresAt }, simulatorResearch: research } as unknown as Prisma.InputJsonValue } });
    const configurationCandidate = buildSimulatorResearchConfigurationCandidate({ course: row.source.offering.course, research,
      sourceFingerprint: row.source.fingerprint, offeringRevision: row.source.offering.monitoringRevision, claimedAt: row.claim.claimedAt, now });
    return { ...saved, publicSource: read, researchOutcome: outcome,
      sourceReadReceipt: { requestId: before.value.requestId, settledAt: read.observedAt, collectorObservedAt },
      ...(failureCode ? { failureCode } : {}),
      ...(configurationCandidate ? { configurationCandidate } : {}), readsRemaining: 6 - research.readCount };
  });
}

const simulatorDispositionSchema = z.object({
  reason: z.enum(["MEMBERS_ONLY", "NOT_SIMULATOR_RENTAL", "ACCOUNT_REQUIRED", "CAPTCHA_OR_QUEUE", "PHONE_ONLY"]),
  evidenceUrl: z.string().url().refine(value => Boolean(getSafeCustomerBookingUrl(value)), "Use a safe public evidence URL"),
  observedAt: z.string().datetime(), publicSignedOut: z.literal(true), summary: z.string().trim().min(20).max(2000),
}).strict();

export async function classifySimulatorSupportOffering(input: Owner & { evidence: unknown; apply: boolean }) {
  const evidence = simulatorDispositionSchema.parse(input.evidence);
  return withTransition(async (tx, now) => {
    const row = await loadOwned(tx, input, now);
    if (row.claim.phase === "WAITING_IMPLEMENTATION") throw new Error("Simulator implementation is waiting; no new disposition is authorized.");
    if (row.audit.controlledRetryOf) throw new Error("Controlled simulator retries are research only.");
    const observedAt = new Date(evidence.observedAt);
    const officialHosts = [row.source.offering.course.website, row.source.offering.bookingUrl, row.source.offering.evidenceUrl].filter((value): value is string => Boolean(value)).map(value => new URL(value).hostname);
    if (observedAt > now || observedAt < new Date(row.claim.claimedAt) || observedAt < new Date(now.getTime() - 30 * 60_000) ||
        !officialHosts.includes(new URL(evidence.evidenceUrl).hostname) ||
        (row.source.offering.observationToken && row.source.offering.observationExpiresAt && row.source.offering.observationExpiresAt > now)) throw new Error("Simulator disposition requires fresh exact official-source evidence and no live provider observation.");
    if (!input.apply) return { mode: "dry-run" as const, offeringId: row.source.offering.id, evidence };
    const identity = ["MEMBERS_ONLY", "NOT_SIMULATOR_RENTAL"].includes(evidence.reason);
    await tx.courseOffering.update({ where: { id: row.source.offering.id }, data: {
      ...(identity ? { publicAccessStatus: "NOT_PUBLIC" } : {}), automationEligibility: "BLOCKED", monitoringState: identity ? "FINAL_IDENTITY" : "FINAL_TECHNICAL",
      evidenceUrl: evidence.evidenceUrl, verifiedAt: observedAt, observationToken: null, observationExpiresAt: null, monitoringRevision: { increment: 1 },
    } });
    await tx.simulatorSupportIncident.update({ where: { id: row.source.incident.id }, data: { status: "RESOLVED", reason: evidence.reason, evidenceUrl: evidence.evidenceUrl, resolvedAt: now, retryAt: null } });
    await queueOwnedSourceRechecks(tx, row, now, "disposition");
    await tx.automationRun.update({ where: { id: row.runId }, data: { status: "COMPLETED", completedAt: now, outcome: "simulator_official_disposition", audit: { ...row.audit, simulatorDisposition: evidence } as unknown as Prisma.InputJsonValue } });
    return { mode: "applied" as const, outcome: "classification_only" as const, durableCloseoutRecorded: true, reason: evidence.reason };
  });
}

export async function claimSimulatorSupportAssignment(input: { assignmentRef: string; ownerThreadId: string; baseSha: string; branch: string }) {
  if (!/^[a-f0-9]{40}$/i.test(input.baseSha) || !input.branch || input.branch === "main") throw new Error("Simulator support requires a named task branch and exact main base.");
  return withTransition(async (tx, now) => {
    const row = await loadAssignment(tx, input.assignmentRef);
    if (row.audit.state !== "BOUND" || row.audit.childThreadId !== input.ownerThreadId || row.audit.baseSha !== input.baseSha) throw new Error("Simulator claim requires the exact bound native child and base.");
    const dispatch = await import("./course-support-course-dispatch");
    if (!dispatch.isCourseSupportLaunchAuthorityCurrent(row.audit, now)) throw new Error("Simulator launch authority expired before claim.");
    const source = await lockSource(tx, row.audit, now);
    if (row.audit.target.fullRepair) {
      const current = await currentSimulatorFullRepair(tx, { courseId: source.offering.courseId,
        offeringId: source.offering.id, incidentId: source.incident.id, offeringSourceFingerprint: source.fingerprint }, now);
      if (!current || JSON.stringify(current) !== JSON.stringify(readSimulatorFullRepair(row.audit.target.fullRepair)))
        throw new Error("The exact failed-learner simulator repair changed before claim.");
      if (await hasConsumedSimulatorFullRepair(tx, source.offering.id, current))
        throw new Error("Simulator full repair already has an original consumed owner.");
    }
    await assertNotDiscoveryPilotTarget(tx, { courseId: source.offering.courseId, offeringId: source.offering.id }, now);
    if (row.audit.target.engineeringAuthority && source.verificationTargets.some(search => !["TEST", "AUTOMATION"].includes(search.trafficClass))) throw new Error("SIMULATOR_ENGINEERING_CUSTOMER_CHECK_REQUIRED");
    if (source.incident.updatedAt.toISOString() !== row.audit.target.updatedAt || (source.incident.retryAt && source.incident.retryAt > now)) throw new Error("Simulator incident changed or is not due.");
    const latest = await tx.courseProbe.findFirst({ where: { offeringId: source.offering.id, teeSearchId: { in: row.audit.target.searchRefs.map(ref => ref.id) } }, orderBy: [{ observedAt: "desc" }, { id: "desc" }] });
    const summary = latest?.rawSummary as Record<string, unknown> | null;
    if (!row.audit.target.engineeringAuthority && (!latest || !["NEEDS_ADAPTER", "FETCH_FAILED"].includes(latest.outcome) || summary?.mode !== "SIMULATOR" || summary.sourceFingerprint !== source.fingerprint)) {
      // Learning failures have their own durable evidence. Require the server's
      // current source/demand handoff to this exact incident; a model checkpoint
      // or an old failed job cannot authorize an offering claim.
      const { currentDiscoveryEngineeringHandoff } = await import("@/lib/course-discovery/engineering-repair");
      const handoff = await currentDiscoveryEngineeringHandoff(tx, { courseId: source.offering.courseId, offeringId: source.offering.id }, now);
      if (!handoff || handoff.receipt.incidentId !== source.incident.id) throw new Error("Simulator claim requires a current offering-scoped failure probe.");
    }
    const live = await dispatch.listLiveCourseSupportDispatchReservations(tx);
    const batches = await tx.courseSupportBatch.findMany({ where: { status: { in: ["CLAIMED", "IMPLEMENTING", "VERIFYING"] } },
      select: { id: true, verificationRuntimeHold: true, incidents: { select: { courseId: true } } } });
    const capacityBatches = batches.filter(batch => !isCourseSupportVerificationRuntimeHeld(batch.verificationRuntimeHold));
    const occupied = new Set([...live.map(entry => entry.audit.target.courseId), ...capacityBatches.flatMap(batch => batch.incidents.length ? batch.incidents.map(entry => entry.courseId) : [batch.id])]);
    const heldCourseCollision = batches.some(batch => batch.verificationRuntimeHold != null &&
      batch.incidents.some(entry => entry.courseId === source.offering.courseId));
    if (capacityBatches.length + live.length > MAX_CONCURRENT_COURSE_SUPPORT_BATCHES || occupied.size > MAX_CONCURRENT_COURSE_SUPPORT_BATCHES ||
        heldCourseCollision || live.some(entry => entry.runId !== row.runId && entry.audit.target.offeringId === source.offering.id)) {
      throw new Error("Simulator support shared capacity or offering ownership changed.");
    }
    const claim: SimulatorSupportClaim = { token: randomUUID(), revision: 1, phase: "CLAIMED", claimedAt: now.toISOString(),
      leaseExpiresAt: new Date(now.getTime() + SIMULATOR_SUPPORT_LEASE_MS).toISOString(), sourceFingerprint: source.fingerprint, originalSourceFingerprint: source.fingerprint,
      offeringRevision: source.offering.monitoringRevision, plannedPaths: [], releaseSha: null, branch: input.branch, deployment: null, recheckQueuedAt: null, verificationCycle: 0 };
    const priorFailures = await readPriorFailedResearchRoutes(tx, source.offering.id, source.fingerprint, now);
    await tx.automationRun.update({ where: { id: row.runId }, data: { audit: { ...row.audit, state: "CONSUMED", consumedAt: now.toISOString(), simulatorClaim: claim,
      simulatorResearchPriorFailures: { version: 1, sourceFingerprint: source.fingerprint, routes: priorFailures },
    } as unknown as Prisma.InputJsonValue, outcome: "simulator_claimed" } });
    return { assignmentRef: input.assignmentRef, token: claim.token, revision: claim.revision, phase: claim.phase, leaseExpiresAt: claim.leaseExpiresAt,
      offeringId: source.offering.id, courseId: source.offering.courseId, engineeringOnly: row.audit.target.trafficClass === "SYNTHETIC", sourceFingerprint: source.fingerprint,
      ...(row.audit.controlledRetryOf ? { controlledRetry: "SPORTS_HAUS_RESEARCH_ONLY" as const,
        requestedSlot: { date: source.searches[0].date.toISOString().slice(0, 10),
          durationMinutes: source.searches[0].durationMinutes, offeringId: source.offering.id,
          timeZone: source.offering.course.timeZone } } : {}),
      supportAuthority: row.audit.target.engineeringAuthority ? "ENGINEERING_INCIDENT" as const : "ACTIVE_ALERT" as const,
      ...(row.audit.target.fullRepair ? { fullRepair: row.audit.target.fullRepair,
        fullRepairActions: ["INVESTIGATE_PUBLIC_SOURCE", "IMPLEMENT_REUSABLE_SUPPORT", "VERIFY_CURRENT_RUNTIME"] as const } : {}),
      venue: source.offering.course, evidenceUrl: source.offering.evidenceUrl, bookingUrl: source.offering.bookingUrl,
      providerFamilyKey: source.offering.providerFamilyKey, providerMetadata: source.offering.providerMetadata, supportedDurationsMinutes: source.offering.supportedDurationsMinutes,
      researchGuide: getSimulatorResearchGuide({ state: readSimulatorResearchState(undefined, source.fingerprint),
        officialUrl: source.offering.course.website ?? source.offering.evidenceUrl, bookingUrl: source.offering.bookingUrl, evidenceUrl: source.offering.evidenceUrl, now,
        priorFailedRoutes: currentSimulatorResearchBlockedRoutes(priorFailures, now) }) };
  });
}

export function heartbeatSimulatorSupport(input: Owner) {
  return withTransition(async (tx, now) => saveClaim(tx, await loadOwned(tx, input, now), now));
}

export function deferSimulatorSupportImplementation(input: Owner & { path: string }) {
  const path = validateSimulatorSupportPath(input.path);
  return withTransition(async (tx, now) => {
    const row = await loadOwned(tx, input, now);
    const research = readSimulatorResearchState(row.audit.simulatorResearch, row.claim.sourceFingerprint);
    if (row.audit.controlledRetryOf || !["CLAIMED", "WAITING_IMPLEMENTATION"].includes(row.claim.phase) ||
        row.claim.phase === "WAITING_IMPLEMENTATION" && row.claim.pendingImplementation?.path !== path || row.claim.plannedPaths.length || row.claim.releaseSha ||
        row.claim.deployment || row.claim.recheckQueuedAt || research.inFlight || row.claim.offeringRevision !== row.source.offering.monitoringRevision)
      throw new Error("Only an original ungranted implementation request may wait for capacity.");
    const pendingImplementation = row.claim.pendingImplementation ?? { version: 1 as const, path, requestedAt: now.toISOString(),
      sourceFingerprint: row.source.fingerprint, offeringRevision: row.source.offering.monitoringRevision };
    return { ...await saveClaim(tx, row, now, { phase: "WAITING_IMPLEMENTATION", pendingImplementation }), pendingImplementation };
  });
}

export function recoverSimulatorSupport(input: Owner) {
  return withTransition(async (tx, now) => {
    const row = await loadOwned(tx, input, now, true, true);
    const research = readSimulatorResearchState(row.audit.simulatorResearch, row.claim.sourceFingerprint);
    const last = research.history.at(-1);
    const failedRead = Boolean(last?.failure && ["HARD_FAILED", "NETWORK_FAILED", "CAPACITY_BUSY"].includes(last.outcome)) &&
      last?.requestId !== research.lastRecoveredFailureRequestId &&
      !research.inFlight && row.source.fingerprint === row.claim.sourceFingerprint;
    if (new Date(row.claim.leaseExpiresAt) > now && !failedRead) throw new Error("Recover is reserved for the same native owner after its lease expires.");
    const dispatch = await import("./course-support-course-dispatch");
    if (simulatorSupportReservesImplementation(row.claim) && await dispatch.hasSimulatorSupportImplementationOwnership(tx, input.assignmentRef)) throw new Error("Simulator implementation ownership conflicts during recovery.");
    const pending = research.inFlight;
    if (pending && new Date(pending.expiresAt) > now) throw new Error("The original simulator research request is still within its bounded interval.");
    const saved = await saveClaim(tx, row, now, {}, pending ? { ...research, inFlight: null, lastRecoveredFailureRequestId: pending.requestId, history: [...research.history, {
      source: pending.source, requestedUrl: pending.url, sourceUrl: pending.url, observedAt: now.toISOString(), httpStatus: 0, rendered: pending.rendered, outcome: "HARD_FAILED",
      sourceFingerprint: research.sourceFingerprint,
      requestId: pending.requestId, failure: { stage: "PUBLIC_READ", category: "UNKNOWN", code: "RESEARCH_RESERVATION_INTERRUPTED" },
    }] } : failedRead ? { ...research, lastRecoveredFailureRequestId: last?.requestId } : research);
    if (pending) await tx.automationRun.update({ where: { id: row.runId }, data: { outcome: "simulator_research_hard_failed" } });
    return saved;
  });
}

export function retireSimulatorSupport(input: Owner) {
  return withTransition(async (tx, now) => {
    const row = await loadAssignment(tx, input.assignmentRef);
    const claim = row.audit.simulatorClaim;
    if ((row.audit as CourseDispatchAudit & { simulatorEngineeringVerification?: { inFlight?: unknown } }).simulatorEngineeringVerification?.inFlight) throw new Error("Finish or reconcile the original engineering verification read before retiring ownership.");
    if (row.audit.state !== "CONSUMED" || row.audit.childThreadId !== input.ownerThreadId || !claim || claim.token !== input.token || claim.revision !== input.revision) throw new Error("Only the original native owner and exact token/revision may retire simulator ownership.");
    let invalid = false;
    try { await lockSource(tx, row.audit, now, true); } catch { invalid = true; }
    if (!invalid) throw new Error("Simulator retirement requires demand to be paused, edited, ended, removed or otherwise ineligible.");
    await tx.automationRun.update({ where: { id: row.runId }, data: { status: "COMPLETED", completedAt: now, outcome: "simulator_source_withdrawn" } });
    return { outcome: "source_withdrawn" as const, durableCloseoutRecorded: true, stopWorker: true };
  });
}

async function simulatorImplementationCapacityBusy(tx: Prisma.TransactionClient, assignmentRef: string) {
  const dispatch = await import("./course-support-course-dispatch");
  const batches = await tx.courseSupportBatch.findMany({ where: { status: { in: ["CLAIMED", "IMPLEMENTING", "VERIFYING"] } }, select: { status: true, summary: true } });
  return batches.some(batch => { const summary = batch.summary as Record<string, unknown> | null;
    return batch.status === "IMPLEMENTING" || (Array.isArray(summary?.plannedPaths) && summary.plannedPaths.length > 0) ||
      (summary?.remediationDirective as Record<string, unknown> | undefined)?.requiresImplementationPath === true;
  }) || await dispatch.hasSimulatorSupportImplementationOwnership(tx, assignmentRef);
}

export function claimSimulatorSupportPath(input: Owner & { path: string }) {
  const path = validateSimulatorSupportPath(input.path);
  return withTransition(async (tx, now) => {
    const row = await loadOwned(tx, input, now);
    if (row.audit.controlledRetryOf) throw new Error("Controlled simulator retries are research only.");
    if (row.claim.phase === "WAITING_IMPLEMENTATION" && row.claim.pendingImplementation?.path !== path)
      throw new Error("Resume only the original deferred simulator implementation request.");
    if (await simulatorImplementationCapacityBusy(tx, input.assignmentRef)) throw new Error(SIMULATOR_IMPLEMENTATION_BUSY);
    const previousAudit = row.audit as CourseDispatchAudit & { simulatorRepairPending?: Record<string, unknown> | null };
    if (previousAudit.simulatorRepairPending && previousAudit.simulatorRepairPending.releaseSha !== row.claim.releaseSha) {
      throw new Error("Original simulator repair release lineage changed.");
    }
    const repairPending = row.claim.releaseSha && !previousAudit.simulatorRepairPending ? {
      releaseSha: row.claim.releaseSha, deployment: row.claim.deployment,
      recheckQueuedAt: row.claim.recheckQueuedAt, verificationCycle: row.claim.verificationCycle,
      openedAt: now.toISOString(), plannedPathsBefore: row.claim.plannedPaths,
    } : previousAudit.simulatorRepairPending;
    return saveClaim(tx, row, now, { phase: "IMPLEMENTING", pendingImplementation: null, plannedPaths: [...new Set([...row.claim.plannedPaths, path])],
      ...(row.claim.releaseSha ? { deployment: null, recheckQueuedAt: null, verificationCycle: 0 } : {}) }, undefined,
    repairPending ? { simulatorRepairPending: repairPending } : undefined);
  });
}

export function adoptSimulatorSupportSource(input: Owner & { expectedFingerprint: string; expectedOfferingRevision: number }) {
  return withTransition(async (tx, now) => {
    const row = await loadOwned(tx, input, now, true);
    if (row.claim.phase === "WAITING_IMPLEMENTATION") throw new Error("Simulator implementation is waiting; preserve its original source.");
    if (row.source.fingerprint !== input.expectedFingerprint || row.source.offering.monitoringRevision !== input.expectedOfferingRevision ||
        row.source.offering.publicAccessStatus !== "PUBLIC" || !row.source.offering.evidenceUrl || !row.source.offering.verifiedAt) throw new Error("Simulator source adoption requires exact reviewed public rental evidence before deployed verification.");
    const research = readSimulatorResearchState(row.audit.simulatorResearch, row.claim.sourceFingerprint);
    if (research.inFlight) throw new Error("Finish the original simulator research request before source adoption.");
    const changed = row.source.fingerprint !== row.claim.sourceFingerprint;
    if (changed && row.claim.plannedPaths.length && !simulatorSupportReservesImplementation(row.claim) &&
        await simulatorImplementationCapacityBusy(tx, input.assignmentRef)) throw new Error(SIMULATOR_IMPLEMENTATION_BUSY);
    return saveClaim(tx, row, now, { sourceFingerprint: row.source.fingerprint, offeringRevision: row.source.offering.monitoringRevision,
      ...(changed ? { deployment: null, recheckQueuedAt: null, verificationCycle: 0 } : {}) },
      changed ? { ...research, sourceFingerprint: row.source.fingerprint,
        history: research.history.map(entry => { const observedSource = getSimulatorResearchObservationFingerprint(entry, research, row.claim.originalSourceFingerprint);
          return observedSource ? { ...entry, sourceFingerprint: observedSource } : entry; }),
        links: [], bookingLinks: [], bookingLinkRoles: [], venueLinkRoles: [], linkBaseUrl: null } : research);
  });
}

export function registerSimulatorSupportRelease(input: Owner & { releaseSha: string; branch: string; committedPaths: string[];
  trustedUpstreamSha: string; upstreamDescendantVerified: boolean; descendantVerified: boolean;
  priorReleaseDescendantVerified?: boolean }) {
  return withTransition(async (tx, now) => {
    const row = await loadOwned(tx, input, now);
    const priorSha = row.claim.releaseSha;
    if (!/^[a-f0-9]{40}$/i.test(input.releaseSha) || input.branch !== row.claim.branch) {
      throw new Error("Simulator support release provenance is invalid.");
    }
    if (priorSha === input.releaseSha && !(row.audit as CourseDispatchAudit & { simulatorRepairPending?: unknown }).simulatorRepairPending) return { assignmentRef: row.audit.assignmentRef, token: row.claim.token,
      revision: row.claim.revision, phase: row.claim.phase, leaseExpiresAt: row.claim.leaseExpiresAt };
    const metadataReuseKind = row.claim.plannedPaths.length === 0 && input.releaseSha === row.audit.baseSha ? "ORIGINAL_BASE" :
      row.claim.plannedPaths.length === 0 && input.releaseSha === input.trustedUpstreamSha ? "TRUSTED_UPSTREAM" :
      priorSha && input.releaseSha === input.trustedUpstreamSha ? "TRUSTED_UPSTREAM_OWNED_RELEASE" : null;
    if (row.claim.plannedPaths.length && !simulatorSupportReservesImplementation(row.claim)) {
      if (!metadataReuseKind) throw new Error("Claim an implementation path before registering a follow-up simulator release.");
      if (await simulatorImplementationCapacityBusy(tx, input.assignmentRef)) throw new Error(SIMULATOR_IMPLEMENTATION_BUSY);
    }
    const claimedRuntimePaths = input.committedPaths.filter(path => /^(src\/|scripts\/|prisma\/)/.test(path) && isRuntimeBearingCourseSupportPath(path));
    if (!/^[a-f0-9]{40}$/i.test(input.releaseSha) || !/^[a-f0-9]{40}$/i.test(input.trustedUpstreamSha) ||
        input.branch !== row.claim.branch || !input.upstreamDescendantVerified || !input.descendantVerified ||
        (priorSha && input.priorReleaseDescendantVerified !== true) ||
        input.committedPaths.some(path => !row.claim.plannedPaths.includes(validateSimulatorSupportPath(path))) ||
        (metadataReuseKind ? input.committedPaths.length !== 0 :
          row.claim.plannedPaths.length === 0 || input.releaseSha === row.audit.baseSha || input.releaseSha === input.trustedUpstreamSha ||
          input.committedPaths.length === 0 || claimedRuntimePaths.length === 0)) throw new Error("Simulator support release provenance is invalid.");
    const previousAudit = row.audit as CourseDispatchAudit & { simulatorReleaseProvenance?: Record<string, unknown>;
      simulatorReleaseHistory?: Array<Record<string, unknown>>; simulatorRepairPending?: Record<string, unknown> | null };
    if (previousAudit.simulatorRepairPending && (previousAudit.simulatorRepairPending.releaseSha !== priorSha ||
        input.releaseSha === priorSha)) throw new Error("Simulator repair requires a proven new release descendant.");
    const history = previousAudit.simulatorReleaseHistory ?? [];
    if (!Array.isArray(history) || history.length > 7 || history.some(entry => !entry || typeof entry !== "object" || Array.isArray(entry))) {
      throw new Error("Simulator release lineage history is unavailable or exhausted.");
    }
    const superseded = priorSha ? { releaseSha: priorSha,
      deployment: previousAudit.simulatorRepairPending?.deployment ?? row.claim.deployment,
      recheckQueuedAt: previousAudit.simulatorRepairPending?.recheckQueuedAt ?? row.claim.recheckQueuedAt,
      verificationCycle: previousAudit.simulatorRepairPending?.verificationCycle ?? row.claim.verificationCycle,
      provenance: previousAudit.simulatorReleaseProvenance ?? null,
      supersededAt: now.toISOString(), supersededBySha: input.releaseSha } : null;
    return saveClaim(tx, row, now, { phase: "VERIFYING", releaseSha: input.releaseSha,
      deployment: null, recheckQueuedAt: null, verificationCycle: 0 }, undefined, {
      ...(superseded ? { simulatorReleaseHistory: [...history, superseded] } : {}),
      ...(previousAudit.simulatorRepairPending ? { simulatorRepairPending: null } : {}),
      simulatorReleaseProvenance: { originalBaseSha: row.audit.baseSha, trustedUpstreamSha: input.trustedUpstreamSha,
        releaseSha: input.releaseSha, metadataOnlyReuse: Boolean(metadataReuseKind), metadataReuseKind, committedPaths: input.committedPaths,
        upstreamDescendantVerified: true, descendantVerified: true,
        ...(priorSha ? { priorReleaseSha: priorSha, priorReleaseDescendantVerified: true } : {}),
        recordedAt: now.toISOString() },
    });
  });
}

/** The normal planner can retire expired research executors without reviving a native chat. */
export async function reconcileExpiredSimulatorResearchExecutions(tx: Prisma.TransactionClient, now: Date,
  runs: Array<{ id: string; status: string; parsed: CourseDispatchAudit | null }>) {
  for (const run of runs) {
    const audit = run.parsed, claim = audit?.simulatorClaim;
    if (run.status !== "RUNNING" || !audit || audit.target.mode !== "SIMULATOR" || audit.state !== "CONSUMED" || !claim ||
        !["CLAIMED", "WAITING_IMPLEMENTATION"].includes(claim.phase) || claim.plannedPaths.length || claim.releaseSha || claim.deployment || claim.recheckQueuedAt ||
        new Date(claim.leaseExpiresAt) > now) continue;
    const state = readSimulatorResearchState(audit.simulatorResearch, claim.sourceFingerprint);
    if (state.inFlight && new Date(state.inFlight.expiresAt) > now) continue;
    let source: Awaited<ReturnType<typeof lockSource>> | undefined;
    let sourceWithdrawn = false;
    try { source = await lockSource(tx, audit, now, true); }
    catch (error) {
      if (!(error instanceof Error) || error.message !== "Simulator source demand changed; preserve ownership and stop.") throw error;
      sourceWithdrawn = true;
    }
    const pending = state.inFlight;
    const research: SimulatorResearchState = pending ? { ...state, inFlight: null, history: [...state.history, {
      source: pending.source, requestedUrl: pending.url, sourceUrl: pending.url, observedAt: now.toISOString(), httpStatus: 0,
      sourceFingerprint: state.sourceFingerprint,
      rendered: pending.rendered, outcome: "HARD_FAILED", requestId: pending.requestId,
      failure: { stage: "PUBLIC_READ", category: "UNKNOWN", code: "RESEARCH_RESERVATION_INTERRUPTED" },
    }] } : state;
    const repair = readSimulatorFullRepair(audit.target.fullRepair);
    const currentRepair = repair && source && claim.phase === "CLAIMED" ? await currentSimulatorFullRepair(tx, {
      courseId: source.offering.courseId, offeringId: source.offering.id, incidentId: source.incident.id,
      offeringSourceFingerprint: source.fingerprint }, now) : null;
    const repairCurrent = Boolean(repair && currentRepair && JSON.stringify(repair) === JSON.stringify(currentRepair));
    const sourceChanged = source && (source.fingerprint !== claim.sourceFingerprint ||
      Boolean(repair && claim.phase === "CLAIMED" && !repairCurrent) ||
      claim.phase === "WAITING_IMPLEMENTATION" && source.offering.monitoringRevision !== claim.offeringRevision);
    // A valid code dependency is not expired research. Cancellation/source drift
    // still releases this ungranted reservation without erasing its intent.
    if ((claim.phase === "WAITING_IMPLEMENTATION" || repairCurrent) && !sourceWithdrawn && !sourceChanged) continue;
    const {recordDispatchOwnerGap}=await import("./responder-progress-owner-gaps");
    await recordDispatchOwnerGap(tx,run.id,audit,new Date(claim.leaseExpiresAt),now);
    const retryAt = !sourceWithdrawn && !sourceChanged ? new Date(now.getTime() + 15 * 60_000) : null;
    if (retryAt) await tx.simulatorSupportIncident.update({ where: { id: source!.incident.id }, data: { retryAt } });
    const updated = { ...audit, simulatorResearch: readSimulatorResearchState(research, claim.sourceFingerprint),
      simulatorFailureRecovery: { version: 1, reason: sourceWithdrawn ? "SOURCE_WITHDRAWN" : sourceChanged ? "SOURCE_CHANGED" : "EXECUTOR_LEASE_EXPIRED",
        settledAt: now.toISOString(), retryAt: retryAt?.toISOString() ?? null, readsUsed: research.readCount },
    };
    await tx.automationRun.update({ where: { id: run.id }, data: { audit: updated as unknown as Prisma.InputJsonValue,
      status: "COMPLETED", completedAt: now, outcome: sourceWithdrawn ? "simulator_source_withdrawn" : sourceChanged ? "simulator_source_changed" : "simulator_research_failed" } });
    run.status = "COMPLETED";
    run.parsed = updated;
  }
}

/** Close only expired metadata-only verification with no customer or execution owner. */
export async function reconcileExpiredSimulatorMetadataVerification(tx: Prisma.TransactionClient, now: Date,
  runs: Array<{ id: string; status: string; parsed: CourseDispatchAudit | null }>) {
  let closed = 0;
  for (const run of runs) {
    const audit = run.parsed;
    const claim = audit?.simulatorClaim;
    if (run.status !== "RUNNING" || !audit || audit.state !== "CONSUMED" || audit.target.mode !== "SIMULATOR" ||
        audit.target.fullRepair || !claim || claim.phase !== "VERIFYING" ||
        !claim.releaseSha || !claim.deployment || claim.plannedPaths.length ||
        (!audit.target.engineeringAuthority && (audit.target.trafficClass !== "SYNTHETIC" || !claim.recheckQueuedAt ||
          audit.target.searchRefs.length !== 1 || Date.parse(claim.leaseExpiresAt) + 86400000 > now.getTime())) ||
        (audit.target.engineeringAuthority && claim.recheckQueuedAt) ||
        Date.parse(claim.leaseExpiresAt) + SIMULATOR_SUPPORT_LEASE_MS > now.getTime() ||
        audit.simulatorContinuation?.receipts.length) continue;
    const details = audit as CourseDispatchAudit & { simulatorEngineeringVerification?: unknown; simulatorRepairPending?: unknown };
    if (details.simulatorRepairPending) continue;
    const verification = readSimulatorEngineeringVerificationState(details.simulatorEngineeringVerification);
    if ((details.simulatorEngineeringVerification !== undefined && !verification) || verification?.inFlight) continue;
    if (readSimulatorResearchState(audit.simulatorResearch, claim.sourceFingerprint).inFlight) continue;
    try { assertSimulatorSupportDeployment(claim.deployment, claim.releaseSha, now); }
    catch { continue; }
    if (!audit.target.engineeringAuthority) {
      // A stopped synthetic search cannot finish a queued recheck. Retire
      // only its expired metadata-only ownership. Keep the incident open.
      const ref = audit.target.searchRefs[0];
      const offeringId = audit.target.offeringId;
      if (!offeringId || verification || details.simulatorEngineeringVerification !== undefined) continue;
      const ended = await tx.teeSearch.findFirst({where:{
        id:ref.id, mode:"SIMULATOR", trafficClass:{in:["TEST","AUTOMATION"]}, syntheticMultiCycle:true,
        status:{in:["COMPLETED","CANCELLED"]}, checkStatus:"STOPPED", checkLeaseToken:null,checkLeaseExpiresAt:null,
        preferences:{some:{offeringId}},
      },select:{id:true}});
      if (!ended) continue;
      const idle = await tx.courseOffering.findFirst({where:{id:offeringId,courseId:audit.target.courseId,
        kind:"SIMULATOR",observationToken:null,discoveryJobs:{none:{activeTargetKey:{not:null}}},
        simulatorSupportIncident:{id:audit.target.incidentId,status:"AUTO_INVESTIGATING",resolvedAt:null},
        preferences:{none:{teeSearch:{status:{in:["ACTIVE","PAUSED"]}}}},
      }});
      if (!idle || getSimulatorOfferingSourceFingerprint(idle)!==claim.sourceFingerprint) continue;
      const {recordDispatchOwnerGap}=await import("./responder-progress-owner-gaps");
      await recordDispatchOwnerGap(tx,run.id,audit,new Date(claim.leaseExpiresAt),now);
      const finished = await tx.automationRun.updateMany({where:{id:run.id,status:"RUNNING",completedAt:null,
        audit:{equals:audit as unknown as Prisma.InputJsonValue}},
        data:{status:"COMPLETED",completedAt:now,outcome:"simulator_source_withdrawn"}});
      if (finished.count===1) {run.status="COMPLETED";closed++;}
      continue;
    }
    let source: Awaited<ReturnType<typeof lockSource>>;
    try { source = await lockSource(tx, audit, now); }
    catch (error) {
      if (error instanceof Error && (error.message.startsWith("Simulator engineering authority") ||
          error.message.startsWith("Simulator source demand changed") ||
          error.message.startsWith("Simulator offering source changed"))) continue;
      throw error;
    }
    if (source.verificationTargets.length || source.incident.status !== "AUTO_INVESTIGATING") continue;

    const auditWithCloseout = {
      ...audit,
      simulatorVerificationCloseout: {
        version: 1, reason: "VERIFICATION_LEASE_EXPIRED", observedAt: now.toISOString(),
        claimRevision: claim.revision, originalLeaseExpiresAt: claim.leaseExpiresAt,
        monitoringVerified: false, customerAcceptance: false,
      },
    };
    const {recordDispatchOwnerGap}=await import("./responder-progress-owner-gaps");
    await recordDispatchOwnerGap(tx,run.id,audit,new Date(claim.leaseExpiresAt),now);
    const runUpdated = await tx.automationRun.updateMany({ where: {
      id: run.id, status: "RUNNING", completedAt: null,
      AND: [
        { audit: { path: ["simulatorClaim", "token"], equals: claim.token } },
        { audit: { path: ["simulatorClaim", "revision"], equals: claim.revision } },
      ],
    }, data: { status: "COMPLETED", completedAt: now, outcome: "simulator_verification_lease_expired",
      audit: auditWithCloseout as unknown as Prisma.InputJsonValue } });
    if (runUpdated.count !== 1) continue;
    const incidentUpdated = await tx.simulatorSupportIncident.updateMany({ where: {
      id: source.incident.id, status: "AUTO_INVESTIGATING", updatedAt: source.incident.updatedAt,
    }, data: { status: "NEEDS_HUMAN", retryAt: null } });
    if (incidentUpdated.count !== 1) throw new Error("Simulator incident changed during expired verification closeout.");
    run.status = "COMPLETED";
    run.parsed = auditWithCloseout;
    closed += 1;
  }
  return closed;
}

export function recordSimulatorSupportDeployment(input: Owner & { proof: GitDeploymentProof }) {
  return withTransition(async (tx, now) => {
    const row = await loadOwned(tx, input, now);
    if (!row.claim.releaseSha || row.claim.phase !== "VERIFYING" ||
        (row.audit as CourseDispatchAudit & { simulatorRepairPending?: unknown }).simulatorRepairPending) {
      throw new Error("Register the current owner release before verifying deployment.");
    }
    assertSimulatorSupportDeployment(input.proof, row.claim.releaseSha, now);
    return saveClaim(tx, row, now, { deployment: input.proof });
  });
}

async function loadSimulatorVerificationProgress(tx: Prisma.TransactionClient, row: Awaited<ReturnType<typeof loadOwned>>, now: Date) {
  if (row.audit.target.engineeringAuthority) {
    const value = (row.audit as CourseDispatchAudit & { simulatorEngineeringVerification?: unknown }).simulatorEngineeringVerification;
    const state = readSimulatorEngineeringVerificationState(value);
    if (value !== undefined && !state) throw new Error("Simulator engineering verification evidence is malformed; preserve ownership.");
    return evaluateSimulatorSupportProgress({ now, claim: row.claim, sourceFingerprint: row.source.fingerprint,
      offering: row.source.offering, owner: { leaseValid: true, demandCurrent: true, sourceCurrent: true }, probes: [], searches: [],
      engineeringVerification: state ?? null,
      customerDemandPresent: row.source.verificationTargets.some(search => !["TEST", "AUTOMATION"].includes(search.trafficClass)) });
  }
  const after = row.claim.recheckQueuedAt && row.claim.deployment ? new Date(Math.max(
    Date.parse(row.claim.recheckQueuedAt), Date.parse(row.claim.deployment.deployedAt), Date.parse(row.claim.claimedAt),
  )) : null;
  const probes = await tx.courseProbe.findMany({ where: { offeringId: row.source.offering.id, ...(after ? { observedAt: { gte: after } } : {}) },
      include: { automationRun: true }, orderBy: [{ observedAt: "desc" }, { id: "desc" }], take: 16 });
  const searches = await tx.teeSearch.findMany({ where: { id: { in: row.source.searches.map(search => search.id) } }, select: {
      id: true, status: true, checkStatus: true, checkLeaseToken: true, checkLeaseExpiresAt: true, lastCheckedAt: true, nextCheckAt: true,
    } });
  return evaluateSimulatorSupportProgress({ now, claim: row.claim, sourceFingerprint: row.source.fingerprint,
    offering: row.source.offering, owner: { leaseValid: true, demandCurrent: true, sourceCurrent: true }, probes, searches });
}

export function readSimulatorSupportProgress(input: Owner) {
  return withTransition(async (tx, now) => {
    const row = await loadOwned(tx, input, now);
    const progress = await loadSimulatorVerificationProgress(tx, row, now);
    const { qualifyingProbeIds: _privateProbeIds, ...publicProgress } = progress;
    void _privateProbeIds;
    const research = readSimulatorResearchState(row.audit.simulatorResearch, row.source.fingerprint);
    return { ...publicProgress, revision: row.claim.revision, leaseExpiresAt: row.claim.leaseExpiresAt,
      research: { readsUsed: research.readCount, inFlight: Boolean(research.inFlight) } };
  });
}

export function queueSimulatorSupportRechecks(input: Owner) {
  return withTransition(async (tx, now) => {
    const row = await loadOwned(tx, input, now);
    if (row.audit.target.engineeringAuthority) throw new Error("SIMULATOR_ENGINEERING_VERIFICATION_REQUIRED");
    if (!row.claim.deployment || !row.claim.releaseSha || row.claim.phase !== "VERIFYING" ||
        (row.audit as CourseDispatchAudit & { simulatorRepairPending?: unknown }).simulatorRepairPending) {
      throw new Error("Simulator rechecks require a verified exact production deployment.");
    }
    assertSimulatorSupportDeployment(row.claim.deployment, row.claim.releaseSha, now);
    let cycle = row.claim.verificationCycle;
    if (cycle === 1) {
      if (!(await loadSimulatorVerificationProgress(tx, row, now)).firstCheckReady) throw new Error("The second simulator verification check requires the first fresh successful observation and finished scheduled check.");
    }
    if (cycle < 2) { cycle += 1; await queueOwnedSourceRechecks(tx, row, now, `verification-${cycle}`); }
    return saveClaim(tx, row, now, { recheckQueuedAt: row.claim.recheckQueuedAt ?? now.toISOString(), verificationCycle: cycle });
  });
}

/** The original simulator worker returns its registered repair to the normal
 * learner. A live descendant is the execution runtime, never a new repair SHA. */
export function requestSimulatorLearningRecovery(input: Owner & {
  runtimeVersion: string; registeredRelease: string; preparedMethod?: unknown;
}) {
  const runtimeVersion = z.string().regex(/^[a-f0-9]{40}$/u).parse(input.runtimeVersion);
  return withTransition(async (tx, now) => {
    const row = await loadOwned(tx, input, now);
    await tx.$queryRaw`SELECT "id" FROM "Course" WHERE "id" = ${row.audit.target.courseId} FOR UPDATE`;
    const owned = await loadSimulatorRecoveryClaim(tx, row.runId, now);
    if (!owned || owned.claim.releaseSha !== input.registeredRelease) throw new Error("OWNED_SIMULATOR_LEARNING_REPAIR_REQUIRED");
    const { createOwnedLateLearningJob, discoveryVerificationDurationSchema } = await import("@/lib/course-discovery/service");
    const prepared = input.preparedMethod === undefined ? undefined : await (async () => {
      const { parseAccessRecipe } = await import("@/lib/course-discovery/recipe");
      const manifest = z.object({ recipe: z.unknown(), verificationDurationMinutes: discoveryVerificationDurationSchema.optional() })
        .strict().parse(input.preparedMethod);
      const recipe = parseAccessRecipe(manifest.recipe);
      const research = readSimulatorResearchState(row.audit.simulatorResearch, row.claim.sourceFingerprint);
      const bookingUrl = recipe.source.bookingUrl;
      const catalog = /^https:\/\/book\.squareup\.com\/appointments\/[a-z0-9]{1,64}\/location\/[A-Z0-9]{13}\/services$/u;
      const observed = research.history.filter(entry => entry.sourceFingerprint === row.source.fingerprint &&
        (entry.requestedUrl === bookingUrl || entry.sourceUrl === bookingUrl)).at(-1);
      // A prepared simulator may start only at a proven public booking page.
      // Square's exact same-location service detail is independently checked
      // by the existing rental, duration and complete-month replay guards.
      if (recipe.engine !== "BROWSER_DOM" || recipe.target.kind !== "SIMULATOR" ||
          !observed || !observed.requestId || observed.outcome !== "READ" || observed.failure ||
          observed.httpStatus < 200 || observed.httpStatus >= 300 ||
          observed.publicReadEvidence?.sourceFingerprint !== row.source.fingerprint ||
          !observed.publicReadEvidence.accessControlsObserved || observed.publicReadEvidence.accessControls.length ||
          Date.parse(observed.observedAt) < Date.parse(row.claim.claimedAt) || Date.parse(observed.observedAt) > now.getTime() ||
          (recipe.pageUrl !== bookingUrl && (recipe.source.providerFamily !== "SQUARE" ||
            recipe.availabilityResponse.kind !== "SQUARE_PUBLIC_MONTH" ||
            !catalog.test(bookingUrl) || !recipe.pageUrl.startsWith(`${bookingUrl}/`) ||
            !/^[A-Z0-9]{16,32}$/u.test(recipe.pageUrl.slice(bookingUrl.length + 1)))))
        throw new Error("SIMULATOR_PREPARED_PUBLIC_SOURCE_REQUIRED");
      return { recipe, sourceEvidence: { officialUrl: recipe.source.officialUrl, observedBookingUrl: bookingUrl },
        verificationDurationMinutes: manifest.verificationDurationMinutes };
    })();
    return createOwnedLateLearningJob(tx, owned.failure, { batchId: row.runId, incidentId: row.audit.target.incidentId,
      ownerThreadId: input.ownerThreadId, cycle: row.audit.target.cycle, releaseSha: input.registeredRelease,
      runtimeVersion, simulatorAssignmentRef: row.audit.assignmentRef }, now, prepared);
  });
}

export function completeSimulatorSupport(input: Owner & { currentDeployment: GitDeploymentProof }) {
  return withTransition(async (tx, now) => {
    const row = await loadOwned(tx, input, now);
    const engineering = Boolean(row.audit.target.engineeringAuthority);
    if (engineering && row.source.verificationTargets.some(search => !["TEST", "AUTOMATION"].includes(search.trafficClass))) throw new Error("SIMULATOR_ENGINEERING_CUSTOMER_CHECK_REQUIRED");
    if ((row.audit as CourseDispatchAudit & { simulatorEngineeringVerification?: { inFlight?: unknown } }).simulatorEngineeringVerification?.inFlight) throw new Error("Finish or reconcile the original engineering verification read before completing ownership.");
    if (!row.claim.releaseSha || row.claim.phase !== "VERIFYING" ||
        (row.audit as CourseDispatchAudit & { simulatorRepairPending?: unknown }).simulatorRepairPending ||
        !row.claim.deployment || (!engineering && !row.claim.recheckQueuedAt) || row.source.offering.publicAccessStatus !== "PUBLIC" ||
        row.source.offering.monitoringState !== "HEALTHY" || row.source.offering.automationEligibility !== "ALLOWED") throw new Error("Simulator completion requires deployed rechecks and verified public rental access.");
    assertSimulatorSupportDeployment(row.claim.deployment, row.claim.releaseSha, now);
    assertSimulatorSupportDeployment(input.currentDeployment, row.claim.releaseSha, now);
    if (input.currentDeployment.deploymentId !== row.claim.deployment.deploymentId || input.currentDeployment.deploymentUrl !== row.claim.deployment.deploymentUrl) throw new Error("Simulator completion requires a fresh read of the same current production deployment.");
    const progress = await loadSimulatorVerificationProgress(tx, row, now);
    if (!progress.readyForCompletion) throw new Error("Simulator support needs two distinct fresh successful checks on the exact current release; newer failures cannot be ignored.");
    await tx.simulatorSupportIncident.update({ where: { id: row.source.incident.id }, data: { status: "RESOLVED", resolvedAt: now, retryAt: null } });
    await tx.automationRun.update({ where: { id: row.runId }, data: { status: "COMPLETED", completedAt: now, outcome: engineering ? "simulator_engineering_monitoring_verified" : "simulator_monitoring_restored", audit: {
      ...row.audit, ...(engineering ? { simulatorEngineeringCompletion: { engineeringOnly: true, customerAcceptance: false,
        runtimeVersion: row.claim.releaseSha, sourceFingerprint: row.source.fingerprint, verifiedAt: now.toISOString(),
        engineeringDurationMinutes: progress.engineeringDurationMinutes, engineeringObservationIds: progress.qualifyingProbeIds } }
        : { simulatorVerification: { runtimeVersion: row.claim.releaseSha, sourceFingerprint: row.source.fingerprint, verifiedAt: now.toISOString(), probeIds: progress.qualifyingProbeIds } }),
    } as unknown as Prisma.InputJsonValue } });
    return { outcome: "success" as const, durableCloseoutRecorded: true, engineeringOnly: row.audit.target.trafficClass === "SYNTHETIC",
      ...(engineering ? { verificationKind: "ENGINEERING_ONLY" as const, engineeringDurationMinutes: progress.engineeringDurationMinutes, customerAcceptance: false } : {}) };
  });
}

export function retrySimulatorSupport(input: Owner & { retryMinutes: number; currentDeployment?: GitDeploymentProof; releaseCheckoutVerified?: boolean }) {
  if (!Number.isSafeInteger(input.retryMinutes) || input.retryMinutes < 1 || input.retryMinutes > 1440) throw new Error("Simulator retry must be from 1 to 1440 minutes.");
  return withTransition(async (tx, now) => {
    const row = await loadOwned(tx, input, now);
    const state = readSimulatorResearchState(row.audit.simulatorResearch, row.source.fingerprint);
    const verification = (row.audit as CourseDispatchAudit & { simulatorEngineeringVerification?: { inFlight?: unknown } }).simulatorEngineeringVerification;
    if (state.inFlight || verification?.inFlight) throw new Error("Finish or reconcile the original bounded simulator read before retry.");
    if (row.claim.phase === "WAITING_IMPLEMENTATION") return { outcome: "implementation_waiting" as const,
      stopWorker: true as const, pendingImplementation: row.claim.pendingImplementation, pathGranted: false as const };
    if (row.audit.target.fullRepair) return { outcome: "repair_required" as const, ownershipRetained: true as const,
      phase: row.claim.phase, originalJobPreserved: true as const, monitoringVerified: false as const, deliveryVerified: false as const };
    if (row.audit.controlledRetryOf) {
      await tx.automationRun.update({ where: { id: row.runId }, data: { status: "COMPLETED", completedAt: now,
        outcome: "simulator_controlled_retry_closed" } });
      return { outcome: "controlled_retry_closed" as const, durableCloseoutRecorded: true };
    }
    const publishedOwnedRelease = Boolean(row.claim.phase === "VERIFYING" && row.claim.releaseSha && row.claim.deployment);
    if (row.claim.phase === "IMPLEMENTING" || ((row.claim.plannedPaths.length > 0 || row.claim.releaseSha !== null) && !publishedOwnedRelease) ||
        (row.audit as CourseDispatchAudit & { simulatorRepairPending?: unknown }).simulatorRepairPending) throw new Error("Retry cannot release unfinished simulator implementation ownership.");
    if (publishedOwnedRelease) {
      if (!input.releaseCheckoutVerified || !input.currentDeployment) throw new Error("Published simulator release retry requires a clean committed checkout and fresh current deployment proof.");
      assertSimulatorSupportDeployment(row.claim.deployment!, row.claim.releaseSha!, now);
      assertSimulatorSupportDeployment(input.currentDeployment, row.claim.releaseSha!, now);
      if (input.currentDeployment.deploymentId !== row.claim.deployment!.deploymentId || input.currentDeployment.deploymentUrl !== row.claim.deployment!.deploymentUrl) throw new Error("Published simulator release retry requires the same current production deployment.");
    }
    if (row.audit.target.engineeringAuthority && row.source.verificationTargets.some(search => !["TEST", "AUTOMATION"].includes(search.trafficClass))) {
      await tx.simulatorSupportIncident.update({ where: { id: row.source.incident.id }, data: { status: "AUTO_INVESTIGATING", retryAt: now } });
      await tx.automationRun.update({ where: { id: row.runId }, data: { status: "COMPLETED", completedAt: now,
        outcome: "simulator_engineering_customer_priority", audit: { ...row.audit, simulatorEngineeringCustomerPriority: { observedAt: now.toISOString(),
          sourceFingerprint: row.source.fingerprint, releaseSha: row.claim.releaseSha } } as unknown as Prisma.InputJsonValue } });
      return { outcome: "customer_check_required" as const, retryAt: now.toISOString(), durableCloseoutRecorded: true };
    }
    if (!publishedOwnedRelease || row.source.offering.publicAccessStatus === "UNVERIFIED") {
      if (state.sourceFingerprint !== row.source.fingerprint) throw new Error("Simulator research navigation belongs to an older source; adopt the reviewed source before retry.");
      const officialUrl = row.source.offering.course.website ?? row.source.offering.evidenceUrl;
      const bookingUrl = row.source.offering.bookingUrl;
      const postRepairResearchBoundary = getSimulatorPostRepairResearchBoundary({ claim: row.claim, baseSha: row.audit.baseSha,
        sourceFingerprint: row.source.fingerprint, now });
      const priorFailedRoutes = currentSimulatorResearchBlockedRoutes(await readPriorFailedResearchRoutes(tx, row.source.offering.id, row.source.fingerprint, now,
        postRepairResearchBoundary), now, postRepairResearchBoundary);
      const retryGuide = getSimulatorResearchRetryGuide({ state, officialUrl, bookingUrl, now, priorFailedRoutes, postRepairResearchBoundary });
      if (retryGuide.bookingResearchRequired) return {
        outcome: "booking_research_required" as const, revision: row.claim.revision, leaseExpiresAt: row.claim.leaseExpiresAt,
        researchGuide: retryGuide.researchGuide, nextEligibleBookingRead: retryGuide.nextEligibleBookingRead,
        ...(retryGuide.researchPurpose ? { researchPurpose: retryGuide.researchPurpose } : {}),
        ...("researchMode" in retryGuide ? { researchMode: retryGuide.researchMode } : {}),
      };
      if (!publishedOwnedRelease && !retryGuide.skipHomepageFallback) assertSimulatorResearchFallbackBeforeRetry(state, bookingUrl, officialUrl);
    }
    if (publishedOwnedRelease) {
      const retryAt = new Date(now.getTime() + input.retryMinutes * 60_000);
      await tx.simulatorSupportIncident.update({ where: { id: row.source.incident.id }, data: { status: "AUTO_INVESTIGATING", retryAt } });
      await tx.automationRun.update({ where: { id: row.runId }, data: { status: "COMPLETED", completedAt: now,
        outcome: "simulator_retryable_failed", audit: { ...row.audit, simulatorPublishedReleaseRetry: { recordedAt: now.toISOString(),
          sourceFingerprint: row.source.fingerprint, releaseSha: row.claim.releaseSha, deploymentId: input.currentDeployment!.deploymentId } } as unknown as Prisma.InputJsonValue } });
      return { outcome: "retryable_failed" as const, retryAt: retryAt.toISOString(), durableCloseoutRecorded: true };
    }
    const retryAt = new Date(now.getTime() + input.retryMinutes * 60_000);
    await tx.simulatorSupportIncident.update({ where: { id: row.source.incident.id }, data: { status: "AUTO_INVESTIGATING", retryAt } });
    await tx.automationRun.update({ where: { id: row.runId }, data: { status: "COMPLETED", completedAt: now, outcome: "simulator_retryable_failed" } });
    return { outcome: "retryable_failed" as const, retryAt: retryAt.toISOString(), durableCloseoutRecorded: true };
  });
}

export async function readSimulatorSupportClaim(input: { assignmentRef: string; ownerThreadId: string }) {
  const row = await loadAssignment(prisma, input.assignmentRef);
  if (row.audit.childThreadId !== input.ownerThreadId || row.audit.state !== "CONSUMED" || !row.audit.simulatorClaim) throw new Error("Simulator support claim is not owned by this native task.");
  const offering = await prisma.courseOffering.findUniqueOrThrow({ where: { id: row.audit.target.offeringId }, include: { course: { select: { name: true, address: true, website: true, timeZone: true, googlePlaceId: true, latitude: true, longitude: true } } } });
  const research = readSimulatorResearchState(row.audit.simulatorResearch, row.audit.simulatorClaim.sourceFingerprint);
  const latest = research.history.at(-1);
  const observedAt = new Date();
  const { discoveryEngineeringContext } = await import("@/lib/course-discovery/engineering-repair");
  const discoveryEngineeringFailure = await discoveryEngineeringContext(prisma,
    { courseId: offering.courseId, offeringId: offering.id }, row.audit.target.incidentId, observedAt);
  const postRepairResearchBoundary = getSimulatorPostRepairResearchBoundary({ claim: row.audit.simulatorClaim,
    baseSha: row.audit.baseSha, sourceFingerprint: getSimulatorOfferingSourceFingerprint(offering), now: observedAt });
  return { ...row.audit.simulatorClaim, assignmentRef: row.audit.assignmentRef, discoveryEngineeringFailure, baseSha: row.audit.baseSha, offeringId: row.audit.target.offeringId!,
    ...(row.audit.target.fullRepair ? { fullRepair: row.audit.target.fullRepair,
      fullRepairActions: ["INVESTIGATE_PUBLIC_SOURCE", "IMPLEMENT_REUSABLE_SUPPORT", "VERIFY_CURRENT_RUNTIME"] as const } : {}),
    supportAuthority: row.audit.target.engineeringAuthority ? "ENGINEERING_INCIDENT" as const : "ACTIVE_ALERT" as const,
    research, researchGuide: getSimulatorResearchGuide({ state: research, officialUrl: offering.course.website ?? offering.evidenceUrl,
      bookingUrl: offering.bookingUrl, evidenceUrl: offering.evidenceUrl, now: observedAt, postRepairResearchBoundary,
      priorFailedRoutes: currentSimulatorResearchBlockedRoutes(await readPriorFailedResearchRoutes(prisma, offering.id, row.audit.simulatorClaim.sourceFingerprint, observedAt,
        postRepairResearchBoundary), observedAt, postRepairResearchBoundary) }),
    failedRead: !research.inFlight && latest?.failure && latest.requestId !== research.lastRecoveredFailureRequestId &&
      ["HARD_FAILED", "NETWORK_FAILED", "CAPACITY_BUSY"].includes(latest.outcome) ? { revision: row.audit.simulatorClaim.revision, requestId: latest.requestId,
      failure: latest.failure, readsUsed: research.readCount, readsRemaining: 6 - research.readCount } : null,
    venue: offering.course, evidenceUrl: offering.evidenceUrl, bookingUrl: offering.bookingUrl, providerFamilyKey: offering.providerFamilyKey, providerMetadata: offering.providerMetadata, supportedDurationsMinutes: offering.supportedDurationsMinutes };
}
