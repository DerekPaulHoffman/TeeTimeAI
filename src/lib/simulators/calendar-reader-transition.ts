import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { calendarDates, calendarMaxAge } from "./browser-calendar";

// Preserve only the first accepted observation of a changed reader. The
// rolling calendar will overwrite it before the next scheduled report.
// This event never closes an incident and is not a repair.
export const transitionVersion = "simulator-calendar-reader-transition-v1";
export const firstReturnVersion = "simulator-calendar-first-return-v1";
const version = z.string().regex(/^[a-f0-9]{40}$/);
const observation = z.object({
  offeringId: z.string().min(1).max(128),
  source: z.string().regex(/^[a-f0-9]{64}$/),
  revision: z.number().int().nonnegative(),
  observedAt: z.number().int().positive(),
  readerVersion: version,
  dates: calendarDates,
}).strict();
const transition = observation.extend({
  previousVersion: version, lastFailure: z.number().int().positive().optional(),
}).strict().refine(value => value.readerVersion !== value.previousVersion &&
  (value.lastFailure === undefined || value.lastFailure < value.observedAt));
const firstReturn = observation.extend({ lastFailure: z.number().int().positive() }).strict()
  .refine(value => value.lastFailure < value.observedAt);

// A rolling calendar overwrites the first good read before the next progress
// sample. Preserve this one observation only. It has no incident or repair
// authority and needs a later independently accepted read on the same build.
export function calendarFirstReturn(read: z.input<typeof firstReturn>, acceptedAt: Date, runtimeVersion: string) {
  const parsed = firstReturn.safeParse(read);
  if (!parsed.success || !version.safeParse(runtimeVersion).success || !Number.isFinite(+acceptedAt) ||
      +acceptedAt < read.observedAt || +acceptedAt - read.observedAt > 80_000) return null;
  return {
    promptVersion: firstReturnVersion, runtimeVersion, auditSchemaVersion: 1,
    startedAt: new Date(read.observedAt), completedAt: acceptedAt, status: "COMPLETED" as const,
    outcome: "calendar_first_return", audit: parsed.data,
  };
}

export function calendarReaderTransition(read: z.input<typeof observation> & { previousVersion: string | null; lastFailure?: number },
  acceptedAt: Date, runtimeVersion: string) {
  const parsed = transition.safeParse(read);
  if (!parsed.success || !version.safeParse(runtimeVersion).success ||
      !Number.isFinite(+acceptedAt) || +acceptedAt < read.observedAt || +acceptedAt - read.observedAt > 80_000) return null;
  return {
    promptVersion: transitionVersion, runtimeVersion, auditSchemaVersion: 1,
    startedAt: new Date(read.observedAt), completedAt: acceptedAt, status: "COMPLETED" as const,
    outcome: "calendar_reader_changed", audit: parsed.data,
  };
}

export type TransitionCandidate = {
  previous: z.infer<typeof observation> | null;
  live: z.infer<typeof observation>;
  lastFailure: number;
};

// Called only for healthy, independently validated live calendars whose
// retained observation predates a reader change or outage. One query across
// all venues. Incomplete, ambiguous or unavailable history earns no credit.
export async function previousCalendarReads(db: Pick<Prisma.TransactionClient, "automationRun">,
  candidates: TransitionCandidate[], now: number) {
  const pairs = new Map<string, Date>();
  if (!candidates.length) return pairs;
  const needsReturn = candidates.some(c => !c.previous);
  const rows = await db.automationRun.findMany({
    where: { promptVersion: needsReturn ? { in: [transitionVersion, firstReturnVersion] } : transitionVersion,
      startedAt: { gte: new Date(now - 3 * calendarMaxAge), lte: new Date(now) } },
    orderBy: [{ startedAt: "desc" }, { id: "desc" }], take: 17,
    select: { promptVersion: true, status: true, outcome: true, runtimeVersion: true, auditSchemaVersion: true,
      startedAt: true, completedAt: true, audit: true },
  }).catch(() => null);
  if (!rows || rows.length > 16) return pairs;
  const identity = observation.pick({ offeringId: true }).strip();
  const history = rows.map(row => ({
    row, offeringId: identity.safeParse(row.audit).data?.offeringId,
  }));
  for (const { previous, live, lastFailure } of candidates) {
    // A report can miss both the return and an intervening reader update.
    // A later change supersedes the old build's return. Never fall back to
    // that return if the change is ambiguous or cannot be validated.
    const recent = history.filter(entry => entry.offeringId === live.offeringId && +entry.row.startedAt > lastFailure);
    const changes = recent.filter(entry => entry.row.promptVersion === transitionVersion);
    const matches = previous || changes.length ? changes : recent.filter(entry => entry.row.promptVersion === firstReturnVersion);
    if (matches.length !== 1) continue;
    const { row } = matches[0];
    const event = changes.length ? transition.safeParse(row.audit).data : firstReturn.safeParse(row.audit).data;
    if (!event || row.status !== "COMPLETED" ||
        row.auditSchemaVersion !== 1 || !version.safeParse(row.runtimeVersion).success ||
        +row.startedAt !== event.observedAt || !row.completedAt || row.completedAt < row.startedAt ||
        +row.completedAt - event.observedAt > 80_000 || +row.completedAt >= live.observedAt ||
        lastFailure >= event.observedAt || live.observedAt > now || now - live.observedAt > calendarMaxAge ||
        live.observedAt - event.observedAt > 2 * calendarMaxAge ||
        event.readerVersion !== live.readerVersion || event.source !== live.source || event.revision !== live.revision ||
        !event.dates.some(date => live.dates.includes(date))) continue;
    if ("previousVersion" in event) {
      if (row.outcome !== "calendar_reader_changed" ||
          (event.lastFailure !== undefined && event.lastFailure !== lastFailure)) continue;
      if (previous) {
        if (previous.offeringId !== live.offeringId || previous.observedAt >= event.observedAt ||
            previous.readerVersion !== event.previousVersion || previous.source !== live.source ||
            previous.revision !== live.revision) continue;
      } else if (!lastFailure || event.lastFailure !== lastFailure) continue;
    } else if (row.outcome !== "calendar_first_return" || event.lastFailure !== lastFailure) continue;
    pairs.set(live.offeringId, row.startedAt);
  }
  return pairs;
}
