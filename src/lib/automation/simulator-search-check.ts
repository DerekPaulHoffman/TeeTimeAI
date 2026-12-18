import { browserFamily, calendarMaxAge } from "@/lib/simulators/browser-calendar";
import { readBrowserCalendar } from "@/lib/simulators/browser-calendar-availability";
import { createHash, randomUUID } from "node:crypto";
import { Prisma, type CourseOffering } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { isSimulatorModeEnabled } from "@/lib/simulators/config";
import { getSimulatorBookingOpening } from "@/lib/simulators/booking-window";
import { isCurrentSimulatorMatch, simulatorMatchFingerprint } from "@/lib/simulators/current-availability";
import { preserveSimulatorStatusDuringProgress, simulatorSummaryDeadline } from "@/lib/simulators/status-progress";
import { getSimulatorOfferingSourceFingerprint } from "@/lib/simulators/source-fingerprint";
import { fetchSimulatorAvailability } from "@/lib/simulators/providers";
import { SimulatorAvailabilityError } from "@/lib/simulators/providers/types";
import { filterSimulatorSessionsForSearch } from "@/lib/tee-times/matching";
import { simulatorDurationMatches, simulatorDurationsForSearch } from "@/lib/searches/simulator-duration";
import { runWithProviderRequestLease } from "@/lib/automation/provider-request-lease";
import { runProviderFamilyTasks } from "@/lib/automation/provider-concurrency";
import { getAutomationRuntimeVersion } from "@/lib/automation/runtime-version";
import { isSearchCheckLeaseCurrent, type ActiveAutomationSearch, type SearchCheckLease } from "@/lib/automation/db-service";
import type { SearchCheckResult } from "@/lib/automation/search-check";
import {
  prepareRecipientMatchDeliveryGroups, drainSearchEmailDeliveryGroup, finalizeSearchEmailDeliveryGroup,
  hydrateMatchAlertPayload, toSearchEmailJson, listRetryableSearchEmailDeliveryGroups, prepareSearchEmailDeliveryGroup, hydrateSimulatorStatusPayload,
  getSafeOfficialBookingUrl,
} from "@/lib/email/search-delivery-outbox";
import { sendTeeTimeAlert, sendSimulatorStatusEmail } from "@/lib/email/alerts";
import type { SimulatorAvailabilitySlot } from "@/lib/simulators/providers/types";
import { checkSimulatorOfficialSource, type SimulatorSourceCheck } from "./simulator-source-check";
import { isSyntheticWebsiteTrafficClass } from "@/lib/engagement/traffic-class";
import { unwrapAlertGenerationStatusSnapshot } from "@/lib/searches/generation-clock";
import { canonicalSearchEmailJson } from "@/lib/email/search-delivery-payload";
import { getLearnedAvailability, queueFailedSimulatorDiscovery } from "@/lib/course-discovery/checks";
import { isDiscoveryPilotSearch } from "@/lib/course-discovery/config";
import { getCurrentObservationRecipe, markRecipeObservationConsumed, recipeFailureIsRetryable, recipeResultIsSuccessful } from "@/lib/course-discovery/runtime";
import { continueGenericRecipeMatchSources } from "@/lib/course-discovery/match-source-continuity";
import { reconcileSimulatorSupportIncidentFailure, resolveUnownedSimulatorSupportIncident } from "./simulator-support-incidents";
import { getCourseLocalDate } from "@/lib/courses/inventory-horizon";
import { recordCourseSetupProbe } from "@/lib/searches/course-setup-receipts";
import { readWhenSimulatorSlotOpens, simulatorCapacityRetryAt } from "./simulator-capacity";

const OBSERVATION_LEASE_MS = 2 * 60_000;
const OBSERVATION_COMMIT_RESERVE_MS = 15_000;
class SimulatorObservationSupersededError extends Error {}
class SimulatorSearchLeaseLostError extends Error {
  constructor() {
    super("Simulator search lease is no longer current");
  }
}

function assertSimulatorSlotProof(slot: SimulatorAvailabilitySlot, offeringId: string, date: string, duration: number | null, timeZone: string) {
  if (slot.offeringId !== offeringId || !slot.productId || !slot.resourceId ||
      !simulatorDurationMatches(duration, (slot.endsAt.getTime() - slot.startsAt.getTime()) / 60_000) ||
      getCourseLocalDate(slot.startsAt, timeZone) !== date) {
    throw new SimulatorAvailabilityError("SCHEMA_CHANGED", "Simulator slot does not match its offering, date or duration");
  }
}

function isSimulatorSupportEligible(search: ActiveAutomationSearch) {
  return !isSyntheticWebsiteTrafficClass(search.trafficClass) || search.syntheticMultiCycle;
}

async function recordPendingSimulatorCheck(input: {
  search: ActiveAutomationSearch; lease: SearchCheckLease; offering: CourseOffering;
  runId: string; sourceCheck: SimulatorSourceCheck;
}) {
  return prisma.$transaction(async transaction => {
    await lockCurrentSearch(transaction, input.search, input.lease);
    await transaction.$queryRaw(Prisma.sql`SELECT "id" FROM "Course" WHERE "id" = ${input.offering.courseId} FOR UPDATE`);
    await transaction.$queryRaw(Prisma.sql`SELECT "id" FROM "CourseOffering" WHERE "id" = ${input.offering.id} FOR UPDATE`);
    const current = await transaction.courseOffering.findUniqueOrThrow({ where: { id: input.offering.id } });
    if (getSimulatorOfferingSourceFingerprint(current) !== getSimulatorOfferingSourceFingerprint(input.offering) ||
        current.observationToken || !current.active || current.publicAccessStatus === "NOT_PUBLIC" ||
        current.monitoringState === "FINAL_TECHNICAL" || current.monitoringState === "FINAL_IDENTITY" ||
        current.automationEligibility === "BLOCKED") return false;
    const now = new Date();
    const probe = await transaction.courseProbe.create({ data: {
      teeSearchId: input.search.id, courseId: current.courseId, offeringId: current.id,
      automationRunId: input.runId, outcome: "NEEDS_ADAPTER", observedAt: now,
      runtimeVersion: getAutomationRuntimeVersion(), rawSummary: {
        mode: "SIMULATOR", sourceFingerprint: getSimulatorOfferingSourceFingerprint(current),
        durationMinutes: input.search.durationMinutes, supportPending: true,
        officialSourceCheck: input.sourceCheck,
      },
    } });
    if (current.monitoringState === "UNKNOWN") await transaction.courseOffering.update({
      where: { id: current.id }, data: { monitoringState: "VERIFYING" },
    });
    await reconcileSimulatorSupportIncidentFailure(transaction, {
      offeringId: current.id, reason: "RENTAL_VERIFICATION_NEEDED", evidenceUrl: current.evidenceUrl ?? current.bookingUrl,
      now, eligible: isSimulatorSupportEligible(input.search),
    });
    await recordCourseSetupProbe(transaction, probe);
    return true;
  });
}

async function lockCurrentSearch(transaction: Prisma.TransactionClient, search: ActiveAutomationSearch, lease: SearchCheckLease) {
  await transaction.$queryRaw(Prisma.sql`SELECT "id" FROM "TeeSearch" WHERE "id" = ${search.id} FOR UPDATE`);
  const current = await transaction.teeSearch.findUnique({ where: { id: search.id } });
  if (!current || current.mode !== "SIMULATOR" || current.status !== "ACTIVE" ||
    current.scheduleVersion !== lease.scheduleVersion || current.alertGeneration !== search.alertGeneration ||
    current.checkLeaseToken !== lease.token || !current.checkLeaseExpiresAt || current.checkLeaseExpiresAt <= new Date()) throw new SimulatorSearchLeaseLostError();
  return current;
}

async function beginObservation(offeringId: string, search: ActiveAutomationSearch, lease: SearchCheckLease, recipe = false) {
  const token = randomUUID();
  return prisma.$transaction(async transaction => {
    await lockCurrentSearch(transaction, search, lease);
    const claimed = await transaction.courseOffering.updateMany({
      where: { id: offeringId, kind: "SIMULATOR", active: true, ...(recipe ? { publicAccessStatus: { not: "NOT_PUBLIC" as const } } : { publicAccessStatus: "PUBLIC" as const }),
        OR: [{ observationToken: null }, { observationExpiresAt: { lt: new Date() } }] },
      data: { observationToken: token, observationExpiresAt: new Date(Date.now() + OBSERVATION_LEASE_MS), monitoringState: "VERIFYING", monitoringRevision: { increment: 1 } }
    });
    if (claimed.count !== 1) {
      // A concurrent check owns the venue. Never release its token or speed
      // up retries for an offering that was removed or is no longer public.
      const busy = await transaction.courseOffering.findFirst({
        where: { id: offeringId, kind: "SIMULATOR", active: true, publicAccessStatus: "PUBLIC",
          observationToken: { not: null }, observationExpiresAt: { gt: new Date() } },
        select: { id: true },
      });
      return busy ? "busy" as const : null;
    }
    const offering = await transaction.courseOffering.findUniqueOrThrow({ where: { id: offeringId } });
    return { offering, token };
  });
}

async function commitObservation(input: {
  search: ActiveAutomationSearch; lease: SearchCheckLease; offering: CourseOffering; token: string;
  runId: string; outcome: "MATCH_FOUND" | "NO_MATCH" | "FETCH_FAILED" | "NEEDS_ADAPTER";
  slots: SimulatorAvailabilitySlot[]; observedAt: Date; evidenceUrl: string;
  failureStage?: "CAPACITY" | "PROVIDER" | "OBSERVATION";
  accessRecipeObservations?: Array<{ jobId: string; recipeId: string; courseId: string; offeringId: string; searchId: string }>;
}) {
  return prisma.$transaction(async transaction => {
    await lockCurrentSearch(transaction, input.search, input.lease);
    await transaction.$queryRaw(Prisma.sql`SELECT "id" FROM "Course" WHERE "id" = ${input.offering.courseId} FOR UPDATE`);
    await transaction.$queryRaw(Prisma.sql`SELECT "id" FROM "CourseOffering" WHERE "id" = ${input.offering.id} FOR UPDATE`);
    const offering = await transaction.courseOffering.findUniqueOrThrow({ where: { id: input.offering.id } });
    let recipe: Awaited<ReturnType<typeof getCurrentObservationRecipe>> | undefined;
    for (const observation of input.accessRecipeObservations ?? []) {
      recipe = await getCurrentObservationRecipe(transaction, observation);
    }
    if (offering.observationToken !== input.token || !offering.observationExpiresAt || offering.observationExpiresAt <= new Date() ||
      offering.monitoringRevision !== input.offering.monitoringRevision || !offering.active || (!input.accessRecipeObservations?.length && offering.publicAccessStatus !== "PUBLIC") ||
      offering.bookingUrl !== input.offering.bookingUrl || offering.providerFamilyKey !== input.offering.providerFamilyKey ||
      JSON.stringify(offering.providerMetadata) !== JSON.stringify(input.offering.providerMetadata)) throw new SimulatorObservationSupersededError("Simulator provider observation was superseded");
    if (!Number.isFinite(input.observedAt.getTime()) || input.observedAt > new Date()) throw new Error("Simulator observation time is invalid");
    const success = input.outcome === "MATCH_FOUND" || input.outcome === "NO_MATCH";
    if (success && offering.providerFamilyKey === browserFamily &&
      (offering.monitoringVerifiedAt?.getTime() !== +input.observedAt || Date.now() - +input.observedAt > calendarMaxAge ||
        getSimulatorOfferingSourceFingerprint(input.offering) !== getSimulatorOfferingSourceFingerprint(offering))) {
      throw new SimulatorObservationSupersededError("Simulator calendar changed");
    }
    const retained: string[] = [];
    if (success) {
      const current = input.slots.map(slot => ({ slot, startsAt: slot.startsAt, endsAt: slot.endsAt,
        resourceId: slot.resourceId, productId: slot.productId,
        sourceId: `sim:${createHash("sha256").update([offering.id, slot.resourceId, slot.productId, slot.sourceId, slot.startsAt.toISOString(), slot.endsAt.toISOString()].join("|")).digest("hex")}` }));
      const matches = await continueGenericRecipeMatchSources(transaction, {
        searchId: input.search.id, courseId: offering.courseId, offeringId: offering.id,
      }, current);
      // A busy venue can return hundreds of bay and duration combinations.
      // Keep the search and offering locks, but avoid two round trips per slot.
      // A single INSERT may only update each conflict key once. As in the
      // sequential writes, the last observation of a duplicate key wins.
      const unique = new Map(matches.map(({ slot, sourceId }) => [
        JSON.stringify([sourceId, slot.startsAt]), { slot, sourceId, fingerprint: simulatorMatchFingerprint(offering, slot, recipe) },
      ]));
      const rows = Array.from(unique.values());
      const observed = input.observedAt.toISOString();
      for (let start = 0; start < rows.length; start += 200) {
        const values = rows.slice(start, start + 200).map(({ slot, sourceId, fingerprint }) => Prisma.sql`(
          ${randomUUID()}, ${input.search.id}, ${offering.courseId}, ${sourceId}, ${slot.startsAt.toISOString()}::timestamp,
          ${offering.id}, ${fingerprint}, ${slot.endsAt.toISOString()}::timestamp, ${slot.resourceId}, ${slot.productId},
          ${slot.maxPartySize}::int, 1, ${slot.bookingUrl}, ${input.evidenceUrl}, ${observed}::timestamp, ${observed}::timestamp
        )`);
        const saved = await transaction.$queryRaw<{ id: string }[]>(Prisma.sql`
          INSERT INTO "TeeTimeMatch" AS prior (
            "id", "teeSearchId", "courseId", "sourceId", "startsAt", "offeringId", "offeringSourceFingerprint",
            "endsAt", "resourceId", "productId", "capacity", "availableSpots", "bookingUrl", "evidenceUrl", "lastSeenAt", "lastConfirmedAt"
          ) VALUES ${Prisma.join(values)}
          ON CONFLICT ("teeSearchId", "courseId", "sourceId", "startsAt") DO UPDATE SET
            "offeringId" = EXCLUDED."offeringId", "offeringSourceFingerprint" = EXCLUDED."offeringSourceFingerprint",
            "endsAt" = EXCLUDED."endsAt", "resourceId" = EXCLUDED."resourceId", "productId" = EXCLUDED."productId",
            "capacity" = EXCLUDED."capacity", "availableSpots" = EXCLUDED."availableSpots",
            "bookingUrl" = EXCLUDED."bookingUrl", "evidenceUrl" = EXCLUDED."evidenceUrl",
            "lastSeenAt" = EXCLUDED."lastSeenAt", "lastConfirmedAt" = EXCLUDED."lastConfirmedAt",
            "availabilityStatus" = 'AVAILABLE', "unavailableAt" = NULL,
            "availabilityCycle" = prior."availabilityCycle" + CASE WHEN prior."availabilityStatus" = 'GONE' THEN 1 ELSE 0 END,
            "alertStatus" = CASE WHEN prior."availabilityStatus" = 'GONE' THEN 'PENDING' ELSE prior."alertStatus" END,
            "sentAt" = CASE WHEN prior."availabilityStatus" = 'GONE' THEN NULL ELSE prior."sentAt" END
          RETURNING "id"
        `);
        retained.push(...saved.map(row => row.id));
      }
      await transaction.teeTimeMatch.updateMany({
        where: { teeSearchId: input.search.id, offeringId: offering.id, availabilityStatus: "AVAILABLE", ...(retained.length ? { id: { notIn: retained } } : {}) },
        data: { availabilityStatus: "GONE", unavailableAt: input.observedAt }
      });
      await transaction.teeTimeMatch.updateMany({ where: { teeSearchId: input.search.id, offeringId: offering.id, availabilityStatus: "GONE", alertStatus: "PENDING" }, data: { alertStatus: "SUPPRESSED" } });
    }
    const probe = await transaction.courseProbe.create({ data: { teeSearchId: input.search.id, courseId: offering.courseId, offeringId: offering.id,
      automationRunId: input.runId, outcome: input.outcome, observedAt: input.observedAt,
      runtimeVersion: getAutomationRuntimeVersion(), rawSummary: { mode: "SIMULATOR", sourceFingerprint: getSimulatorOfferingSourceFingerprint(offering), durationMinutes: input.search.durationMinutes, matchingSessions: retained.length,
        ...(input.failureStage ? { failureStage: input.failureStage } : {}),
        targetDate: input.search.date.toISOString().slice(0, 10), providerObservedAt: input.observedAt.toISOString(), evidenceUrl: input.evidenceUrl } } });
    await transaction.courseOffering.update({ where: { id: offering.id }, data: {
      monitoringState: success ? "HEALTHY" : "DEGRADED_RETRYING", observationToken: null, observationExpiresAt: null,
      ...(success ? { automationEligibility: "ALLOWED", monitoringVerifiedAt: input.observedAt } : { lastFailureAt: input.observedAt }),
      monitoringRevision: { increment: 1 }
    } });
    if (success) for (const observation of input.accessRecipeObservations ?? []) await markRecipeObservationConsumed(transaction, observation);
    if (success) await resolveUnownedSimulatorSupportIncident(transaction, { offeringId: offering.id, now: input.observedAt });
    else await reconcileSimulatorSupportIncidentFailure(transaction, { offeringId: offering.id, reason: input.outcome,
      evidenceUrl: input.evidenceUrl, now: input.observedAt, eligible: isSimulatorSupportEligible(input.search) });
    await recordCourseSetupProbe(transaction, probe);
    return retained.length;
  });
}

async function learnedSimulatorAvailability(search: ActiveAutomationSearch, preference: ActiveAutomationSearch["preferences"][number]) {
  const durations = search.durationMinutes == null
    ? simulatorDurationsForSearch(null, preference.offering?.supportedDurationsMinutes ?? [], search.startTime, search.endTime)
    : [search.durationMinutes];
  // Even a too-short window needs real source evidence before recording a
  // fresh NO_MATCH. Read one published length, then apply the full window.
  if (!durations.length) durations.push(...simulatorDurationsForSearch(null,
    preference.offering?.supportedDurationsMinutes ?? []).slice(0, 1));
  // A still-unverified venue needs one bounded discovery request before its
  // published rental lengths are known. Never manufacture availability.
  const reads: Array<NonNullable<Awaited<ReturnType<typeof getLearnedAvailability>>>> = [];
  for (const duration of durations.length ? durations : [60]) {
    const read = await getLearnedAvailability({ ...search, durationMinutes: duration }, preference);
    if (read?.state === "ready" && (read.target.offeringId !== preference.offering?.id ||
        read.result.slots.some(slot => !slot.endsAt ||
          Date.parse(slot.endsAt) - Date.parse(slot.startsAt) !== duration * 60_000))) {
      throw new SimulatorAvailabilityError("SCHEMA_CHANGED", "Simulator recipe result does not match its offering or requested duration");
    }
    if (read) reads.push(read);
  }
  if (!reads.length) return null;
  const incomplete = reads.find(read => read.state !== "ready");
  if (incomplete) return { read: incomplete, observations: [] };
  const ready = reads.filter(read => read.state === "ready");
  const first = ready[0];
  return { read: { ...first, result: { ...first.result,
    slots: ready.flatMap(read => read.result.slots),
    observedAt: new Date(Math.min(...ready.map(read => Date.parse(read.result.observedAt)))).toISOString(),
  } }, observations: ready.map(read => ({ jobId: read.jobId, recipeId: read.recipeId,
    courseId: preference.courseId, offeringId: preference.offering!.id, searchId: search.id })) };
}

function simulatorProviderLane(preference: ActiveAutomationSearch["preferences"][number]) {
  const family = preference.offering?.providerFamilyKey;
  if (family) return family;
  const source = preference.course.website ?? preference.offering?.bookingUrl;
  return (source && URL.canParse(source) ? new URL(source).hostname : null) ?? "SOURCE_MISSING";
}

export async function runSimulatorSearchCheck(search: ActiveAutomationSearch, runId: string, lease: SearchCheckLease): Promise<SearchCheckResult> {
  if (!isSimulatorModeEnabled()) throw new Error("Simulator checks are temporarily disabled");
  if (search.mode !== "SIMULATOR" || (search.durationMinutes !== null &&
    !simulatorDurationMatches(search.durationMinutes, search.durationMinutes))) throw new Error("Invalid simulator search intent");
  const date = search.date.toISOString().slice(0, 10);
  const courseResults: SearchCheckResult["courseResults"] = [];
  const readerObservations: number[] = [];
  const waitingForSlot = new Set<number>();
  const pendingReaders = new Set<number>();
  let availableMatches = 0;
  let retryNeeded = false;
  async function checkPreference(preference: ActiveAutomationSearch["preferences"][number]) {
    if (!(await isSearchCheckLeaseCurrent(lease))) throw new SimulatorSearchLeaseLostError();
    const offering = preference.offering;
    let learnedRead: Awaited<ReturnType<typeof learnedSimulatorAvailability>>;
    try { learnedRead = offering && (offering.providerFamilyKey !== browserFamily || offering.activeAccessRecipeId) ? await learnedSimulatorAvailability(search, preference) : null; }
    catch {
      retryNeeded = true;
      courseResults.push({ courseId: preference.courseId, courseName: preference.course.name, rank: preference.rank,
        outcome: "FETCH_FAILED", availableMatches: 0, bookingUrl: offering?.bookingUrl ?? preference.course.website ?? undefined });
      return;
    }
    const learned = learnedRead?.read;
    // A test outside the reader rollout cannot establish that a production
    // calendar broke. Never run a recipe-only venue as an unknown adapter.
    if (!learned && offering?.activeAccessRecipeId && !offering.providerFamilyKey &&
        isSyntheticWebsiteTrafficClass(search.trafficClass)) {
      retryNeeded = true;
      courseResults.push({ courseId: preference.courseId, courseName: preference.course.name, rank: preference.rank,
        outcome: "CHECK_PENDING", availableMatches: 0 });
      return;
    }
    if (learned) {
      if (learned.state === "failed") {
        if (recipeFailureIsRetryable(learned.outcome ?? undefined)) retryNeeded = true;
        await prisma.$transaction(async transaction => {
          await lockCurrentSearch(transaction, search, lease);
          const probe = await transaction.courseProbe.create({ data: { teeSearchId: search.id, courseId: preference.courseId, offeringId: offering!.id,
            automationRunId: runId, outcome: "FETCH_FAILED", runtimeVersion: getAutomationRuntimeVersion(),
            rawSummary: { mode: "SIMULATOR", discoveryTerminal: !recipeFailureIsRetryable(learned.outcome ?? undefined), outcome: learned.outcome } } });
          await recordCourseSetupProbe(transaction, probe);
        });
        courseResults.push({ courseId: preference.courseId, courseName: preference.course.name, rank: preference.rank,
          outcome: "FETCH_FAILED", availableMatches: 0, bookingUrl: offering!.bookingUrl ?? preference.course.website ?? undefined });
        return;
      }
      if (learned.state !== "ready" || !recipeResultIsSuccessful(learned.result)) {
        if (learned.state === "pending" && offering?.activeAccessRecipeId) pendingReaders.add(preference.rank);
        retryNeeded = true;
        courseResults.push({ courseId: preference.courseId, courseName: preference.course.name, rank: preference.rank,
          outcome: "CHECK_PENDING", availableMatches: 0, bookingUrl: offering!.bookingUrl ?? preference.course.website ?? undefined });
        return;
      }
      let claimedRecipe: Awaited<ReturnType<typeof beginObservation>> = null;
      try {
        claimedRecipe = await beginObservation(offering!.id, search, lease, true);
        if (!claimedRecipe || claimedRecipe === "busy") {
          if (claimedRecipe === "busy") waitingForSlot.add(preference.rank);
          retryNeeded = true;
          courseResults.push({ courseId: preference.courseId, courseName: preference.course.name, rank: preference.rank,
            outcome: "CHECK_PENDING", availableMatches: 0, bookingUrl: learned.result.sourceUrl });
          return;
        }
        const slots: SimulatorAvailabilitySlot[] = learned.result.slots.map(slot => ({
          sourceId: slot.sourceId, offeringId: offering!.id, resourceId: slot.resourceId ?? "ANY", productId: slot.productId ?? "rental",
          startsAt: new Date(slot.startsAt), endsAt: new Date(slot.endsAt!), maxPartySize: slot.capacity ?? null, bookingUrl: slot.bookingUrl,
        }));
        for (const slot of slots) assertSimulatorSlotProof(slot, offering!.id, date, search.durationMinutes, preference.course.timeZone);
        const count = await commitObservation({ search, lease, offering: claimedRecipe.offering, token: claimedRecipe.token, runId,
          outcome: slots.length ? "MATCH_FOUND" : "NO_MATCH", slots, observedAt: new Date(learned.result.observedAt), evidenceUrl: learned.result.sourceUrl,
          accessRecipeObservations: learnedRead!.observations });
        readerObservations.push(Date.parse(learned.result.observedAt));
        availableMatches += count;
        courseResults.push({ courseId: preference.courseId, courseName: preference.course.name, rank: preference.rank,
          outcome: count ? "MATCH_FOUND" : "NO_MATCH", availableMatches: count, bookingUrl: learned.result.sourceUrl });
      } catch {
        if (!await isSearchCheckLeaseCurrent(lease)) throw new SimulatorSearchLeaseLostError();
        if (claimedRecipe && claimedRecipe !== "busy") await prisma.courseOffering.updateMany({ where: { id: offering!.id, observationToken: claimedRecipe.token },
          data: { observationToken: null, observationExpiresAt: null } });
        retryNeeded = true;
        courseResults.push({ courseId: preference.courseId, courseName: preference.course.name, rank: preference.rank,
          outcome: "FETCH_FAILED", availableMatches: 0, bookingUrl: learned.result.sourceUrl });
      }
      return;
    }
    if (offering && (!offering.active || offering.publicAccessStatus === "NOT_PUBLIC" ||
        offering.monitoringState === "FINAL_TECHNICAL" || offering.monitoringState === "FINAL_IDENTITY" ||
        offering.automationEligibility === "BLOCKED")) {
      await prisma.$transaction(async transaction => {
        await lockCurrentSearch(transaction, search, lease);
        await transaction.$queryRaw(Prisma.sql`SELECT "id" FROM "CourseOffering" WHERE "id" = ${offering.id} FOR UPDATE`);
        const current = await transaction.courseOffering.findUniqueOrThrow({ where: { id: offering.id } });
        if (getSimulatorOfferingSourceFingerprint(current) !== getSimulatorOfferingSourceFingerprint(offering)) {
          throw new SimulatorObservationSupersededError("Simulator offering changed before its status check");
        }
        const factualDirect = current.verifiedAt && current.evidenceUrl &&
          (current.monitoringState === "FINAL_IDENTITY" || ["NOT_PUBLIC", "MEMBERS_ONLY"].includes(current.publicAccessStatus));
        const probe = await transaction.courseProbe.create({ data: { teeSearchId: search.id, courseId: preference.courseId, offeringId: offering.id,
          automationRunId: runId, outcome: "MANUAL_DIRECT", runtimeVersion: getAutomationRuntimeVersion(),
          rawSummary: { mode: "SIMULATOR", sourceFingerprint: getSimulatorOfferingSourceFingerprint(current),
            officialSiteOnly: true, ...(factualDirect ? { monitoringDisposition: "MANUAL_FINAL" } : {}) } } });
        await recordCourseSetupProbe(transaction, probe);
      });
      courseResults.push({ courseId: preference.courseId, courseName: preference.course.name, rank: preference.rank,
        outcome: "MANUAL_DIRECT", availableMatches: 0, bookingUrl: offering.bookingUrl ?? preference.course.website ?? undefined });
      return;
    }
    if (!offering || offering.kind !== "SIMULATOR" || !offering.active || offering.publicAccessStatus !== "PUBLIC" || !offering.bookingUrl ||
      !offering.verifiedAt || !offering.evidenceUrl ||
      !simulatorDurationsForSearch(search.durationMinutes, offering.supportedDurationsMinutes).length) {
      const source = preference.course.website ?? offering?.bookingUrl ?? null;
      const sourceCheck = !search.lastCheckedAt
        ? await checkSimulatorOfficialSource(source)
        : { outcome: source ? "NOT_CHECKED" as const : "SOURCE_MISSING" as const };
      const recorded = offering?.kind === "SIMULATOR" && offering.active && offering.publicAccessStatus !== "NOT_PUBLIC"
        ? await recordPendingSimulatorCheck({ search, lease, offering, runId, sourceCheck })
        : false;
      retryNeeded = true;
      courseResults.push({ courseId: preference.courseId, courseName: preference.course.name, rank: preference.rank,
        outcome: recorded ? "NEEDS_ADAPTER" : "CHECK_PENDING", availableMatches: 0, bookingUrl: offering?.bookingUrl ?? preference.course.website ?? undefined });
      return;
    }
    const opening = getSimulatorBookingOpening(date, offering, preference.course.timeZone);
    if (opening && opening > new Date()) {
      await prisma.$transaction(async transaction => {
        await lockCurrentSearch(transaction, search, lease);
        await transaction.$queryRaw(Prisma.sql`SELECT "id" FROM "CourseOffering" WHERE "id" = ${offering.id} FOR UPDATE`);
        const current = await transaction.courseOffering.findUniqueOrThrow({ where: { id: offering.id } });
        const currentFingerprint = getSimulatorOfferingSourceFingerprint(current);
        if (currentFingerprint !== getSimulatorOfferingSourceFingerprint(offering) ||
            !current.active || current.publicAccessStatus !== "PUBLIC" ||
            current.monitoringState === "FINAL_IDENTITY" || current.monitoringState === "FINAL_TECHNICAL" ||
            current.automationEligibility === "BLOCKED" || opening <= new Date()) {
          throw new SimulatorObservationSupersededError("Simulator booking window was superseded");
        }
        const probe = await transaction.courseProbe.create({ data: { teeSearchId: search.id, courseId: preference.courseId, offeringId: offering.id,
          automationRunId: runId, outcome: "NO_MATCH", runtimeVersion: getAutomationRuntimeVersion(), rawSummary: {
            mode: "SIMULATOR", sourceFingerprint: currentFingerprint, bookingWindowVerified: true,
            targetDate: date, bookingNotOpen: true, opensAt: opening.toISOString(),
          } } });
        await recordCourseSetupProbe(transaction, probe);
      });
      courseResults.push({ courseId: preference.courseId, courseName: preference.course.name, rank: preference.rank, outcome: "CHECK_PENDING", availableMatches: 0, bookingUrl: offering.bookingUrl });
      return;
    }
    const browser = offering.providerFamilyKey === browserFamily;
    const calendar = browser ? await readBrowserCalendar(offering, date, preference.course.timeZone) : null;
    if (browser && !calendar) {
      retryNeeded = true;
      waitingForSlot.add(preference.rank);
      courseResults.push({ courseId: preference.courseId, courseName: preference.course.name, rank: preference.rank,
        outcome: "CHECK_PENDING", availableMatches: 0, bookingUrl: offering.bookingUrl });
      return;
    }
    const claimed = await beginObservation(offering.id, search, lease);
    if (!claimed || claimed === "busy") {
      if (claimed === "busy") waitingForSlot.add(preference.rank);
      retryNeeded = true;
      courseResults.push({ courseId: preference.courseId, courseName: preference.course.name, rank: preference.rank,
        outcome: "CHECK_PENDING", availableMatches: 0, bookingUrl: offering.bookingUrl });
      return;
    }
    let providerFailure: unknown = null;
    let waitingForCapacity = false;
    try {
      if (!claimed.offering.bookingUrl || !claimed.offering.verifiedAt || !claimed.offering.evidenceUrl ||
        !simulatorDurationsForSearch(search.durationMinutes, claimed.offering.supportedDurationsMinutes).length) throw new Error("Simulator rental details changed");
      const providerBudget = Math.min(claimed.offering.observationExpiresAt!.getTime(), lease.expiresAt.getTime()) -
        Date.now() - OBSERVATION_COMMIT_RESERVE_MS;
      if (providerBudget <= 0) throw new Error("Simulator provider check has no remaining time");
      const signal = AbortSignal.timeout(providerBudget);
      const boundedFetch: typeof fetch = (input, init) => fetch(input, { ...init,
        signal: init?.signal ? AbortSignal.any([init.signal, signal]) : signal,
      });
      // The shared lease normalizer accepts known families or real hostnames;
      // synthetic mode prefixes would collapse every simulator into UNKNOWN.
      const host = new URL(claimed.offering.bookingUrl).hostname;
      const readOnce = () => runWithProviderRequestLease(host, async () => {
        waitingForCapacity = false;
        try {
          signal.throwIfAborted();
          const durations = simulatorDurationsForSearch(search.durationMinutes, claimed.offering.supportedDurationsMinutes, search.startTime, search.endTime);
          if (!durations.length) durations.push(...simulatorDurationsForSearch(search.durationMinutes,
            claimed.offering.supportedDurationsMinutes).slice(0, 1));
          const results = [];
          for (const durationMinutes of durations) {
            signal.throwIfAborted();
            const result = await fetchSimulatorAvailability({ offering: { ...claimed.offering, bookingUrl: claimed.offering.bookingUrl! },
              date, durationMinutes,
              partySize: ["FIVE_IRON", "TENFORE_BAYS", "TEEITUP_SIMULATOR", "PASSFACTORY"].includes(claimed.offering.providerFamilyKey ?? "")
                ? search.players : 1, timeZone: preference.course.timeZone }, boundedFetch);
            signal.throwIfAborted();
            for (const slot of result.slots) assertSimulatorSlotProof(slot, claimed.offering.id, date, durationMinutes, preference.course.timeZone);
            results.push(result);
          }
          return { complete: results.every(result => result.complete), slots: results.flatMap(result => result.slots),
            observedAt: results.length ? new Date(Math.min(...results.map(result => result.observedAt.getTime()))) : new Date(),
            evidenceUrl: results[0]?.evidenceUrl ?? claimed.offering.evidenceUrl! };
        } catch (error) {
          if (!signal.aborted) providerFailure = error;
          throw error;
        }
      });
      // Wait through short bursts of browser work. Only an unclaimed lease
      // gets another turn. Never replay a provider read or extend its deadline.
      waitingForCapacity = true;
      if (calendar && (claimed.offering.monitoringVerifiedAt?.getTime() !== +calendar.observedAt ||
          getSimulatorOfferingSourceFingerprint(claimed.offering) !== getSimulatorOfferingSourceFingerprint(offering))) {
        throw new SimulatorObservationSupersededError("Simulator calendar changed");
      }
      const read = calendar ? { acquired: true as const, value: calendar }
        : await readWhenSimulatorSlotOpens(readOnce, signal, search.preferences.length > 1);
      if (!read.acquired) {
        if (!signal.aborted) waitingForSlot.add(preference.rank);
        throw new Error("Simulator provider is busy");
      }
      const result = read.value;
      if (!result.complete) throw new Error("Simulator calendar is incomplete");
      const sessions = result.slots.map(slot => ({ ...slot, startsAt: slot.startsAt.toISOString(), endsAt: slot.endsAt.toISOString(), capacity: slot.maxPartySize }));
      const matching = filterSimulatorSessionsForSearch({ date, startTime: search.startTime, endTime: search.endTime, players: search.players,
        durationMinutes: search.durationMinutes, preferredOfferings: [{ offeringId: offering.id, rank: preference.rank }] }, sessions, preference.course.timeZone);
      const matchingSessions = new Set(matching);
      const slots = result.slots.filter((slot, index) => matchingSessions.has(sessions[index]) && slot.startsAt > new Date());
      const count = await commitObservation({ search, lease, offering: claimed.offering, token: claimed.token, runId,
        outcome: slots.length ? "MATCH_FOUND" : "NO_MATCH", slots, observedAt: result.observedAt, evidenceUrl: result.evidenceUrl });
      if (calendar) readerObservations.push(+calendar.observedAt);
      availableMatches += count;
      courseResults.push({ courseId: preference.courseId, courseName: preference.course.name, rank: preference.rank, outcome: count ? "MATCH_FOUND" : "NO_MATCH", availableMatches: count, bookingUrl: offering.bookingUrl });
    } catch (error) {
      retryNeeded = true;
      if (error instanceof SimulatorObservationSupersededError) {
        if (!(await isSearchCheckLeaseCurrent(lease))) throw error;
        if (calendar) await prisma.courseOffering.updateMany({ where: { id: offering.id, observationToken: claimed.token },
          data: { observationToken: null, observationExpiresAt: null } });
        courseResults.push({ courseId: preference.courseId, courseName: preference.course.name, rank: preference.rank,
          outcome: "CHECK_PENDING", availableMatches: 0, bookingUrl: claimed.offering.bookingUrl ?? undefined });
        return;
      }
      try {
        await commitObservation({ search, lease, offering: claimed.offering, token: claimed.token, runId,
          outcome: error instanceof SimulatorAvailabilityError && error.code === "UNSUPPORTED_PROVIDER" ? "NEEDS_ADAPTER" : "FETCH_FAILED",
          failureStage: waitingForCapacity ? "CAPACITY" : providerFailure ? "PROVIDER" : "OBSERVATION",
          slots: [], observedAt: new Date(), evidenceUrl: claimed.offering.evidenceUrl ?? offering.evidenceUrl });
      } catch (failure) {
        if (!(failure instanceof SimulatorObservationSupersededError) || !(await isSearchCheckLeaseCurrent(lease))) throw failure;
        courseResults.push({ courseId: preference.courseId, courseName: preference.course.name, rank: preference.rank,
          outcome: "CHECK_PENDING", availableMatches: 0, bookingUrl: claimed.offering.bookingUrl ?? undefined });
        return;
      }
      const outcome = error instanceof SimulatorAvailabilityError && error.code === "UNSUPPORTED_PROVIDER" ? "NEEDS_ADAPTER" : "FETCH_FAILED";
      let learning = false;
      try { learning = await queueFailedSimulatorDiscovery(search, preference, outcome, providerFailure); }
      catch { /* Admission failure must not suppress another venue's check or delivery. */ }
      courseResults.push({ courseId: preference.courseId, courseName: preference.course.name, rank: preference.rank,
        outcome: learning ? "CHECK_PENDING" : outcome,
        availableMatches: 0, bookingUrl: offering.bookingUrl });
    }
  }
  await runProviderFamilyTasks(search.preferences, simulatorProviderLane, async preference => {
    try {
      await checkPreference(preference);
    } catch (error) {
      // Await the already-running sibling, but stop new venues and delivery if
      // the shared search lease changed. Offering-specific faults stay local.
      if (error instanceof SimulatorSearchLeaseLostError || !await isSearchCheckLeaseCurrent(lease)) throw error;
      retryNeeded = true;
      courseResults.push({ courseId: preference.courseId, courseName: preference.course.name, rank: preference.rank,
        outcome: error instanceof SimulatorObservationSupersededError ? "CHECK_PENDING" : "FETCH_FAILED",
        availableMatches: 0, bookingUrl: preference.offering?.bookingUrl ?? preference.course.website ?? undefined });
    }
  });
  courseResults.sort((left, right) => (left.rank ?? 0) - (right.rank ?? 0));
  const matches = await getCurrentSimulatorMatches(search);
  const matchedOfferingIds = new Set(matches.map(match => match.offeringId));
  const pendingMatches = matches.filter(match => match.alertStatus === "PENDING");
  const pendingOfferingIds = new Set(pendingMatches.map(match => match.offeringId));
  const statusResults = courseResults.map(result => result.outcome === "MATCH_FOUND" &&
    !search.preferences.some(preference => preference.courseId === result.courseId && matchedOfferingIds.has(preference.offeringId))
    ? { ...result, outcome: "CHECK_PENDING" as const } : result);
  const satisfiesStatusReport = statusResults.length === search.preferences.length &&
    statusResults.every(result => result.outcome === "MATCH_FOUND") &&
    search.preferences.every(preference => pendingOfferingIds.has(preference.offeringId));
  const summaryDeadline = !satisfiesStatusReport && pendingReaders.size
    ? simulatorSummaryDeadline(buildSimulatorStatusReport(search, statusResults).venues, pendingReaders,
        search.setupStartedAt ?? search.createdAt, new Date(), search.statusEmailSentAt ? readerObservations : undefined)
    : null;
  if (!satisfiesStatusReport && !summaryDeadline) {
    // Save the per-venue status before an independent recipient's match retry can fail.
    await prepareSimulatorStatus(search, lease, statusResults);
  }
  let alerted = 0;
  const deliveryFailures: unknown[] = [];
  try {
    alerted = await deliverSimulatorMatches(search, lease, pendingMatches, statusResults, satisfiesStatusReport);
  } catch (error) {
    deliveryFailures.push(error);
  }
  try {
    await retrySimulatorStatusDeliveries(search, lease);
  } catch (error) {
    deliveryFailures.push(error);
  }
  if (deliveryFailures.length) throw deliveryFailures[0];
  const capacityRetryAt = simulatorCapacityRetryAt(search.cadenceMinutes, courseResults, waitingForSlot, new Date());
  const retryAt = summaryDeadline && (!capacityRetryAt || summaryDeadline < capacityRetryAt)
    ? summaryDeadline : capacityRetryAt;
  return { searchId: search.id, outcome: retryNeeded ? "failed" : "success", courseResults, availableMatches, newlyAlertedMatches: alerted,
    ...(readerObservations.length ? { oldestReaderObservation: new Date(Math.min(...readerObservations)) } : {}),
    supportRetryNeeded: retryNeeded, supportRetryAt: retryNeeded
      ? retryAt ?? new Date(Date.now() + (await isDiscoveryPilotSearch(search.id) ? 60_000 : 15 * 60_000))
      : null };
}

async function getCurrentSimulatorMatches(search: ActiveAutomationSearch) {
  const candidates = await prisma.teeTimeMatch.findMany({ where: { teeSearchId: search.id, offeringId: { not: null }, availabilityStatus: "AVAILABLE", startsAt: { gt: new Date() } }, include: { offering: true, course: true }, orderBy: { startsAt: "asc" } });
  return candidates.filter(match => isCurrentSimulatorMatch(match, new Date()) &&
    match.endsAt && simulatorDurationMatches(search.durationMinutes, (match.endsAt.getTime() - match.startsAt.getTime()) / 60_000) &&
    search.preferences.some(preference => preference.offeringId === match.offeringId));
}

async function deliverSimulatorMatches(search: ActiveAutomationSearch, lease: SearchCheckLease,
  matches: Awaited<ReturnType<typeof getCurrentSimulatorMatches>>,
  results: SearchCheckResult["courseResults"], satisfiesStatusReport: boolean) {
  const recipients = [search.user.email, ...search.additionalEmails];
  if (matches.length) {
    const checkedAt = new Date();
    const refs = matches.map(match => ({ matchId: match.id, availabilityCycle: match.availabilityCycle }));
    await prepareRecipientMatchDeliveryGroups({ searchId: search.id, alertGeneration: search.alertGeneration, checkLeaseToken: lease.token,
      ownerRecipient: search.user.email, recipients, sourceGroupKey: `simulator:${createHash("sha256").update(JSON.stringify(refs)).digest("hex")}`,
      payload: { schemaVersion: 3, mode: "SIMULATOR", checkedAt: checkedAt.toISOString(), matchIds: matches.map(match => match.id), matchRefs: refs, displayMatchIds: matches.map(match => match.id),
        ...(satisfiesStatusReport ? {
          satisfiesStatusReport: true, statusSnapshot: toSearchEmailJson(buildSimulatorStatusReport(search, results)),
        } : {}),
        matchReport: toSearchEmailJson({ mode: "SIMULATOR", durationMinutes: search.durationMinutes, targetDate: search.date.toISOString().slice(0, 10), startTime: search.startTime, endTime: search.endTime,
          players: search.players, userTimeZone: search.userTimeZone, matches: matches.map(match => ({ matchId: match.id, availabilityCycle: match.availabilityCycle,
            mode: "SIMULATOR", offeringId: match.offeringId, courseId: match.courseId, courseName: match.course.name, courseAddress: match.course.address,
            courseRank: search.preferences.find(preference => preference.offeringId === match.offeringId)?.rank, courseTimeZone: match.course.timeZone,
            startsAt: match.startsAt.toISOString(), endsAt: match.endsAt?.toISOString(), availableSpots: 1,
            bookingUrl: match.bookingUrl, resourceId: match.resourceId, productId: match.productId, isNew: true })) }) }
    });
  }
  const groups = await listRetryableSearchEmailDeliveryGroups({ searchId: search.id, alertGeneration: search.alertGeneration });
  let sent = 0;
  for (const group of groups.filter(group => group.kind === "MATCH")) {
    await drainSearchEmailDeliveryGroup({ searchId: search.id, alertGeneration: search.alertGeneration, checkLeaseToken: lease.token, kind: "MATCH", groupKey: group.groupKey,
      send: async ({ recipient, idempotencyKey, payload, assertCurrentDelivery }) => {
        const report = await hydrateMatchAlertPayload({ searchId: search.id, alertGeneration: search.alertGeneration, payload });
        await assertCurrentDelivery();
        return sendTeeTimeAlert({ ...report, searchId: search.id, to: recipient, stableIdempotencyKey: idempotencyKey });
      }
    });
    const final = await finalizeSearchEmailDeliveryGroup({ searchId: search.id, alertGeneration: search.alertGeneration, kind: "MATCH", groupKey: group.groupKey });
    if (final.ownerSent) sent += final.retainedMatchCount;
  }
  return sent;
}

function buildSimulatorStatusReport(search: ActiveAutomationSearch, results: SearchCheckResult["courseResults"]) {
  const report = { mode: "SIMULATOR", kind: search.statusEmailSentAt ? "daily" : "setup", targetDate: search.date.toISOString().slice(0, 10),
    startTime: search.startTime, endTime: search.endTime, durationMinutes: search.durationMinutes, players: search.players,
    userTimeZone: search.userTimeZone, venues: search.preferences.map(preference => {
      const result = results.find(result => result.courseId === preference.courseId);
      const offering = preference.offering;
      const opening = offering ? getSimulatorBookingOpening(search.date.toISOString().slice(0, 10), offering, preference.course.timeZone) : null;
      const officialUrl = getSafeOfficialBookingUrl(offering?.bookingUrl) ?? getSafeOfficialBookingUrl(preference.course.website);
      return { offeringId: preference.offeringId, courseId: preference.courseId, courseName: preference.course.name,
        courseRank: preference.rank, courseAddress: preference.course.address,
        ...(officialUrl ? { bookingUrl: officialUrl } : {}),
        ...(offering ? { sourceFingerprint: getSimulatorOfferingSourceFingerprint(offering) } : {}),
        availability: result?.outcome === "MANUAL_DIRECT" ? "OFFICIAL_SITE_ONLY"
          : result?.outcome === "NEEDS_ADAPTER" ? "SUPPORT_PENDING"
          : result?.outcome === "FETCH_FAILED" ? "UNAVAILABLE"
          : result?.outcome === "MATCH_FOUND" ? "MATCH_FOUND"
          : result?.outcome === "NO_MATCH" ? "NO_MATCH"
          : result?.outcome === "CHECK_PENDING" && offering?.publicAccessStatus === "PUBLIC" &&
            offering.verifiedAt && offering.evidenceUrl && simulatorDurationsForSearch(search.durationMinutes, offering.supportedDurationsMinutes).length > 0 &&
            opening && opening > new Date() ? "BOOKING_NOT_OPEN" : "CHECK_PENDING" };
    }) };
  return report;
}

async function prepareSimulatorStatus(search: ActiveAutomationSearch, lease: SearchCheckLease, results: SearchCheckResult["courseResults"]) {
  const report = buildSimulatorStatusReport(search, results);
  const prior = unwrapAlertGenerationStatusSnapshot(search.statusEmailSnapshot);
  const priorVenues = prior && typeof prior === "object" && "venues" in prior
    ? (prior as { venues: unknown }).venues : undefined;
  // A recurring browser read is progress, not a monitoring-status change.
  // Compare its unchanged source with the last announced status. If another
  // venue materially changed, the real report still describes pending work;
  // no old availability is substituted into an email or persisted evidence.
  const comparisonVenues = preserveSimulatorStatusDuringProgress(report.venues, priorVenues);
  if (search.statusEmailSentAt && (!Array.isArray(priorVenues) || canonicalSearchEmailJson(priorVenues) === canonicalSearchEmailJson(comparisonVenues))) return;
  const kind = search.statusEmailSentAt ? "MONITORING_STATUS_UPDATE" as const : "SETUP" as const;
  const groupKey = kind === "SETUP" ? `simulator:setup:${search.alertGeneration}`
    : `simulator:status:${search.alertGeneration}:${createHash("sha256").update([
      search.statusEmailSentAt!.toISOString(), canonicalSearchEmailJson(report.venues),
    ].join("|")).digest("hex")}`;
  const prepared = await prepareSearchEmailDeliveryGroup({ searchId: search.id, alertGeneration: search.alertGeneration, checkLeaseToken: lease.token,
    kind, groupKey, ownerRecipient: search.user.email, recipients: [search.user.email, ...search.additionalEmails],
    payload: { schemaVersion: 3, mode: "SIMULATOR", checkedAt: new Date().toISOString(), statusReport: toSearchEmailJson(report), statusSnapshot: toSearchEmailJson(report) } });
  if (!prepared.prepared) return;
}

async function retrySimulatorStatusDeliveries(search: ActiveAutomationSearch, lease: SearchCheckLease) {
  const groups = await listRetryableSearchEmailDeliveryGroups({ searchId: search.id, alertGeneration: search.alertGeneration });
  for (const group of groups.filter(group => group.kind === "SETUP" || group.kind === "MONITORING_STATUS_UPDATE")) {
  await drainSearchEmailDeliveryGroup({ searchId: search.id, alertGeneration: search.alertGeneration, checkLeaseToken: lease.token, kind: group.kind, groupKey: group.groupKey,
    send: async ({ recipient, idempotencyKey, payload, assertCurrentDelivery }) => {
      const status = hydrateSimulatorStatusPayload(payload);
      await assertCurrentDelivery();
      return sendSimulatorStatusEmail({ ...status, to: recipient, searchId: search.id, stableIdempotencyKey: idempotencyKey });
    } });
  await finalizeSearchEmailDeliveryGroup({ searchId: search.id, alertGeneration: search.alertGeneration, kind: group.kind, groupKey: group.groupKey });
  }
}
