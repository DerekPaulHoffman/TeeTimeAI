import type { Prisma } from "@prisma/client";

export const outdoorVerificationOwner = "synthetic-outdoor-verification-v1";
export const outdoorVerificationEmail = "outdoor-verification@example.org";

// Only the dedicated responder rotation runs without an email outbox.
// Leave other synthetic searches available for delivery-path testing.
export const outdoorVerificationWhere = {
  mode: "OUTDOOR",
  trafficClass: "TEST",
  syntheticMultiCycle: true,
  user: { clerkUserId: outdoorVerificationOwner, email: outdoorVerificationEmail },
  // Recovery negates this filter. Explicitly guard NULL so SQL's three-valued
  // logic cannot hide an otherwise eligible search with no alert address.
  alertEmail: { equals: outdoorVerificationEmail, not: null },
  additionalEmails: { isEmpty: true },
} as const satisfies Prisma.TeeSearchWhereInput;

export function outdoorVerificationWindow(createdAt: Date) {
  return { schemaVersion: 1, alertGeneration: 0, activatedAt: createdAt.toISOString(),
    expiresAt: new Date(+createdAt + 15 * 60000).toISOString() };
}

const expiredOutcome = "Expired outdoor verification stopped before launch.";
// Do not leave the restart waiting past the incident's one-hour deadline.
export const unstartedOutdoorWaitMs = 20 * 60000;
const neverStarted = {
    ...outdoorVerificationWhere,
    alertGroupId: null, players: 2, startTime: "06:00", endTime: "17:00",
    setupStartedAt: null, workflowRunId: null, checkLeaseToken: null, checkLeaseExpiresAt: null,
    nextCheckAt: null, lastCheckedAt: null, lastCheckOutcome: null, recheckRequestedAt: null,
    remediationDispatchKey: null, remediationDispatchVersion: null, statusEmailSentAt: null,
    localReaderJobs: { none: {} }, matches: { none: {} }, probes: { none: {} },
    emailDeliveries: { none: {} }, operatorNotificationDeliveries: { none: {} }, courseSupportRechecks: { none: {} },
  } as const satisfies Prisma.TeeSearchWhereInput;

export function stoppedBeforeLaunch(createdAt: Date) {
  return { ...neverStarted, createdAt, status: "CANCELLED", checkStatus: "STOPPED", scheduleVersion: 1,
    alertGeneration: 1, lastCheckOutcome: { in: [expiredOutcome, "Outdoor verification stopped."] },
    syntheticTestWindow: { equals: outdoorVerificationWindow(createdAt) } } satisfies Prisma.TeeSearchWhereInput;
}

// A crash between committing the fixture and starting its workflow leaves an
// IDLE search that the normal scheduler may never see. Only the dedicated
// scheduled rotation can retire that exact, unstarted fixture. Do not infer
// abandonment from an old lease or stop a test that has ever launched.
export async function retireUnstartedOutdoorTest(db: Prisma.TransactionClient, enabled: () => boolean) {
  const [{ now }] = await db.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS "now"`;
  const where = { ...neverStarted, status: "ACTIVE", checkStatus: "IDLE", scheduleVersion: 0, alertGeneration: 0 } as const;
  const pending = await db.teeSearch.findMany({
    where: { ...where, createdAt: { lte: new Date(+now - unstartedOutdoorWaitMs) } },
    select: { id: true, createdAt: true, updatedAt: true }, take: 2,
  });
  if (pending.length !== 1 || !enabled()) return false;
  const { id, createdAt, updatedAt } = pending[0];
  // The same row/version checks used at launch must still hold at the write.
  const result = await db.teeSearch.updateMany({
    where: { ...where, id, createdAt, updatedAt, syntheticTestWindow: { equals: outdoorVerificationWindow(createdAt) } },
    data: { status: "CANCELLED", checkStatus: "STOPPED", scheduleVersion: { increment: 1 },
      alertGeneration: { increment: 1 }, lastCheckOutcome: expiredOutcome },
  });
  return result.count === 1;
}

export function isOutdoorVerification(search: {
  mode: string;
  trafficClass: string;
  syntheticMultiCycle: boolean;
  user: { clerkUserId: string | null; email: string | null };
  alertEmail: string | null;
  additionalEmails: string[];
}) {
  const rule = outdoorVerificationWhere;
  return search.mode === rule.mode &&
    search.trafficClass === rule.trafficClass &&
    search.syntheticMultiCycle === rule.syntheticMultiCycle &&
    search.user.clerkUserId === rule.user.clerkUserId &&
    search.user.email === rule.user.email &&
    search.alertEmail === rule.alertEmail.equals &&
    search.additionalEmails.length === 0;
}
