import type { WebsiteTrafficClass } from "@prisma/client";

import {
  claimScheduledSearchCheck,
  completeExpiredSyntheticSearch,
  completeScheduledSearchCheck,
  failScheduledSearchCheck,
  getSearchScheduleTiming
} from "@/lib/automation/db-service";
import { shouldSleepTechnicalFinalSearch } from "@/lib/automation/course-monitoring";
import { runSearchCheck } from "@/lib/automation/search-check";
import {
  getBookingWindowForTargetDate,
  type CourseBookingWindowFields
} from "@/lib/courses/booking-window";
import {
  getObservedInventoryReleaseForTargetDate,
  type CourseObservedInventoryHorizonFields,
} from "@/lib/courses/inventory-horizon";
import { isSyntheticWebsiteTrafficClass } from "@/lib/engagement/traffic-class";
import { calculateSearchWindowEnd } from "@/lib/automation/date-boundary";
import { parseCourseLocalDateTime } from "@/lib/tee-times/matching";
import { getSyntheticMultiCycleExpiresAt } from "@/lib/automation/synthetic-test-window";
import { getSimulatorBookingOpening } from "@/lib/simulators/booking-window";
import { readerRefreshAfterMs } from "@/lib/local-reader/cadence";

export { SYNTHETIC_MULTI_CYCLE_LIFETIME_MS } from "@/lib/automation/synthetic-test-window";

const FAILED_CHECK_RETRY_MINUTES = 5;
const SUPPORT_DISCOVERY_RETRY_MINUTES = 15;
const EXTENDED_DIRECT_FAMILIES = new Set(["CPS", "WHOOSH", "TEESNAP", "SUPREME_GOLF", "QUICK18"]);

export async function executeScheduledSearchCheck(searchId: string, scheduleVersion: number) {
  const claimed = await claimScheduledSearchCheck(searchId, scheduleVersion);
  if (!claimed) {
    return { outcome: "stopped", nextCheckAt: null };
  }

  const timing = await getSearchScheduleTiming(searchId, scheduleVersion);
  if (!timing) {
    return { outcome: "stopped", nextCheckAt: null };
  }

  let checkStartedAt: Date | null = null;
  try {
    const now = new Date();
    const syntheticExpiresAt = getSyntheticMultiCycleExpiresAt(timing, now);
    if (syntheticExpiresAt && now >= syntheticExpiresAt) {
      const completed = await completeExpiredSyntheticSearch({
        searchId,
        scheduleVersion,
        leaseToken: claimed.token,
        outcome: "synthetic multi-cycle test lifetime ended"
      });
      return {
        outcome: completed ? "completed" : "stopped",
        nextCheckAt: null,
        availableMatches: 0,
        newlyAlertedMatches: 0,
        courseResults: []
      };
    }

    const searchExpiresAt = calculateSearchWindowEnd(
      timing.date,
      timing.endTime,
      timing.preferences.map((preference) => preference.course.timeZone),
      timing.userTimeZone
    );
    if (now >= searchExpiresAt) {
      await completeScheduledSearchCheck({
        searchId,
        scheduleVersion,
        leaseToken: claimed.token,
        outcome: "search window ended",
        nextCheckAt: null,
        completeSearch: true
      });
      return {
        outcome: "completed",
        nextCheckAt: null,
        availableMatches: 0,
        newlyAlertedMatches: 0,
        courseResults: []
      };
    }

    checkStartedAt = new Date();
    const result = await runSearchCheck(searchId, "workflow", claimed);
    const schedulingNow = new Date();
    const refreshedTiming = await getSearchScheduleTiming(searchId, scheduleVersion);
    const completeSyntheticSearch =
      result.outcome === "success" &&
      isSyntheticWebsiteTrafficClass(timing.trafficClass) &&
      !timing.syntheticMultiCycle;
    const schedulingCourses =
      refreshedTiming?.preferences.map((preference) => preference.course) ??
      timing.preferences.map((preference) => preference.course);
    const simulator = timing.mode === "SIMULATOR";
    // These direct calendars can take several seconds to render a complete
    // result. A browser fallback or an older success cannot authorize a faster
    // cadence for the other courses in the same alert.
    const extendedDirect = !simulator && !result.oldestReaderObservation && refreshedTiming &&
      schedulingCourses.some(c => EXTENDED_DIRECT_FAMILIES.has(c.providerFamilyKey)) &&
      schedulingCourses.every(c => result.courseResults.some(r => r.courseId === c.id) &&
        !c.monitoringStatus?.nextAutomaticAttemptAt &&
        (!c.supportIncident || c.supportIncident.status === "RESOLVED"));
    // A retry can be requested during discovery even though the calendar
    // succeeds later in the same run. Only a fresh read of the schedule can
    // prove recovery. Keep the retry as an upper bound on the next wake.
    const recoveredBeforeRetry = result.supportRetryNeeded && result.supportRetryAt &&
      !result.oldestReaderObservation && refreshedTiming?.preferences.every(({ course }) =>
        course.monitoringStatus?.state === "HEALTHY" &&
        !course.monitoringStatus.nextAutomaticAttemptAt &&
        !course.monitoringStatus.revalidationRequestedAt &&
        (!course.supportIncident || course.supportIncident.status === "RESOLVED") &&
        result.courseResults.some(row => row.courseId === course.id));
    const nextCheckAt = completeSyntheticSearch
      ? null
      : simulator
      ? capAtSyntheticExpiration(calculateNextSimulatorCheckAt({
          date: timing.date, cadenceMinutes: timing.cadenceMinutes, now: schedulingNow,
          oldestReaderObservation: result.outcome === "success" ? result.oldestReaderObservation : undefined,
          priorityStartTime: result.outcome === "success" && !result.supportRetryNeeded &&
            refreshedTiming?.preferences.length && refreshedTiming.preferences.length === result.courseResults.length &&
            refreshedTiming.preferences.every(({ course, offering }) => offering?.active &&
              offering.kind === "SIMULATOR" && offering.publicAccessStatus === "PUBLIC" &&
              offering.automationEligibility === "ALLOWED" && offering.monitoringState === "HEALTHY" &&
              !offering.activeAccessRecipeId && offering.providerFamilyKey && !offering.observationToken &&
              ["SERVER_ONLY", "AUTOMATIC"].includes(offering.monitoringMode) &&
              result.courseResults.some(row => row.courseId === course.id && ["MATCH_FOUND", "NO_MATCH"].includes(row.outcome)))
            ? timing.startTime : undefined,
          searchExpiresAt, preferences: (refreshedTiming ?? timing).preferences,
          supportRetryNeeded: result.supportRetryNeeded, supportRetryAt: result.supportRetryAt,
          checkStartedAt
        }), syntheticExpiresAt)
      : capAtSyntheticExpiration(
          capAtSearchEndpoint(
            calculateNextCheckAt(
              timing.date,
              timing.cadenceMinutes,
              schedulingNow,
              searchExpiresAt,
              schedulingCourses,
              result.supportRetryNeeded,
              checkStartedAt,
              {
                supportRetryAt: result.supportRetryAt,
                // Only accepted browser observations contribute to this clock.
                // A pending course must not postpone another calendar's refresh.
                oldestReaderObservation: result.outcome === "success" ? result.oldestReaderObservation : undefined,
                // Only accelerate a complete set of newly committed direct reads.
                // Reused results, worker fallbacks and mixed alerts keep their regular cadence.
                freshDirectOnly: result.outcome === "success" && !result.supportRetryNeeded &&
                  Boolean(refreshedTiming) && schedulingCourses.length > 0 &&
                  schedulingCourses.length === result.courseResults.length &&
                  schedulingCourses.every(c => c.monitoringMode === "AUTOMATIC" &&
                    c.monitoringStatus?.state === "HEALTHY" && !c.monitoringStatus.revalidationRequestedAt &&
                    !c.monitoringStatus.nextAutomaticAttemptAt && (!c.supportIncident || c.supportIncident.status === "RESOLVED") &&
                    c.activeAccessRecipeId && result.freshDirectRecipes?.some(feed =>
                      feed.courseId === c.id && feed.recipeId === c.activeAccessRecipeId) &&
                    result.courseResults.some(r => r.courseId === c.id &&
                      (r.outcome === "MATCH_FOUND" || r.outcome === "NO_MATCH"))),
                extendedDirect: Boolean(extendedDirect),
                // A wake checks every ready course. Pilot rapid polling only
                // when the whole check succeeded on proven public readers.
                priorityStartTime: timing.cadenceMinutes === 5 &&
                  result.outcome === "success" && (!result.supportRetryNeeded || recoveredBeforeRetry) &&
                  result.courseResults.length === schedulingCourses.length &&
                  result.courseResults.every(r => r.outcome === "MATCH_FOUND" || r.outcome === "NO_MATCH") &&
                  schedulingCourses.every(c =>
                    (["FOREUP", "TEEITUP"].includes(c.providerFamilyKey) ||
                      (extendedDirect && !c.activeAccessRecipeId && EXTENDED_DIRECT_FAMILIES.has(c.providerFamilyKey)) ||
                      // A verified feed can be newer than the stored family.
                      // Require the same course and still-active binding after the read.
                      (c.providerFamilyKey === "SOURCE_MISSING" && c.activeAccessRecipeId &&
                        result.verifiedDirectFeeds?.some(feed =>
                          feed.courseId === c.id && feed.recipeId === c.activeAccessRecipeId))) &&
                    ["SERVER_ONLY", "AUTOMATIC"].includes(c.monitoringMode) &&
                    c.monitoringStatus?.state === "HEALTHY" &&
                    !c.monitoringStatus.revalidationRequestedAt)
                  ? timing.startTime : undefined,
                sleepUntilExpiration:
                  shouldSleepTechnicalFinalSearch(schedulingCourses)
              }
            ),
            schedulingCourses,
            timing.trafficClass,
            checkStartedAt,
            schedulingNow
          ),
          syntheticExpiresAt
        );
    const completion = await completeScheduledSearchCheck({
      searchId,
      scheduleVersion,
      leaseToken: claimed.token,
      outcome: completeSyntheticSearch
        ? `${summarizeCheckOutcome(result)}; synthetic one-check complete`
        : summarizeCheckOutcome(result),
      nextCheckAt,
      ...(completeSyntheticSearch ? { completeSearch: true } : {})
    });
    return {
      outcome: result.outcome,
      nextCheckAt: completion?.nextCheckAt?.toISOString() ?? null,
      availableMatches: result.availableMatches,
      newlyAlertedMatches: result.newlyAlertedMatches,
      courseResults: result.courseResults
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown search check failure";
    const failedAt = new Date();
    const defaultRetryAt = new Date(
      failedAt.getTime() + FAILED_CHECK_RETRY_MINUTES * 60 * 1000
    );
    const endpointWakeAt = timing.mode === "SIMULATOR" ? null : selectSearchEndpointWakeAt(
      timing.preferences.map((preference) => preference.course),
      timing.trafficClass,
      checkStartedAt ?? failedAt,
      failedAt
    );
    const retryAt =
      endpointWakeAt && endpointWakeAt < defaultRetryAt
        ? endpointWakeAt
        : defaultRetryAt;
    const nextCheckAt = capAtSyntheticExpiration(
      retryAt,
      getSyntheticMultiCycleExpiresAt(timing, failedAt)
    ) ?? retryAt;
    const failed = await failScheduledSearchCheck({
      searchId,
      scheduleVersion,
      leaseToken: claimed.token,
      message,
      nextCheckAt
    });
    if (failed.count !== 1) {
      return {
        outcome: "stopped",
        nextCheckAt: null,
        availableMatches: 0,
        newlyAlertedMatches: 0,
        courseResults: []
      };
    }
    const persistedNextCheckAt = failed.nextCheckAt ?? nextCheckAt;
    return {
      outcome: "failed",
      nextCheckAt: persistedNextCheckAt.toISOString(),
      availableMatches: 0,
      newlyAlertedMatches: 0,
      courseResults: []
    };
  }
}

/** Simulator release facts belong to its offering, never the venue's outdoor tee sheet. */
export function calculateNextSimulatorCheckAt(input: {
  date: Date; cadenceMinutes: number; now: Date; searchExpiresAt: Date; checkStartedAt: Date;
  priorityStartTime?: string;
  oldestReaderObservation?: Date;
  preferences: Array<{ course: { timeZone: string }; offering?: Parameters<typeof getSimulatorBookingOpening>[1] | null }>;
  supportRetryNeeded?: boolean; supportRetryAt?: Date | null;
}) {
  if (input.now >= input.searchExpiresAt) return null;
  const openings = input.preferences.map(preference => preference.offering
    ? getSimulatorBookingOpening(input.date.toISOString().slice(0, 10), preference.offering, preference.course.timeZone)
    : null);
  if (openings.some(opening => opening && opening > input.checkStartedAt && opening <= input.now)) return input.now;
  const future = openings.filter((opening): opening is Date => Boolean(opening && opening > input.now));
  const ready = openings.length === 0 || openings.some(opening => !opening || opening <= input.now);
  let cadence = input.now.getTime() + input.cadenceMinutes * 60_000;
  const startTime = input.priorityStartTime;
  if (startTime && ready && input.cadenceMinutes === 5 && !input.supportRetryNeeded && input.preferences.length) {
    const day = input.date.toISOString().slice(0, 10);
    const minutes = Math.min(...input.preferences.map(({ course }, index) => {
      const opening = openings[index];
      if (opening && opening > input.now) return Infinity;
      if (opening && input.now.getTime() - opening.getTime() < 10 * 60_000) return 1;
      const start = parseCourseLocalDateTime(day + "T" + startTime + ":00", course.timeZone);
      const hours = (start.getTime() - input.now.getTime()) / 3_600_000;
      return hours <= 24 ? 1 : hours <= 72 ? 2 : 5;
    }));
    // A group of direct calendars can need a second wave of available slots.
    // Allow for that wait on the two-minute schedule while keeping the rest
    // after a slow check and the existing browser refresh times.
    const multiple = openings.filter(opening => !opening || opening <= input.now).length > 1;
    const allowance = minutes === 2 && multiple && !input.oldestReaderObservation ? 20_000 : 10_000;
    cadence = Math.max(input.now.getTime() + 30_000, input.checkStartedAt.getTime() + minutes * 60_000 - allowance);
  }
  // The next public read needs time to start, render and return to the workflow.
  // Measure from the oldest accepted observation, even in a mixed venue alert.
  const observed = input.oldestReaderObservation;
  if (ready && input.cadenceMinutes === 5 && !input.supportRetryNeeded && observed && observed <= input.now) {
    // Staggered browser starts and a second wave can use most of a minute.
    // Allow 80s for a multi-venue read without waking for unopened venues.
    const multiple = openings.filter(opening => !opening || opening <= input.now).length > 1;
    const refresh = multiple ? 160_000 : readerRefreshAfterMs(input.cadenceMinutes);
    cadence = Math.min(cadence, Math.max(input.now.getTime() + 30_000,
      observed.getTime() + refresh));
  }
  const next = new Date(Math.min(input.searchExpiresAt.getTime(), ...future.map(opening => opening.getTime()), ...(ready ? [cadence] : [])));
  return applySupportDiscoveryRetry(next, Boolean(input.supportRetryNeeded), input.now, input.searchExpiresAt, input.checkStartedAt, input.supportRetryAt);
}

export function selectSearchEndpointWakeAt(
  courses: Array<{
    supportIncident?: {
      status: string;
      humanReviewReason: string | null;
      escalationDeadlineAt: Date | null;
    } | null;
  }>,
  trafficClass: WebsiteTrafficClass,
  checkStartedAt: Date,
  now = new Date()
) {
  if (isSyntheticWebsiteTrafficClass(trafficClass)) {
    return null;
  }
  const deadlines = courses.flatMap((course) => {
    const incident = course.supportIncident;
    return incident?.status === "AUTO_INVESTIGATING" &&
      !incident.humanReviewReason &&
      incident.escalationDeadlineAt
      ? [incident.escalationDeadlineAt]
      : [];
  });
  const deadline = deadlines
    .filter((candidate) => candidate > checkStartedAt)
    .sort((left, right) => left.getTime() - right.getTime())[0];
  return deadline && deadline <= now ? now : deadline ?? null;
}

function capAtSyntheticExpiration(
  nextCheckAt: Date | null,
  syntheticExpiresAt: Date | null
) {
  if (!nextCheckAt || !syntheticExpiresAt) {
    return nextCheckAt;
  }
  return nextCheckAt < syntheticExpiresAt ? nextCheckAt : syntheticExpiresAt;
}

function capAtSearchEndpoint(
  nextCheckAt: Date | null,
  courses: Parameters<typeof selectSearchEndpointWakeAt>[0],
  trafficClass: WebsiteTrafficClass,
  checkStartedAt: Date,
  now: Date
) {
  if (!nextCheckAt) {
    return null;
  }
  const endpointWakeAt = selectSearchEndpointWakeAt(
    courses,
    trafficClass,
    checkStartedAt,
    now
  );
  return endpointWakeAt && endpointWakeAt < nextCheckAt
    ? endpointWakeAt
    : nextCheckAt;
}

export function calculateNextCheckAt(
  date: Date,
  cadenceMinutes: number,
  now = new Date(),
  searchExpiresAt = endOfSearchDate(date),
  courses: Array<CourseBookingWindowFields & CourseObservedInventoryHorizonFields> = [],
  supportRetryNeeded = false,
  checkStartedAt = now,
  options?: {
    supportRetryAt?: Date | null;
    sleepUntilExpiration?: boolean;
    priorityStartTime?: string;
    oldestReaderObservation?: Date;
    extendedDirect?: boolean;
    freshDirectOnly?: boolean;
  }
) {
  if (now >= searchExpiresAt) {
    return null;
  }
  if (options?.sleepUntilExpiration) {
    return searchExpiresAt;
  }

  const schedulingCourses = courses.length > 0 ? courses : [{ timeZone: "America/New_York" }];
  const sourceBackedBookingWindowOpenings = schedulingCourses.map((course) => {
    const publishedOpening =
      course.bookingWindowSource && course.bookingWindowEvidenceUrl?.trim()
        ? getBookingWindowForTargetDate(date, course)?.opensAt ?? null
        : null;
    const observedOpening = getObservedInventoryReleaseForTargetDate(date, course)?.opensAt ?? null;
    if (!publishedOpening) return observedOpening;
    if (!observedOpening) return publishedOpening;
    return publishedOpening > observedOpening ? publishedOpening : observedOpening;
  });
  const hasUnknownBookingWindow = sourceBackedBookingWindowOpenings.some(
    (opensAt) => opensAt === null
  );
  const bookingWindowOpenings = sourceBackedBookingWindowOpenings.filter(
    (opensAt): opensAt is Date => opensAt !== null
  );
  const nextBookingWindowOpening = Math.min(
    ...bookingWindowOpenings.filter((opensAt) => opensAt > now).map((opensAt) => opensAt.getTime())
  );
  const hasCourseReadyToCheck =
    hasUnknownBookingWindow || bookingWindowOpenings.some((opensAt) => opensAt <= now);
  const releaseCrossedDuringCheck = bookingWindowOpenings.some(
    (opensAt) => opensAt > checkStartedAt && opensAt <= now
  );
  if (releaseCrossedDuringCheck) {
    return now < searchExpiresAt ? now : searchExpiresAt;
  }
  if (!hasCourseReadyToCheck && Number.isFinite(nextBookingWindowOpening)) {
    return applySupportDiscoveryRetry(
      new Date(Math.min(nextBookingWindowOpening, searchExpiresAt.getTime())),
      supportRetryNeeded,
      now,
      searchExpiresAt,
      checkStartedAt,
      options?.supportRetryAt
    );
  }

  let cadenceWakeAt = now.getTime() + cadenceMinutes * 60_000;
  if (options?.priorityStartTime && cadenceMinutes === 5 && courses.length > 0) {
    const day = date.toISOString().slice(0, 10);
    const minutes = Math.min(...courses.map((course, index) => {
      const opening = sourceBackedBookingWindowOpenings[index];
      if (opening && opening > now) return Infinity;
      if (opening && now.getTime() - opening.getTime() < 10 * 60_000) return 1;
      const start = parseCourseLocalDateTime(day + "T" + options.priorityStartTime + ":00", course.timeZone ?? undefined);
      const hours = (start.getTime() - now.getTime()) / 3_600_000;
      return hours <= 24 ? 1 : hours <= 72 ? 2 : hours <= 168 ? 5 : 15;
    }));
    // Target the next observation, allowing for the workflow handoff and
    // startup (about four seconds at p95 in the initial live sample). Only
    // budget this on the fast path. Keep the slow-check rest and exact releases.
    const startupAllowanceMs = minutes <= 5 ? (options.extendedDirect ? 12_000 : 5_000) : 0;
    cadenceWakeAt = Math.max(
      now.getTime() + 30_000,
      checkStartedAt.getTime() + minutes * 60_000 - startupAllowanceMs
    );
  }
  const observed = options?.oldestReaderObservation;
  if (cadenceMinutes === 5 && observed && observed <= now) {
    // Completed recipes are reusable for 90 seconds. Leave time for a new
    // fetch before two minutes without waking for that same cached result.
    if (options?.freshDirectOnly) cadenceWakeAt = Math.min(cadenceWakeAt, now.getTime() + 100_000);
    cadenceWakeAt = Math.min(cadenceWakeAt, Math.max(
      now.getTime() + 30_000,
      observed.getTime() + readerRefreshAfterMs(cadenceMinutes)
    ));
  }
  const nextUsefulWakeAt = Number.isFinite(nextBookingWindowOpening)
    ? Math.min(cadenceWakeAt, nextBookingWindowOpening)
    : cadenceWakeAt;
  const next = new Date(nextUsefulWakeAt);
  return applySupportDiscoveryRetry(
    next < searchExpiresAt ? next : searchExpiresAt,
    supportRetryNeeded,
    now,
    searchExpiresAt,
    checkStartedAt,
    options?.supportRetryAt
  );
}

function applySupportDiscoveryRetry(
  normalNextCheckAt: Date,
  supportRetryNeeded: boolean,
  now: Date,
  searchExpiresAt: Date,
  checkStartedAt: Date,
  requestedRetryAt?: Date | null
) {
  if (!supportRetryNeeded) {
    return normalNextCheckAt;
  }
  const defaultRetryAt = now.getTime() + SUPPORT_DISCOVERY_RETRY_MINUTES * 60 * 1000;
  const supportRetryAt = new Date(
    Math.min(
      requestedRetryAt &&
      requestedRetryAt >= checkStartedAt &&
      requestedRetryAt <= now
        ? now.getTime()
        : requestedRetryAt && requestedRetryAt > now
          ? requestedRetryAt.getTime()
          : defaultRetryAt,
      searchExpiresAt.getTime()
    )
  );
  return supportRetryAt < normalNextCheckAt ? supportRetryAt : normalNextCheckAt;
}

export { calculateSearchWindowEnd } from "@/lib/automation/date-boundary";

function endOfSearchDate(date: Date) {
  const searchExpiresAt = new Date(date);
  searchExpiresAt.setDate(searchExpiresAt.getDate() + 1);
  return searchExpiresAt;
}

function summarizeCheckOutcome(result: Awaited<ReturnType<typeof runSearchCheck>>) {
  if (result.outcome !== "success") {
    return result.outcome;
  }

  const failedCourses = result.courseResults.filter((course) => course.outcome === "FETCH_FAILED");
  return JSON.stringify({
    availableMatches: result.availableMatches,
    newlyAlertedMatches: result.newlyAlertedMatches,
    failedCourses: failedCourses.map((course) => course.courseName)
  });
}
