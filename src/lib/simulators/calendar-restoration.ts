import type { CourseOffering, Prisma } from "@prisma/client";
import { z } from "zod";
import { calendarKey, calendarMaxAge, type CalendarKey } from "./browser-calendar";
import type { confirmCalendarPair } from "./calendar-recovery";

export const calendarFailureVersion = "simulator-calendar-failure-v1";
export const calendarRestorationVersion = "simulator-calendar-restoration-v1";
export const calendarRestorationOutcome = "calendar_monitoring_restored";

const id = z.string().min(1).max(128);
const version = z.string().regex(/^[a-f0-9]{40}$/);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const revision = z.number().int().nonnegative();
const failure = z.enum(["PAGE", "IDENTITY", "CALENDAR", "TIMEOUT"]);
const historyWindow = 7 * 86400000;
export const calendarRestorationSchema = z.object({
  key: calendarKey, offeringId: id, revision, source: digest, date: z.iso.date(), version,
  previous: z.iso.datetime(), current: z.iso.datetime(), lastFailureAt: z.iso.datetime(),
  failureRunId: id, failure, failureObservedAt: z.iso.datetime(),
}).strict().refine(r => {
  const first = Date.parse(r.previous), second = Date.parse(r.current);
  const observed = Date.parse(r.failureObservedAt), failed = Date.parse(r.lastFailureAt);
  return observed <= failed && failed < first && first < second &&
    second - first <= 2 * calendarMaxAge && second - observed <= historyWindow;
});

const legacyFailure = z.object({
  offeringId: id, calendar: calendarKey, failure, readerVersion: version,
  sourceFingerprint: digest, previousObservedAt: z.iso.datetime(),
}).strict();
const failureEvidence = z.union([
  legacyFailure.extend({ revision, priorVerifiedAt: z.iso.datetime() }).strict(),
  legacyFailure,
]);

// Called under the offering lock only when confirmCalendarPair restores a
// previously verified calendar. No incident, enrollment or repair credit.
export async function calendarRestoration(tx: Prisma.TransactionClient, row: CourseOffering, key: CalendarKey,
  pair: NonNullable<ReturnType<typeof confirmCalendarPair>>, acceptedAt: Date, runtime: string) {
  const verified = row.monitoringVerifiedAt, failed = row.lastFailureAt;
  const second = Date.parse(pair.current), first = Date.parse(pair.previous);
  if (row.monitoringState !== "VERIFYING" || row.automationEligibility !== "ALLOWED" ||
      !verified || !row.verifiedAt || row.verifiedAt > verified || !failed || failed <= verified ||
      +failed >= first || second > +acceptedAt || !version.safeParse(runtime).success) return null;

  // One indexed, time-bounded lookup for the most recent outage. Consecutive
  // failures advance lastFailureAt without replacing the first failure run.
  const run = await tx.automationRun.findFirst({
    where: {
      promptVersion: calendarFailureVersion, outcome: "public_calendar_read_failed", status: "COMPLETED",
      startedAt: { gt: verified, gte: new Date(second - historyWindow), lte: new Date(second) },
      audit: { path: ["offeringId"], equals: row.id },
    },
    orderBy: [{ startedAt: "desc" }, { id: "desc" }],
    select: { id: true, startedAt: true, completedAt: true, audit: true, runtimeVersion: true, auditSchemaVersion: true },
  });
  if (!run?.completedAt || run.auditSchemaVersion !== 1 || !version.safeParse(run.runtimeVersion).success ||
      !(run.startedAt > verified && run.startedAt <= failed && run.completedAt >= run.startedAt &&
        +run.completedAt - +run.startedAt <= 90000 && +run.completedAt < first)) return null;
  const parsed = failureEvidence.safeParse(run.audit);
  if (!parsed.success) return null;
  const evidence = parsed.data;
  if (evidence.offeringId !== row.id || evidence.calendar !== key || evidence.sourceFingerprint !== pair.source ||
      Date.parse(evidence.previousObservedAt) >= +run.startedAt) return null;
  // Older writers did not include the revision. Require the exact last
  // verified observation instead of guessing from a neighboring receipt.
  if ("revision" in evidence ? evidence.revision !== row.monitoringRevision ||
      Date.parse(evidence.priorVerifiedAt) !== +verified || Date.parse(evidence.previousObservedAt) < +verified
    : Date.parse(evidence.previousObservedAt) !== +verified) return null;

  const result = calendarRestorationSchema.safeParse({
    ...pair, key, lastFailureAt: failed.toISOString(), failureRunId: run.id,
    failure: evidence.failure, failureObservedAt: run.startedAt.toISOString(),
  });
  return result.success ? result.data : null;
}
