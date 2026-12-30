import { z } from "zod";

const signedOutAvailability = z.object({
  providerExecution: z.enum(["RUNNABLE_PROVIDER_CHECK", "LOCAL_BROWSER_READER"]),
  providerObservedAt: z.iso.datetime(),
  reservationsPaused: z.literal(false).optional(),
  bookingWindow: z.never().optional(),
  unsafeBookingUrlCount: z.literal(0).optional(),
  publicAvailability: z.object({
    date: z.iso.date(),
    confirmedAt: z.iso.datetime(),
    times: z.array(z.object({ startsAt: z.iso.datetime() })),
  }),
});

export type OutdoorProofProbe = {
  courseId: string;
  teeSearchId: string;
  runtimeVersion: string | null;
  observedAt: Date;
  message: string | null;
  outcome: string;
  rawSummary: unknown;
  automationRunId: string | null;
  automationRun: { status: string; runtimeVersion: string | null } | null;
};

// Probe rows can be written long after Chrome claimed a job. A later insert
// timestamp alone cannot establish a second, independent availability read.
export function confirmedOutdoorReadTime(p: OutdoorProofProbe) {
  if (!p.automationRunId || p.automationRun?.status !== "COMPLETED" ||
      p.automationRun.runtimeVersion !== p.runtimeVersion ||
      !["NO_MATCH", "MATCH_FOUND"].includes(p.outcome) ||
      /^(Booking for |Based on recent releases, online tee times)|online reservations are paused/i.test(p.message ?? "")) return null;
  const parsed = signedOutAvailability.safeParse(p.rawSummary);
  if (!parsed.success) return null;
  const { providerObservedAt, publicAvailability } = parsed.data;
  if (publicAvailability.confirmedAt !== providerObservedAt ||
      (p.outcome === "MATCH_FOUND" && !publicAvailability.times.length)) return null;
  const at = Date.parse(providerObservedAt);
  return at > 0 && at <= +p.observedAt ? at : null;
}

export function independentOutdoorChecks(first: OutdoorProofProbe, second: OutdoorProofProbe) {
  if (!first.runtimeVersion || first.runtimeVersion !== second.runtimeVersion ||
      first.teeSearchId !== second.teeSearchId || first.courseId !== second.courseId ||
      first.automationRunId === second.automationRunId || +first.observedAt >= +second.observedAt) return false;
  const a = confirmedOutdoorReadTime(first), b = confirmedOutdoorReadTime(second);
  return a !== null && b !== null && a < b;
}

export const outdoorProofFields = {
  teeSearchId: true, automationRunId: true, rawSummary: true,
  automationRun: { select: { status: true, runtimeVersion: true } },
} as const;
