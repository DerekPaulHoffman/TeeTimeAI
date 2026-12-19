import type { ActiveAutomationSearch, SearchCheckLease } from "@/lib/automation/db-service";
import { commitCurrentCourseTeeTimeMatches, recordCourseProbe } from "@/lib/automation/db-service";
import { recordCourseMonitoringSuccess } from "@/lib/automation/course-monitoring";
import { resolveProviderCapability } from "@/lib/automation/provider-capabilities";
import { getAutomationRuntimeVersion } from "@/lib/automation/runtime-version";
import { getLocalReaderCourseKey } from "@/lib/local-reader/service";
import { LOCAL_READER_COURSE_KEYS } from "@/lib/local-reader/course-key";
import { getCourseSetupDeadline } from "@/lib/searches/course-setup-deadline";
import { isCanonicalLegacyOutdoorOffering } from "@/lib/searches/course-monitoring-target";
import { RUNNABLE_SIMULATOR_PROVIDER_FAMILIES } from "@/lib/simulators/providers";
import { SimulatorAvailabilityError } from "@/lib/simulators/providers/types";
import type { SearchCheckCourseResult } from "@/lib/automation/search-check";
import { isDiscoveryPilotSearch, isExistingOutdoorTest, isExistingSimulatorTest } from "./config";
import { ensureDiscoveryJob, getActiveAccessRecipe, type DiscoveryTarget } from "./service";
import { assertRecipeObservationCurrent, getOrQueueRecipeExecution, recipeExecutionNeedsRepair, recipeFailureIsRetryable, recipeResultIsSuccessful } from "./runtime";
import { refreshMissingDiscoverySource } from "./sources";
import { prisma } from "@/lib/prisma";
import { chronogolfRecipeBookingUrl, normalizeChronogolfProfileUrl } from "./chronogolf-source";
import { isTeeItUpMetadata } from "@/lib/adapters/teeitup";
import { hasVerifiedPublicAccess } from "./public-access";

type Preference = ActiveAutomationSearch["preferences"][number];

// Reuse only exact saved bindings. Never guess a facility or profile from a name.
export async function verifiedCalendarProfile(search: ActiveAutomationSearch, preference: Preference, now: Date) {
  const { course, courseId, offeringId, offering } = preference;
  const status = course.monitoringStatus;
  const incident = course.supportIncident;
  const success = status?.lastSuccessfulAt;
  if (search.mode !== "OUTDOOR" || !course.activeAccessRecipeId || course.id !== courseId ||
      (offeringId && !isCanonicalLegacyOutdoorOffering(courseId, offeringId, offering)) ||
      course.monitoringMode !== "AUTOMATIC" || course.automationEligibility !== "ALLOWED" ||
      course.bookingMethod !== "PUBLIC_ONLINE" || course.bookingAccessMode !== "PUBLIC_SIGNED_OUT" ||
      !course.detectedBookingUrl ||
      status?.state !== "HEALTHY" || status.revalidationRequestedAt !== null ||
      !success || !(success <= now) || (status.lastFailureAt && status.lastFailureAt >= success) ||
      (course.intelligenceVerifiedAt && course.intelligenceVerifiedAt > success) ||
      (incident && (incident.activeBatchId || incident.status !== "RESOLVED" ||
        incident.resolution !== "MONITORING_RESTORED"))) return null;

  const source = course.detectedBookingUrl;
  const direct = course.bookingMetadata === null && /^https:\/\/[a-z0-9-]+\.book\.teeitup\.(?:com|golf)\/$/u.test(source);
  const standard = course.bookingMetadata === null
    ? /^https:\/\/foreupsoftware\.com\/index\.php\/booking\/([1-9]\d*)\/([1-9]\d*)#teetimes$/u.exec(source) : null;
  if (!direct && !standard && !normalizeChronogolfProfileUrl(source)) return null;
  if (!(await hasVerifiedPublicAccess(course))) return null;
  // Validates the saved source fingerprint, target, binding and recipe hash.
  const active = await getActiveAccessRecipe({ courseId });
  if (!active || active.record.id !== course.activeAccessRecipeId ||
      active.recipe.engine !== "EXISTING_ADAPTER") return null;
  const metadata = active.recipe.adapter;
  if (standard) {
    if (metadata.family !== "FOREUP" || metadata.inventoryScope !== "STANDARD_PUBLIC_CLASS_V1" ||
        active.recipe.source.bookingUrl !== source || String(metadata.facilityId) !== standard[1] ||
        String(metadata.scheduleId) !== standard[2] || !metadata.publicCatalogSha256 ||
        !Number.isSafeInteger(metadata.bookingClassId) || metadata.bookingClassId < 1 ||
        resolveProviderCapability(course).providerFamilyKey !== "FOREUP" || await isDiscoveryPilotSearch(search.id)) return null;
    // The normal adapter must still revalidate the public class and schedule on each read.
    return { bookingBaseUrl: source, scheduleId: metadata.scheduleId, bookingClassId: metadata.bookingClassId };
  }
  if (direct) {
    if (metadata.family !== "TEEITUP" || metadata.facilityIds.length !== 1 ||
        active.recipe.source.bookingUrl !== source || new URL(source).hostname.split(".")[0] !== metadata.alias ||
        resolveProviderCapability(course).providerFamilyKey !== "TEEITUP" || await isDiscoveryPilotSearch(search.id)) return null;
    // Keep this scoped to the current read. The standard provider adapter
    // rechecks the facility directory, target date and availability.
    const scoped = { aliases: [metadata.alias], facilityIds: metadata.facilityIds,
      bookingBaseUrl: source + "?course=" + metadata.facilityIds[0] };
    return isTeeItUpMetadata(scoped) ? scoped : null;
  }
  if (metadata.family !== "CHRONOGOLF") return null;
  if (metadata.courses.length !== 1 || metadata.timeZone !== course.timeZone ||
      !getLocalReaderCourseKey(metadata.profileUrl)?.startsWith("chronogolf:")) return null;
  try {
    chronogolfRecipeBookingUrl(course.detectedBookingUrl, metadata, search.date.toISOString().slice(0, 10));
    return metadata.profileUrl;
  } catch {
    return null;
  }
}

/** Capability metadata is not evidence that the most recent read succeeded.
 * An explicitly automatic source with a real unresolved failure may learn a
 * replacement method. A subsequent successful read preserves its normal path. */
function needsEstablishedMethodRecovery(course: Preference["course"]) {
  const incident = course.supportIncident, monitoring = course.monitoringStatus;
  return course.monitoringMode === "AUTOMATIC" && incident?.engineeringOnly === false &&
    incident.status !== "RESOLVED" && ["READER_CANDIDATE", "FETCH_FAILED"].includes(incident.kind) &&
    monitoring?.lastFailureAt !== null && monitoring?.lastFailureAt !== undefined &&
    (!monitoring.lastSuccessfulAt || monitoring.lastFailureAt > monitoring.lastSuccessfulAt);
}

function lastRetryableAdapterSuccess(course: Preference["course"]) {
  const status = course.monitoringStatus;
  const incident = course.supportIncident;
  if (course.activeAccessRecipeId || course.automationEligibility !== "ALLOWED" ||
      course.bookingMethod !== "PUBLIC_ONLINE" || course.bookingAccessMode !== "PUBLIC_SIGNED_OUT" ||
      incident?.status !== "AUTO_INVESTIGATING" || incident.kind !== "FETCH_FAILED" || incident.activeBatchId ||
      status?.state !== "DEGRADED_RETRYING" || status.revalidationRequestedAt || !status.lastSuccessfulAt ||
      (course.intelligenceVerifiedAt && course.intelligenceVerifiedAt > status.lastSuccessfulAt)) return null;
  return status.lastSuccessfulAt;
}

export function recipeRequestInput(search: ActiveAutomationSearch, preference: Preference) {
  return { date: search.date.toISOString().slice(0, 10), timeZone: preference.course.timeZone, players: search.players,
    startTime: search.startTime, endTime: search.endTime,
    ...(search.mode === "SIMULATOR" && search.durationMinutes ? { durationMinutes: search.durationMinutes } : {}) };
}
export async function getLearnedAvailability(search: ActiveAutomationSearch, preference: Preference) {
  const enrolled = await isDiscoveryPilotSearch(search.id);
  if (!enrolled) {
    if (search.trafficClass !== "TEST" || !search.syntheticMultiCycle) return null;
    const allowed = search.mode === "SIMULATOR"
      ? preference.offering?.activeAccessRecipeId && await isExistingSimulatorTest(search.id)
      : preference.course.activeAccessRecipeId && await isExistingOutdoorTest(search.id);
    if (!allowed) return null;
  }
  if (search.mode === "OUTDOOR" && preference.course.isPublic === false) return null;
  if (search.mode === "OUTDOOR" && preference.course.monitoringMode === "LOCAL_READER_ONLY") return null;
  const legacyOutdoorOffering = search.mode === "OUTDOOR" &&
    isCanonicalLegacyOutdoorOffering(preference.courseId, preference.offeringId, preference.offering);
  if (search.mode === "OUTDOOR" && preference.offeringId && !legacyOutdoorOffering) return null;
  if (search.mode === "SIMULATOR" && (!preference.offering || !preference.offering.active || preference.offering.publicAccessStatus === "NOT_PUBLIC" ||
      preference.offering.monitoringState === "FINAL_IDENTITY" || preference.offering.monitoringState === "FINAL_TECHNICAL" || preference.offering.automationEligibility === "BLOCKED")) return null;
  const target: DiscoveryTarget = { courseId: preference.courseId,
    ...(search.mode === "SIMULATOR" && preference.offeringId ? { offeringId: preference.offeringId } : {}), kind: search.mode };
  const recipe = await getActiveAccessRecipe(target);
  if (!enrolled && !recipe) return { state: "failed" as const, target, outcome: "LOCAL_CAPABILITY_UNAVAILABLE" };
  if (!recipe) {
    // A dynamic reader key only recognizes a URL shape. It does not prove that
    // the course still uses that provider or that an executable method exists.
    // Preserve typed adapters and the explicitly installed static readers;
    // unconfigured dynamic sources must learn from the current official site.
    const readerKey = getLocalReaderCourseKey(preference.course.detectedBookingUrl ?? preference.course.website);
    const establishedStaticReader = LOCAL_READER_COURSE_KEYS.some(key => key === readerKey);
    const runnableAdapter = search.mode === "OUTDOOR" && resolveProviderCapability(preference.course).isRunnable;
    let adapterSuccess: Date | null = null;
    if (search.mode === "OUTDOOR" && (runnableAdapter || establishedStaticReader)) {
      const admitted = await prisma.courseDiscoveryJob.findUnique({ where: { activeTargetKey: `course:${preference.courseId}` }, select: { id: true } });
      if (!admitted && !needsEstablishedMethodRecovery(preference.course)) return null;
      if (!admitted && runnableAdapter) adapterSuccess = lastRetryableAdapterSuccess(preference.course);
    }
    const offering = preference.offering;
    if (search.mode === "SIMULATOR" && offering?.kind === "SIMULATOR" && offering.active &&
        offering.publicAccessStatus === "PUBLIC" && offering.bookingUrl && offering.verifiedAt && offering.evidenceUrl &&
        search.durationMinutes && offering.supportedDurationsMinutes.includes(search.durationMinutes) &&
        RUNNABLE_SIMULATOR_PROVIDER_FAMILIES.some(family => family === offering.providerFamilyKey)) {
      const admitted = await prisma.courseDiscoveryJob.findUnique({ where: { activeTargetKey: `offering:${offering.id}` }, select: { id: true } });
      if (!admitted) return null;
    }
    if (getCourseSetupDeadline(search, preference.course.timeZone) > new Date()) {
      await refreshMissingDiscoverySource(preference.courseId).catch(() => undefined);
    }
    const job = await ensureDiscoveryJob({ ...target, searchId: search.id });
    // A successful read supersedes a setup timeout that never reached a worker.
    // Leave the job closed and let the normal adapter revalidate the public source.
    if (adapterSuccess && job?.status === "TIMED_OUT" && job.outcome === "QUEUE_DEADLINE" &&
        job.firstPickedUpAt === null && job.completedAt && job.completedAt < adapterSuccess) return null;
    if (job && ["FAILED", "TIMED_OUT", "CANCELLED"].includes(job.status)) return { state: "failed" as const, target, outcome: job.outcome };
    return { state: "pending" as const, target };
  }
  const direct = search.mode === "SIMULATOR" && preference.course.monitoringMode === "AUTOMATIC" &&
    preference.offering?.monitoringMode === "AUTOMATIC" && preference.offering.publicAccessStatus === "PUBLIC";
  const execution = await getOrQueueRecipeExecution({ searchId: search.id, target, input: recipeRequestInput(search, preference),
    ...(direct ? { allowDirectSimulatorRead: true } : {}) });
  if (execution?.state === "ready" && !recipeResultIsSuccessful(execution.result)) {
    if (!enrolled || !recipeExecutionNeedsRepair(execution.result)) return { state: "failed" as const, target, outcome: execution.result.evidence.reason ?? "LOCAL_CAPABILITY_UNAVAILABLE" };
    // A failed read supplies no availability evidence, but does not invalidate a verified
    // immutable method. Repair that exact version while normal fresh reads can
    // recover independently, including after the repair exhausts its attempts.
    const repair = await ensureDiscoveryJob({ ...target, searchId: search.id, failedRecipeId: execution.recipeId });
    return repair && ["FAILED", "TIMED_OUT", "CANCELLED"].includes(repair.status)
      ? { state: "failed" as const, target, outcome: repair.outcome }
      : { state: "pending" as const, target };
  }
  return execution ? { ...execution, target } : { state: "pending" as const, target };
}

/** A failed established method may enter the same bounded learning job. The
 * ordinary check supplies the failure; successful reads never call this path. */
export async function queueFailedOutdoorDiscovery(search: ActiveAutomationSearch, preference: Preference, outcome: SearchCheckCourseResult["outcome"]) {
  if (!["FETCH_FAILED", "NEEDS_ADAPTER"].includes(outcome) || search.mode !== "OUTDOOR" || preference.course.isPublic === false ||
      preference.course.monitoringMode === "LOCAL_READER_ONLY" || !await isDiscoveryPilotSearch(search.id)) return false;
  const job = await ensureDiscoveryJob({ courseId: preference.courseId, searchId: search.id });
  return Boolean(job && ["QUEUED", "RUNNING"].includes(job.status));
}

/** Only an actual adapter failure can enter discovery. Lease contention and
 * provider throttling keep their ordinary retry path, without invoking AI. */
export async function queueFailedSimulatorDiscovery(search: ActiveAutomationSearch, preference: Preference,
  outcome: SearchCheckCourseResult["outcome"], providerFailure: unknown) {
  const offering = preference.offering;
  if (!providerFailure || providerFailure instanceof SimulatorAvailabilityError && providerFailure.httpStatus === 429 ||
      !["FETCH_FAILED", "NEEDS_ADAPTER"].includes(outcome) || search.mode !== "SIMULATOR" || !offering?.active ||
      offering.kind !== "SIMULATOR" || offering.publicAccessStatus === "NOT_PUBLIC" ||
      !await isDiscoveryPilotSearch(search.id)) return false;
  const job = await ensureDiscoveryJob({ courseId: preference.courseId, offeringId: offering.id, searchId: search.id });
  return Boolean(job && ["QUEUED", "RUNNING"].includes(job.status));
}

export async function checkLearnedOutdoor(search: ActiveAutomationSearch, preference: Preference, runId: string,
  lease: SearchCheckLease, onAcceptedObservation?: (observedAt: Date, directRecipeId?: string) => void): Promise<SearchCheckCourseResult | null> {
  if (search.mode !== "OUTDOOR") return null;
  if (search.requestedLayoutHoles && preference.course.layoutHoleCounts.length && !preference.course.layoutHoleCounts.includes(search.requestedLayoutHoles)) return null;
  const learned = await getLearnedAvailability(search, preference);
  if (!learned) return null;
  const common = { courseId: preference.courseId, courseName: preference.course.name, timeZone: preference.course.timeZone,
    rank: preference.rank, availableMatches: 0, bookingUrl: preference.course.detectedBookingUrl ?? preference.course.website ?? undefined };
  if (learned.state === "failed") {
    const readerUnavailable = recipeFailureIsRetryable(learned.outcome ?? undefined);
    await recordCourseProbe({ searchId: search.id, courseId: preference.courseId, automationRunId: runId,
      runtimeVersion: getAutomationRuntimeVersion(), outcome: "FETCH_FAILED", rawSummary: { discoveryTerminal: !readerUnavailable, outcome: learned.outcome } });
    if (readerUnavailable) return { ...common, outcome: "CHECK_PENDING", message: "We couldn’t complete this check. We’ll try again shortly." };
    return { ...common, outcome: "FETCH_FAILED", message: "We could not verify this course’s availability. You can check its official site." };
  }
  if (learned.state !== "ready" || !recipeResultIsSuccessful(learned.result)) {
    await recordCourseProbe({ searchId: search.id, courseId: preference.courseId, automationRunId: runId,
      runtimeVersion: getAutomationRuntimeVersion(), outcome: "NEEDS_ADAPTER", rawSummary: { discoveryPending: true } });
    return { ...common, outcome: "CHECK_PENDING", message: "We’re checking this course’s official availability." };
  }
  const { result, recipeId, jobId } = learned;
  const observedAt = new Date(result.observedAt);
  const outcome = result.slots.length ? "MATCH_FOUND" as const : "NO_MATCH" as const;
  const observation = { jobId, recipeId, courseId: preference.courseId, searchId: search.id };
  const success = await recordCourseMonitoringSuccess({ courseId: preference.courseId, outcome, providerObservedAt: observedAt,
    runtimeVersion: getAutomationRuntimeVersion(), onBeforeSourceWrite: tx => assertRecipeObservationCurrent(tx, observation) });
  if (!success?.sourceEvidenceAccepted) return { ...common, outcome: "CHECK_PENDING" };
  const committed = await commitCurrentCourseTeeTimeMatches({ searchId: search.id, alertGeneration: search.alertGeneration,
    checkLeaseToken: lease.token, courseId: preference.courseId, date: search.date.toISOString().slice(0, 10),
    timeZone: preference.course.timeZone, providerObservedAt: observedAt, sourceKind: "SUCCESS", accessRecipeObservation: observation,
    matches: result.slots.map(slot => ({ sourceId: slot.sourceId, startsAt: new Date(slot.startsAt),
      endsAt: slot.endsAt ? new Date(slot.endsAt) : undefined, resourceId: slot.resourceId, productId: slot.productId, availableSpots: slot.availableSpots,
      bookingUrl: slot.bookingUrl, evidenceUrl: result.sourceUrl, holes: slot.holes })) });
  if (!committed.sourceEvidenceAccepted) return { ...common, outcome: "CHECK_PENDING" };
  await recordCourseProbe({ searchId: search.id, courseId: preference.courseId, automationRunId: runId,
    runtimeVersion: getAutomationRuntimeVersion(), outcome, observedAtOrAfter: observedAt,
    rawSummary: { recipeId, recipeHash: result.evidence.recipeHash, recipeExecutionId: jobId, observedAt: result.observedAt, complete: true,
      providerExecution: "RUNNABLE_PROVIDER_CHECK", providerObservedAt: observedAt.toISOString() } });
  // The worker may have completed before this workflow resumed. Only the
  // original accepted observation should start the next refresh interval.
  if ("freshDirectRead" in learned && learned.freshDirectRead === true) {
    onAcceptedObservation?.(observedAt, recipeId);
  } else {
    onAcceptedObservation?.(observedAt);
  }
  return { ...common, outcome, monitoringDisposition: "ACTIONABLE", bookingUrl: result.sourceUrl, availableMatches: result.slots.length,
    matchingTimes: result.slots.map((slot, index) => ({ matchId: committed.persistedMatchStates[index]?.matchId,
      startsAt: slot.startsAt, availableSpots: slot.availableSpots, holes: slot.holes, isNew: committed.persistedMatchStates[index]?.isPending ?? false })) };
}
