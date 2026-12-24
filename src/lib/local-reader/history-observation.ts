import { randomUUID } from "node:crypto";
import type { LocalReaderJob, Prisma } from "@prisma/client";
import { z } from "zod";
import {
  COURSE_PROVIDER_OBSERVATION_AMBIGUITY_RETRY_MS,
  getCourseProviderObservationKey,
  type CourseProviderObservationLease,
} from "@/lib/automation/provider-execution-marker";

// A background sample never resolves an unaccounted-for provider observation.
// Allow it to hold the course lock only after the original retry window ends.
export const detachedHistoryOnly = {
  preferences: { none: { teeSearch: { status: { in: ["ACTIVE", "PAUSED"] } } } },
  OR: [
    { supportIncident: { is: null } },
    { supportIncident: { is: { activeBatchId: null, activeRealSearchCount: 0 } } },
  ],
} satisfies Prisma.CourseWhereInput;

const predecessor = z.object({
  started: z.iso.datetime(), expired: z.iso.datetime(),
}).strict();
type Predecessor = z.infer<typeof predecessor>;
export function historyPredecessor(context: Prisma.JsonValue) {
  if (!context || typeof context !== "object" || Array.isArray(context) || !("historyFence" in context)) return null;
  return predecessor.parse(context.historyFence);
}

// The caller owns the course advisory lock and rolls back the claim on failure.
// Keep the old observation timestamp in the database even during the lease.
// A crash can therefore only extend the wait, never erase the ambiguity.
export async function preserveHistoryPredecessor(
  tx: Prisma.TransactionClient, job: LocalReaderJob, lease: CourseProviderObservationLease,
) {
  const started = lease.supersededUnresolvedObservationStartedAt;
  const expired = lease.supersededLeaseExpiresAt;
  if (!started || !expired || started > expired ||
      +expired + COURSE_PROVIDER_OBSERVATION_AMBIGUITY_RETRY_MS > +lease.observationStartedAt ||
      job.purpose !== "COURSE_HISTORY" || job.teeSearchId !== null || job.courseId !== lease.courseId ||
      !job.sourceContext || typeof job.sourceContext !== "object" || Array.isArray(job.sourceContext) ||
      "historyFence" in job.sourceContext ||
      !await tx.course.findFirst({ where: { id: job.courseId, ...detachedHistoryOnly }, select: { id: true } })) return null;
  const changed = await tx.providerRequestLease.updateMany({
    where: { providerFamilyKey: getCourseProviderObservationKey(lease.courseId), slot: 0,
      leaseToken: lease.leaseToken, updatedAt: lease.observationStartedAt, leaseExpiresAt: lease.leaseExpiresAt },
    data: { updatedAt: started },
  });
  if (changed.count !== 1) return null;
  return { ...job.sourceContext, historyFence: { started: started.toISOString(), expired: expired.toISOString() } };
}

// This timestamp pair comes only from the original transaction, never the browser.
// Rotate the expired token so neither previous owner can release a later claim.
export async function restoreHistoryPredecessor(
  tx: Prisma.TransactionClient, courseId: string, token: string, prior: Predecessor,
) {
  const updatedAt = new Date(prior.started);
  const leaseExpiresAt = new Date(prior.expired);
  if (updatedAt > leaseExpiresAt) throw new Error("Invalid prior observation interval");
  const restored = await tx.providerRequestLease.updateMany({
    where: { providerFamilyKey: getCourseProviderObservationKey(courseId), slot: 0, leaseToken: token, updatedAt },
    data: { leaseExpiresAt, updatedAt, leaseToken: randomUUID() },
  });
  return restored.count === 1;
}
