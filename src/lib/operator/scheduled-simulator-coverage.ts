import type { SimulatorCalendar } from "@prisma/client";
import type { MonitoringPair } from "@/lib/automation/monitoring-pairs";
import {
  healthyProgressCalendar, maxSampleGap, originalCalendarEvidence, progressVersion,
  sampleSchema, type Progress,
} from "@/lib/automation/responder-progress";
import { recurringHistoryLimit } from "@/lib/automation/responder-progress-recurring";
import { readSimulatorSnapshot } from "@/lib/automation/responder-simulator-snapshot";
import {
  recentSimulatorChecks, revalidationLeaseMs, revalidationMaxAgeMs,
  revalidationReceiptSchema, revalidationVersion, type RevalidationCurrentOffering,
} from "@/lib/automation/simulator-revalidation-observation";
import { prisma } from "@/lib/prisma";
import { browserFamily, calendarLeaseMs } from "@/lib/simulators/browser-calendar";
import { getSimulatorOfferingSourceFingerprint } from "@/lib/simulators/source-fingerprint";
import { previousCalendarReads, type TransitionCandidate } from "@/lib/simulators/calendar-reader-transition";

type Offering = RevalidationCurrentOffering & { publicCalendar: SimulatorCalendar | null };
type Report = { startedAt: Date; completedAt: Date | null; audit: unknown };

function report(row: Report | undefined, cutoff: number, read?: { start: number; end: number }) {
  const sample = sampleSchema.safeParse(row?.audit).data;
  // A progress sample can be committed while this query is in flight. Only
  // its write may cross the cutoff. The sample and all provider observations
  // must already exist at the original cutoff. Never backfill older reports.
  const concurrentWrite = read && row?.completedAt &&
    +row.completedAt >= read.start && +row.completedAt <= read.end;
  if (!row?.completedAt || !sample?.venueCoverage || sample.evidenceVersion !== 6 ||
      !/^[a-f0-9]{64}$/.test(sample.cohort) || sample.checked !== +row.startedAt ||
      sample.checked > +row.completedAt || sample.checked > cutoff ||
      (+row.completedAt > cutoff && !concurrentWrite) ||
      cutoff - sample.checked > maxSampleGap) return null;
  const { simulators, outdoor } = sample.venueCoverage;
  if (new Set(simulators).size !== simulators.length || simulators.some(id => outdoor.includes(id))) return null;
  return sample;
}

function calendarPair(row: Offering, latest: Progress, previous: Progress | null, now: Date,
  updates: TransitionCandidate[]): MonitoringPair | undefined {
  const state = row.publicCalendar, zone = row.course.timeZone;
  if (!state?.observedAt || !healthyProgressCalendar(row, state, zone, +now)) return;
  const retained = latest.venueCoverage?.calendarReads.filter(r => r.offeringId === row.id);
  if (retained?.length !== 1 || retained[0].observedAt > +state.observedAt) return;

  // The live snapshot may still be the one sampled by the newest report.
  // In that case validate it at both cutoffs, using the preceding report for
  // the first read. Never let a second report turn one read into a pair.
  const same = retained[0].observedAt === +state.observedAt;
  const prior = same ? previous : latest;
  if (prior && prior.cohort !== latest.cohort) return;
  const proof = originalCalendarEvidence(row, state, zone, same ? latest.checked : +now, prior, []);
  const first = prior?.venueCoverage?.calendarReads.find(r => r.offeringId === row.id);
  if (!proof) return;
  if (same && (retained[0].source !== proof.read.source || retained[0].revision !== proof.read.revision ||
      retained[0].readerVersion !== proof.read.readerVersion ||
      retained[0].dates.join() !== proof.read.dates.join())) return;
  if (proof.transition) updates.push(proof.transition);
  if (!proof.paired || !first || first.readerVersion !== proof.read.readerVersion) return;
  return { first: new Date(first.observedAt), last: state.observedAt };
}

async function scheduledRentals(rows: Offering[], now: Date, pairs: Map<string, MonitoringPair>) {
  if (!rows.length) return;
  const recipeIds = rows.flatMap(row => row.activeAccessRecipeId ? [row.activeAccessRecipeId] : []);
  const [history, recipes] = await Promise.all([
    prisma.automationRun.findMany({
      where: {
        promptVersion: revalidationVersion, status: { in: ["COMPLETED", "FAILED"] },
        startedAt: { gte: new Date(+now - revalidationMaxAgeMs - revalidationLeaseMs), lte: now },
        OR: rows.map(row => ({ audit: { path: ["offeringId"], equals: row.id } })),
      },
      orderBy: [{ completedAt: "desc" }, { id: "desc" }], take: recurringHistoryLimit,
      select: { id: true, status: true, outcome: true, runtimeVersion: true, startedAt: true, completedAt: true, audit: true },
    }),
    recipeIds.length ? prisma.courseAccessRecipe.findMany({
      where: { id: { in: recipeIds } },
      select: { id: true, courseId: true, offeringId: true, hash: true },
    }) : [],
  ]);
  for (const row of rows) {
    // Keep malformed or failed receipts in sequence. Only the shared
    // validator may look through capacity contention to an unexpired pair.
    const runs = history.filter(({ audit }) => audit && typeof audit === "object" &&
      !Array.isArray(audit) && audit.offeringId === row.id);
    const { verifiedRun } = recentSimulatorChecks(runs, row, now);
    const run = runs.find(r => r.id === verifiedRun);
    if (!run?.completedAt || runs.some(other => other !== run &&
        other.completedAt?.getTime() === run.completedAt?.getTime())) continue;
    const receipt = revalidationReceiptSchema.parse(run.audit);
    if (receipt.reason || receipt.revision + (receipt.restore ? 1 : 0) !== row.monitoringRevision) continue;
    if (row.activeAccessRecipeId) {
      if (receipt.transport !== "LOCAL_RECIPE" || !recipes.some(recipe => recipe.id === row.activeAccessRecipeId &&
          recipe.courseId === row.courseId && recipe.offeringId === row.id && recipe.hash === receipt.recipeHash)) continue;
    } else if (receipt.transport !== "DIRECT_PUBLIC" || receipt.recipeHash !== null || receipt.adjacentDays) continue;
    const [first, last] = receipt.observations.map(o => new Date(o.observedAt));
    if (first >= run.startedAt && last <= run.completedAt) pairs.set(row.courseId, { first, last });
  }
}

/** The scheduled reports nominate individual original offerings. Only current
 * provider observations can establish coverage, independently of the number
 * of venues counted or unrelated interruptions in the seven-day streak. */
export async function loadScheduledSimulatorPairs(now: Date): Promise<Map<string, MonitoringPair>> {
  const pairs = new Map<string, MonitoringPair>();
  const start = Date.now();
  const reports = await prisma.automationRun.findMany({
    where: { promptVersion: progressVersion, status: "COMPLETED" },
    orderBy: [{ startedAt: "desc" }, { id: "desc" }], take: 2,
    select: { startedAt: true, completedAt: true, audit: true },
  });
  const latest = report(reports[0], +now, { start, end: Date.now() });
  if (!latest?.venueCoverage) return pairs;
  const previous = report(reports[1], latest.checked);
  // If the first new observation was sampled before its confirmation, the
  // latest report still nominates the rolling calendar, but no longer lists
  // it as verified. Retain the prior membership only across that transition.
  // A report can capture the cooldown before the very next pair succeeds.
  // Restrict lookups to previously repaired offerings with a matching live
  // binding. A nomination never counts as an observation on its own.
  const pending = new Map((latest.pendingSimulatorChecks ?? []).map(p => [p.offeringId, p]));
  if (pending.size !== (latest.pendingSimulatorChecks?.length ?? 0) ||
      pending.size + latest.venueCoverage.simulators.length > 8 ||
      [...pending.keys()].some(id => latest.venueCoverage!.simulators.includes(id) ||
        latest.venueCoverage!.outdoor.includes(id))) pending.clear();
  const ids = [...latest.venueCoverage.simulators, ...pending.keys()];
  if (previous?.cohort === latest.cohort) {
    for (const read of latest.venueCoverage.calendarReads) {
      const before = previous.venueCoverage?.calendarReads.filter(r => r.offeringId === read.offeringId);
      if (!ids.includes(read.offeringId) && !latest.venueCoverage.outdoor.includes(read.offeringId) &&
          previous.venueCoverage?.simulators.includes(read.offeringId) && before?.length === 1 &&
          before[0].readerVersion !== read.readerVersion && before[0].source === read.source &&
          before[0].revision === read.revision && before[0].observedAt < read.observedAt) ids.push(read.offeringId);
    }
  }
  if (!ids.length || ids.length > 8) return pairs;
  const offerings = await readSimulatorSnapshot(prisma, {
    id: { in: ids }, active: true, kind: "SIMULATOR", monitoringState: "HEALTHY",
    publicAccessStatus: "PUBLIC", automationEligibility: "ALLOWED", monitoringMode: "AUTOMATIC",
    simulatorSupportIncident: { status: "RESOLVED", resolvedAt: { lte: now } },
  });
  const rentals: Offering[] = [];
  const updates: TransitionCandidate[] = [];
  for (const row of offerings) {
    if (!ids.includes(row.id) || row.simulatorSupportIncident?.status !== "RESOLVED" ||
        offerings.some(other => other !== row && other.courseId === row.courseId)) continue;
    const waiting = pending.get(row.id);
    if (waiting && (waiting.source !== getSimulatorOfferingSourceFingerprint(row) ||
        waiting.revision !== row.monitoringRevision || waiting.calendar !== !!row.publicCalendar)) continue;
    if (row.providerFamilyKey === browserFamily) {
      if (waiting && !latest.venueCoverage.calendarReads.some(read => read.offeringId === row.id)) {
        const proof = originalCalendarEvidence(row, row.publicCalendar, row.course.timeZone, +now, null, []);
        if (proof?.transition && proof.read.observedAt > latest.checked) updates.push(proof.transition);
        continue;
      }
      const pair = calendarPair(row, latest, previous, now, updates);
      if (pair) pairs.set(row.courseId, pair);
    } else if (!row.publicCalendar && !latest.venueCoverage?.calendarReads.some(r => r.offeringId === row.id)) {
      rentals.push(row);
    }
  }
  const [, firstReads] = await Promise.all([scheduledRentals(rentals, now, pairs), previousCalendarReads(prisma, updates, +now)]);
  for (const row of offerings) {
    const first = firstReads.get(row.id), last = row.publicCalendar?.observedAt;
    if (first && last) pairs.set(row.courseId, { first, last });
    const waiting = pending.get(row.id), pair = pairs.get(row.courseId);
    if (waiting && pair && +(waiting.calendar ? pair.last : pair.first) <= latest.checked) {
      // observedAt is the lease start. A second result can commit just after
      // the report retained its first read. Only accept that exact pair.
      const retained = latest.venueCoverage.calendarReads.filter(read => read.offeringId === row.id);
      if (!waiting.calendar || retained.length !== 1 || retained[0].observedAt !== +pair.first ||
          retained[0].readerVersion !== row.publicCalendar?.readerVersion ||
          latest.checked - +pair.last >= calendarLeaseMs) pairs.delete(row.courseId);
    }
  }
  return pairs;
}
