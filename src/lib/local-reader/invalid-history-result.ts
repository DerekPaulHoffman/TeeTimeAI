import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { runSerializedCourseMonitoringWrite } from "@/lib/automation/course-monitoring";
import { finishHistoryReader } from "@/lib/automation/course-history-reader";
import { releaseHistorySlots } from "@/lib/automation/provider-request-lease";
import { releaseCourseProviderObservationInTransaction } from "@/lib/automation/provider-execution-marker";
import { LOCAL_READER_MAX_CLOCK_SKEW_MS, localReaderResultSchema } from "./contracts";
import { historyPredecessor, restoreHistoryPredecessor } from "./history-observation";

// Called only after request authentication and invalid calendar-schema detection.
// The rejected body is never an observation. Only the stored, detached history
// claim can supply the identity and source of this fixed technical-failure receipt.
export async function settleInvalidHistoryResult(input: {
  jobId: string; leaseToken: string; payload: unknown;
  receivedAt: Date; deviceRequestAt: Date;
}): Promise<boolean> {
  const body = input.payload;
  if (!body || typeof body !== "object" || Array.isArray(body) ||
      !("jobId" in body) || body.jobId !== input.jobId ||
      !("courseKey" in body) || typeof body.courseKey !== "string" ||
      !input.leaseToken || input.leaseToken.length > 128 ||
      !Number.isFinite(+input.receivedAt) || !Number.isFinite(+input.deviceRequestAt) ||
      Math.abs(+input.receivedAt - +input.deviceRequestAt) > LOCAL_READER_MAX_CLOCK_SKEW_MS) return false;
  const first = await prisma.localReaderJob.findUnique({
    where: { id: input.jobId }, select: { courseId: true },
  });
  if (!first) return false;
  return runSerializedCourseMonitoringWrite(first.courseId, async transaction => {
    const rows = await transaction.$queryRaw<Array<{ currentTime: Date }>>(
      Prisma.sql`SELECT statement_timestamp() AS "currentTime"`,
    );
    const now = rows[0]?.currentTime;
    if (!(now instanceof Date) || !Number.isFinite(+now)) throw new Error("Reader failure clock unavailable");
    const job = await transaction.localReaderJob.findUnique({ where: { id: input.jobId } });
    if (!job || job.courseId !== first.courseId || job.purpose !== "COURSE_HISTORY" ||
        job.teeSearchId !== null || job.status !== "LEASED" ||
        job.leaseToken !== input.leaseToken || job.courseKey !== body.courseKey ||
        !job.deviceId || !job.claimedAt || !job.leaseExpiresAt ||
        job.claimedAt > input.receivedAt || job.claimedAt > now ||
        job.leaseExpiresAt <= now || job.jobExpiresAt <= now) return false;
    const failure = localReaderResultSchema.safeParse({
      jobId: job.id, courseKey: job.courseKey, status: "READER_ERROR",
      observedAt: job.claimedAt.toISOString(), pageUrl: job.bookingUrl,
      pageTitle: "Invalid calendar evidence", slots: [], readerVersion: "server-invalid-history-v1",
    });
    if (!failure.success) return false;
    const prior = historyPredecessor(job.sourceContext);
    if (prior && !await restoreHistoryPredecessor(transaction, job.courseId, input.leaseToken, prior)) return false;
    const updated = await transaction.localReaderJob.updateMany({
      where: { id: job.id, courseId: job.courseId, purpose: "COURSE_HISTORY", teeSearchId: null,
        status: "LEASED", leaseToken: input.leaseToken, deviceId: job.deviceId,
        claimedAt: job.claimedAt, leaseExpiresAt: { gt: now }, jobExpiresAt: { gt: now } },
      data: { status: "FAILED", result: Prisma.DbNull, resultExpiresAt: null,
        completedAt: now, leaseToken: null, leaseExpiresAt: null,
        readerVersion: failure.data.readerVersion },
    });
    if (updated.count !== 1) {
      if (prior) throw new Error("The history claim changed during settlement");
      return false;
    }
    await finishHistoryReader(transaction, job, failure.data, now);
    await releaseHistorySlots(transaction, input.leaseToken);
    if (!prior) await releaseCourseProviderObservationInTransaction(transaction, {
      courseId: job.courseId, leaseToken: input.leaseToken, observationStartedAt: job.claimedAt,
      leaseExpiresAt: job.leaseExpiresAt, ttlMs: +job.leaseExpiresAt - +job.claimedAt,
      supersededUnresolvedObservationStartedAt: null,
    });
    return true;
  });
}
