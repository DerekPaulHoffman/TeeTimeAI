import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { calendarDates, calendarMaxAge } from "./browser-calendar";

// Preserve only the first accepted observation of a changed reader. The
// rolling calendar will overwrite it before the next scheduled report.
// This event never closes an incident and is not a repair.
export const transitionVersion = "simulator-calendar-reader-transition-v1";
const version = z.string().regex(/^[a-f0-9]{40}$/);
const observation = z.object({
  offeringId: z.string().min(1).max(128),
  source: z.string().regex(/^[a-f0-9]{64}$/),
  revision: z.number().int().nonnegative(),
  observedAt: z.number().int().positive(),
  readerVersion: version,
  dates: calendarDates,
}).strict();
const transition = observation.extend({ previousVersion: version }).strict()
  .refine(value => value.readerVersion !== value.previousVersion);

export function calendarReaderTransition(read: z.input<typeof observation> & { previousVersion: string | null },
  acceptedAt: Date, runtimeVersion: string) {
  const parsed = transition.safeParse(read);
  if (!parsed.success || !version.safeParse(runtimeVersion).success ||
      +acceptedAt < read.observedAt || +acceptedAt - read.observedAt > 80_000) return null;
  return {
    promptVersion: transitionVersion, runtimeVersion, auditSchemaVersion: 1,
    startedAt: new Date(read.observedAt), completedAt: acceptedAt, status: "COMPLETED" as const,
    outcome: "calendar_reader_changed", audit: parsed.data,
  };
}

export type TransitionCandidate = {
  previous: z.infer<typeof observation>;
  live: z.infer<typeof observation>;
  lastFailure: number;
};

// Called only for healthy, independently validated live calendars whose
// retained observation predates a reader change. One indexed query across
// all venues. Incomplete, ambiguous or unavailable history earns no credit.
export async function previousCalendarReads(db: Pick<Prisma.TransactionClient, "automationRun">,
  candidates: TransitionCandidate[], now: number) {
  const pairs = new Map<string, Date>();
  if (!candidates.length) return pairs;
  const rows = await db.automationRun.findMany({
    where: { promptVersion: transitionVersion,
      startedAt: { gte: new Date(now - 3 * calendarMaxAge), lte: new Date(now) } },
    orderBy: [{ startedAt: "desc" }, { id: "desc" }], take: 17,
    select: { status: true, outcome: true, runtimeVersion: true, auditSchemaVersion: true,
      startedAt: true, completedAt: true, audit: true },
  }).catch(() => null);
  if (!rows || rows.length > 16) return pairs;
  const identity = observation.pick({ offeringId: true }).strip();
  const history = rows.map(row => ({
    row, offeringId: identity.safeParse(row.audit).data?.offeringId,
    event: transition.safeParse(row.audit).data,
  }));
  for (const { previous, live, lastFailure } of candidates) {
    const matches = history.filter(entry => entry.offeringId === live.offeringId);
    if (matches.length !== 1) continue;
    const { row, event } = matches[0];
    if (!event || row.status !== "COMPLETED" || row.outcome !== "calendar_reader_changed" ||
        row.auditSchemaVersion !== 1 || !version.safeParse(row.runtimeVersion).success ||
        +row.startedAt !== event.observedAt || !row.completedAt || row.completedAt < row.startedAt ||
        +row.completedAt - event.observedAt > 80_000 || +row.completedAt >= live.observedAt ||
        previous.offeringId !== live.offeringId || previous.observedAt >= event.observedAt ||
        lastFailure >= event.observedAt || live.observedAt > now || now - live.observedAt > calendarMaxAge ||
        live.observedAt - event.observedAt > 2 * calendarMaxAge ||
        previous.readerVersion !== event.previousVersion || event.readerVersion !== live.readerVersion ||
        previous.source !== live.source || event.source !== live.source ||
        previous.revision !== live.revision || event.revision !== live.revision ||
        !event.dates.some(date => live.dates.includes(date))) continue;
    pairs.set(live.offeringId, row.startedAt);
  }
  return pairs;
}
