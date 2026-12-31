import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { claimProviderSlot, GLOBAL_PROVIDER_REQUEST_KEY } from "@/lib/automation/provider-request-lease";
import { hasSimulatorSupportOwnership } from "@/lib/automation/simulator-support-incidents";
import { DiscoveryConflictError } from "@/lib/course-discovery/service";
import { getSimulatorOfferingSourceFingerprint as fingerprint } from "./source-fingerprint";
import { isSimulatorModeEnabled } from "./config";
import {
  addDays,
  browserFamily,
  calendarLeaseMs,
  calendars,
  calendarReport,
  localIsoDay,
  validCalendarDays,
  type CalendarJob,
} from "./browser-calendar";
import { calendarRecoveryVersion, confirmCalendarPair } from "./calendar-recovery";
import { calendarFirstReturn, calendarReaderTransition } from "./calendar-reader-transition";
import { getAutomationRuntimeVersion } from "@/lib/automation/runtime-version";
import { eligibleCalendar } from "./browser-calendar-availability";
import { calendarCoverageGap, calendarCoverageGapOutcome, calendarCoverageGapVersion } from "./calendar-coverage-gap";
import { calendarFailureVersion, calendarRestoration, calendarRestorationOutcome, calendarRestorationVersion } from "./calendar-restoration";

export { calendarFailureVersion };
const include = { course: { select: { timeZone: true } }, publicCalendar: true } as const;

export async function nextPublicCalendar(): Promise<{ job: CalendarJob | null; retryCalendar?:true; calendarDueInMs?:number }> {
  if (!isSimulatorModeEnabled()) return { job: null };
  const candidates = await prisma.courseOffering.findMany({
    where: {
      kind: "SIMULATOR",
      active: true,
      providerFamilyKey: browserFamily,
      publicAccessStatus: "PUBLIC",
      bookingUrl: { in: Object.values(calendars).map((v) => v.booking) },
    },
    select: { id: true, monitoringState:true, monitoringMode:true, monitoringVerifiedAt:true, lastFailureAt:true,
      publicCalendar: { select: { nextCheckAt: true, observedAt:true, failure:true, leaseExpiresAt:true } } },
    take: 8,
  });
  candidates.sort(
    (a, b) => (a.publicCalendar?.nextCheckAt.getTime() ?? 0) - (b.publicCalendar?.nextCheckAt.getTime() ?? 0),
  );
  let retryCalendar=false;
  for (const candidate of candidates) {
    const calendar=candidate.publicCalendar;
    const until=calendar ? +calendar.nextCheckAt-Date.now() : 0;
    if (calendar && until>0) {
      // Empty polls normally sleep 30s and may then wait another 15s for
      // a tick. Give the reader a relative wake hint for the nearest
      // healthy refresh or post-failure confirmation. A wake still needs a lease.
      const confirming = candidate.monitoringState === "VERIFYING" && candidate.monitoringVerifiedAt &&
        candidate.lastFailureAt && candidate.monitoringVerifiedAt < candidate.lastFailureAt &&
        calendar.observedAt && calendar.observedAt > candidate.lastFailureAt;
      if (!retryCalendar && until<=45_000 && candidate.monitoringMode==="AUTOMATIC" &&
          (candidate.monitoringState==="HEALTHY" || confirming) && calendar.failure===null && !calendar.leaseExpiresAt)
        return {job:null,calendarDueInMs:until};
      break;
    }
    const job = await prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw(Prisma.sql`SELECT id FROM "CourseOffering" WHERE id=${candidate.id} FOR UPDATE`);
        const row = await tx.courseOffering.findUnique({ where: { id: candidate.id }, include });
        const now = new Date();
        if (!row || (row.publicCalendar && row.publicCalendar.nextCheckAt > now)) return null;
        const expired = row.observationToken && row.observationExpiresAt && row.observationExpiresAt < now;
        const key = eligibleCalendar(expired ? { ...row, observationToken: null } : row, row.course.timeZone, now);
        if (!key || (await hasSimulatorSupportOwnership(tx, row.id))) return null;
        // A crashed search must not block refresh forever. Recover only an expired token under this row lock.
        if (expired)
          await tx.courseOffering.update({
            where: { id: row.id },
            data: { observationToken: null, observationExpiresAt: null },
          });
        const today = localIsoDay(now);
        // Read the same rolling week for every venue without inspecting customer requests.
        const dates = Array.from({ length: 7 }, (_, day) => addDays(today, day));
        const token = randomUUID(),
          expires = new Date(+now + calendarLeaseMs);
        const slot = await claimProviderSlot(tx, new URL(calendars[key].root).hostname, true, token, now, expires, "calendar");
        if (!slot) return {retryCalendar:true as const};
        const claim = {
          leaseToken: token,
          leaseStartedAt: now,
          leaseExpiresAt: expires,
          leaseSource: fingerprint(row),
          nextCheckAt: expires,
          requestedDates: dates,
        };
        await tx.simulatorCalendar.upsert({
          where: { offeringId: row.id },
          create: { offeringId: row.id, ...claim },
          update: claim,
        });
        return { key, offeringId: row.id, dates, leaseToken: token, deadline: expires.toISOString() };
      },
      { timeout: 10000 },
    );
    if (job && "retryCalendar" in job) retryCalendar=true;
    else if (job) return { job };
  }
  return retryCalendar?{job:null,retryCalendar:true}:{job:null};
}

export async function settlePublicCalendar(input: z.infer<typeof calendarReport>) {
  const { job, version, result } = input;
  if (!isSimulatorModeEnabled()) throw new DiscoveryConflictError();
  return prisma.$transaction(
    async (tx) => {
      await tx.$queryRaw(Prisma.sql`SELECT id FROM "CourseOffering" WHERE id=${job.offeringId} FOR UPDATE`);
      const row = await tx.courseOffering.findUnique({ where: { id: job.offeringId }, include });
      const state = row?.publicCalendar,
        now = new Date();
      if (
        !row ||
        !state ||
        !state.leaseStartedAt ||
        state.leaseToken !== job.leaseToken ||
        !state.leaseExpiresAt ||
        state.leaseExpiresAt <= now ||
        state.leaseExpiresAt.toISOString() !== job.deadline ||
        state.requestedDates.join() !== job.dates.join() ||
        eligibleCalendar(row, row.course.timeZone, now) !== job.key ||
        state.leaseSource !== fingerprint(row) ||
        (await hasSimulatorSupportOwnership(tx, row.id))
      )
        throw new DiscoveryConflictError();
      const days = "days" in result ? result.days : null;
      if (
        days &&
        (!days.every((d) => job.dates.includes(d.date)) ||
          !validCalendarDays(
            job.key,
            days.map((d) => d.date),
            days,
          ))
      )
        throw new DiscoveryConflictError();
      const freed = await tx.providerRequestLease.deleteMany({
        where: {
          leaseToken: job.leaseToken,
          leaseExpiresAt: { gt: now },
          providerFamilyKey: { in: [new URL(calendars[job.key].root).hostname, GLOBAL_PROVIDER_REQUEST_KEY] },
        },
      });
      if (freed.count !== 2) throw new DiscoveryConflictError();
      // The old result can expire while the browser read is in flight. Measure
      // at server acceptance, even when the new lease began before that expiry.
      const acceptedAt=new Date();
      const coverageGap=days && calendarCoverageGap(row,state,job.key,version,acceptedAt);
      // Timestamp from the server immediately before the browser read. A
      // failure replaces all previous starts rather than renewing them.
      const observedAt = state.leaseStartedAt;
      const pair = days && confirmCalendarPair(row, state, job.key, version, observedAt, days);
      const alreadyVerified = row.monitoringState === "HEALTHY" && !!row.monitoringVerifiedAt &&
        (!row.lastFailureAt || row.lastFailureAt < row.monitoringVerifiedAt) &&
        state.sourceFingerprint === state.leaseSource;
      // Preserve the first failure in each outage before the next good read
      // replaces it. Never store a provider response, URL, or device token.
      if ("failure" in result && !state.failure) {
        await tx.automationRun.create({ data: {
          promptVersion: calendarFailureVersion, runtimeVersion: getAutomationRuntimeVersion(),
          auditSchemaVersion: 1, status: "COMPLETED", outcome: "public_calendar_read_failed",
          startedAt: observedAt, completedAt: acceptedAt, audit: {
            offeringId: row.id, calendar: job.key, failure: result.failure, readerVersion: version,
            sourceFingerprint: state.leaseSource, previousObservedAt: state.observedAt?.toISOString() ?? null,
            revision: row.monitoringRevision,
            priorVerifiedAt: state.sourceFingerprint === state.leaseSource ? row.monitoringVerifiedAt?.toISOString() ?? null : null,
          },
        } });
      }
      // After a previously healthy calendar responds again, schedule one
      // confirmation a minute after acceptance. Preserve first enrollment,
      // failure backoff and normal polling. Each read acquires its own slot.
      const recovering = days && state.failure && row.monitoringState === "DEGRADED_RETRYING" &&
        row.monitoringVerifiedAt && state.sourceFingerprint === state.leaseSource;
      if (recovering && days && row.lastFailureAt && row.monitoringVerifiedAt && row.monitoringVerifiedAt < row.lastFailureAt) {
        const first = calendarFirstReturn({
          offeringId: row.id, source: state.leaseSource, revision: row.monitoringRevision,
          observedAt: +observedAt, dates: days.map(day => day.date),
          lastFailure: +row.lastFailureAt, readerVersion: version,
        }, acceptedAt, getAutomationRuntimeVersion());
        if (first) await tx.automationRun.create({ data: first });
      }
      // A new reader needs its own second observation. Use the existing
      // confirmation cadence once when it matches the deployed release.
      // A different build or a missing transition record cannot accelerate it.
      const confirming = row.monitoringState === "VERIFYING" && row.lastFailureAt && row.monitoringVerifiedAt &&
        row.monitoringVerifiedAt < row.lastFailureAt && state.observedAt && row.lastFailureAt < state.observedAt &&
        state.sourceFingerprint === state.leaseSource;
      const change = days && !state.failure && state.readerVersion !== version && state.observedAt &&
        state.observedAt < observedAt && (confirming || (alreadyVerified && +row.monitoringVerifiedAt! === +state.observedAt))
        ? calendarReaderTransition({
          offeringId: row.id, source: state.leaseSource, revision: row.monitoringRevision,
          observedAt: +observedAt, dates: days.map(day => day.date),
          previousVersion: state.readerVersion, readerVersion: version,
          ...(row.lastFailureAt && { lastFailure: +row.lastFailureAt }),
        }, acceptedAt, getAutomationRuntimeVersion()) : null;
      const nextCheckAt = recovering || change?.runtimeVersion === version ? new Date(+acceptedAt + 60_000)
        : new Date(+observedAt + (days && (alreadyVerified || pair) ? 180_000 : 210_000));
      await tx.simulatorCalendar.update({
        where: { offeringId: row.id },
        data: {
          nextCheckAt,
          leaseToken: null,
          leaseStartedAt: null,
          leaseExpiresAt: null,
          leaseSource: null,
          requestedDates: [],
          readerVersion: version,
          sourceFingerprint: state.leaseSource,
          observedAt,
          days: days ?? Prisma.DbNull,
          failure: "failure" in result ? result.failure : null,
        },
      });
      await tx.courseOffering.update({
        where: { id: row.id },
        data: days && (alreadyVerified || pair)
          ? {
              automationEligibility: "ALLOWED",
              monitoringState: "HEALTHY",
              monitoringVerifiedAt: observedAt,
            }
          : days ? { monitoringState: "VERIFYING" } : { monitoringState: "DEGRADED_RETRYING", lastFailureAt: now },
      });
      // Only close detached engineering incidents. Active demand has a
      // separate workflow and must prove recovery on the user's own date.
      const detached = { offeringId: row.id, offering: {
        preferences: { none: { teeSearch: { status: { in: ["ACTIVE", "PAUSED"] as ("ACTIVE" | "PAUSED")[] } } } },
        discoveryJobs: { none: { activeTargetKey: { not: null } } },
      } };
      if (pair && !alreadyVerified) {
        const closed = await tx.simulatorSupportIncident.updateMany({
          where: { ...detached, status:"AUTO_INVESTIGATING", resolvedAt:null,
            reason:{ in:["DISCOVERY_CODE_REPAIR","PUBLIC_CALENDAR_FAILED"] } },
          data: { status:"RESOLVED", resolvedAt:now, retryAt:null },
        });
        if (closed.count) await tx.automationRun.create({ data: {
          promptVersion:calendarRecoveryVersion, runtimeVersion:getAutomationRuntimeVersion(),
          status:"COMPLETED", completedAt:now, outcome:"public_calendar_verified", audit:pair,
        } });
        else {
          // Zero closures can also mean an active alert or a protected incident.
          // Recheck the detached scope before recording a calendar-only recovery.
          const runtimeVersion = getAutomationRuntimeVersion();
          const audit = await calendarRestoration(tx, row, job.key, pair, acceptedAt, runtimeVersion);
          if (audit && await tx.courseOffering.findFirst({
            where: { id: row.id, monitoringRevision: row.monitoringRevision, monitoringState: "HEALTHY",
              monitoringVerifiedAt: observedAt, lastFailureAt: row.lastFailureAt,
              simulatorSupportIncident: null, ...detached.offering },
            select: { id: true },
          })) await tx.automationRun.create({ data: {
            promptVersion: calendarRestorationVersion, runtimeVersion, auditSchemaVersion: 1,
            status: "COMPLETED", startedAt: observedAt, completedAt: acceptedAt, outcome: calendarRestorationOutcome, audit,
          } });
        }
      } else if (!days) {
        await tx.simulatorSupportIncident.updateMany({
          where:{ ...detached, status:"RESOLVED", reason:{ in:["DISCOVERY_CODE_REPAIR","PUBLIC_CALENDAR_FAILED"] } },
          data:{ status:"AUTO_INVESTIGATING", reason:"PUBLIC_CALENDAR_FAILED", firstSeenAt:now, resolvedAt:null, retryAt:now },
        });
      }
      if (change) await tx.automationRun.create({ data: change });
      if (coverageGap) await tx.automationRun.create({data:{
        promptVersion:calendarCoverageGapVersion,runtimeVersion:getAutomationRuntimeVersion(),auditSchemaVersion:1,
        startedAt:acceptedAt,completedAt:acceptedAt,status:"COMPLETED",outcome:calendarCoverageGapOutcome,audit:coverageGap,
      }});
      return { accepted: true };
    },
    { timeout: 10000 },
  );
}
