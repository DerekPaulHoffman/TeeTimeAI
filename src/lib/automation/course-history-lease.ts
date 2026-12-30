import type { LocalReaderJob, Prisma } from "@prisma/client";

// Shared by the Chrome claim path and the read-only maintenance check.
// Keep this module free of the Prisma singleton. The scheduled reader sets
// its database target before importing that singleton.
export const HISTORY_LEASE_MS = 65_000;

export type HistoryClaim = { id: string; deviceId: string; claimed: number; expires: number };

// Read *all* kinds of live work before deciding whether waiting is safe.
// A second row is enough to veto. Continue reading a previously seen job
// after it clears so expiry or a dropped lease cannot look like completion.
export function maintenanceJobs(now: Date, claim?: HistoryClaim) {
  return {
    where: { OR: [
      { status: "LEASED" as const, OR: [{ jobExpiresAt: { gt: now } }, { leaseExpiresAt: { gt: now } }] },
      ...(claim ? [{ id: claim.id }] : []),
    ] },
    take: 2,
    select: {
      id: true, deviceId: true, claimedAt: true, leaseExpiresAt: true, jobExpiresAt: true, completedAt: true,
      status: true, purpose: true, teeSearchId: true, scheduleVersion: true, verificationKey: true, players: true,
      resumeFromScheduleVersion: true, resumeScheduleVersion: true,
    },
  } satisfies Prisma.LocalReaderJobFindManyArgs;
}

type Job = Pick<LocalReaderJob, keyof ReturnType<typeof maintenanceJobs>["select"]>;
type Decision = { state: "clear" | "blocked" } | { state: "waiting"; claim: HistoryClaim };

// This decision is only about Chrome. It never authorizes a restart. A
// scheduled parent can wait for one detached history job on the same signed
// device. Customer work, mixed leases or a lost claim must defer the update.
export function historyDecision(
  jobs: readonly Job[], deviceId: string | undefined, databaseTime: Date, prior?: HistoryClaim,
): Decision {
  if (!jobs.length && !prior) return { state: "clear" };
  const job = jobs[0];
  if (jobs.length !== 1 || !deviceId || job.deviceId !== deviceId || !job.id ||
      job.purpose !== "COURSE_HISTORY" || job.players !== 2 || job.teeSearchId !== null ||
      job.scheduleVersion !== null || job.verificationKey !== null ||
      job.resumeFromScheduleVersion !== null || job.resumeScheduleVersion !== null ||
      !job.claimedAt || !(job.claimedAt <= databaseTime)) return { state: "blocked" };

  const claimed = +job.claimedAt;
  const expires = claimed + HISTORY_LEASE_MS;
  if (!(+job.jobExpiresAt > expires) || (prior && (prior.id !== job.id ||
      prior.deviceId !== deviceId || prior.claimed !== claimed || prior.expires !== expires)))
    return { state: "blocked" };
  if (job.status === "COMPLETED" && prior && job.completedAt && job.leaseExpiresAt === null &&
      +job.completedAt >= claimed && +job.completedAt < expires && job.completedAt <= databaseTime)
    return { state: "clear" };
  if (job.status !== "LEASED" || job.completedAt !== null || !job.leaseExpiresAt ||
      +job.leaseExpiresAt !== expires || +databaseTime >= expires) return { state: "blocked" };
  return { state: "waiting", claim: { id: job.id, deviceId, claimed, expires } };
}
