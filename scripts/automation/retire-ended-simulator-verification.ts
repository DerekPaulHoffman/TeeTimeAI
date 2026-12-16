import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../../src/lib/prisma";
import { COURSE_DISPATCH_PROMPT_VERSION, parseCourseDispatchAudit } from "../../src/lib/automation/course-support-course-dispatch";
import { runWithCourseSupportWriterTransitionLease, withCourseSupportWriteConflictRetry } from "../../src/lib/automation/course-support-batches";
import { isSearchWindowActive } from "../../src/lib/automation/date-boundary";
import { assertSimulatorSupportDeployment, createSimulatorSupportIntentDigest, isValidSimulatorSupportClaim,
  SIMULATOR_SUPPORT_SOURCE_SELECT } from "../../src/lib/automation/simulator-support-policy";
import { getSimulatorOfferingSourceFingerprint } from "../../src/lib/simulators/source-fingerprint";

const options = z.object({
  offering: z.string().min(1), revision: z.coerce.number().int().positive(),
  release: z.string().regex(/^[a-f0-9]{40}$/), host: z.string().min(1), apply: z.boolean().default(false),
});
type Options = z.infer<typeof options>;

function publishedHead(branch: string, release: string) {
  const git = (...args: string[]) => execFileSync("git", args, { encoding: "utf8", windowsHide: true }).trim();
  const entry = git("worktree", "list", "--porcelain").split(/\r?\n\r?\n/).find(block =>
    block.split(/\r?\n/).includes(`branch refs/heads/${branch}`));
  const path = entry?.split(/\r?\n/)[0].slice("worktree ".length);
  if (!path || git("-C", path, "branch", "--show-current") !== branch || git("-C", path, "status", "--porcelain")) {
    throw new Error("Preserve missing, changed or dirty worker checkout.");
  }
  const head = git("-C", path, "rev-parse", "HEAD");
  git("merge-base", "--is-ancestor", release, head);
  git("merge-base", "--is-ancestor", head, "origin/main");
  return head;
}

// Operator-only closeout of a published repair. Never acquire the worker's authority,
// change the offering, restart a search or treat deployment as a successful check.
export async function closeEndedVerification(tx: Prisma.TransactionClient, input: Options, now: Date,
  verifyGit = publishedHead) {
  const rows = await tx.automationRun.findMany({ where: { status: "RUNNING", promptVersion: COURSE_DISPATCH_PROMPT_VERSION,
    audit: { path: ["target", "offeringId"], equals: input.offering } }, select: { id: true, audit: true }, take: 2 });
  const audit = rows.length === 1 && parseCourseDispatchAudit(rows[0].audit);
  if (!audit || audit.state !== "CONSUMED" || !audit.childThreadId || audit.target.mode !== "SIMULATOR" ||
      audit.target.trafficClass !== "REAL" || audit.target.engineeringAuthority || audit.target.searchRefs.length !== 1 ||
      audit.simulatorContinuation || audit.simulatorResearch?.inFlight || !audit.target.fullRepair) {
    throw new Error("Expected one consumed customer simulator repair without a continuation.");
  }
  const { target, simulatorClaim: claim } = audit;
  const repair = audit.target.fullRepair;
  const details = rows[0].audit as Record<string, unknown>;
  const proof = z.object({ releaseSha: z.literal(input.release), originalBaseSha: z.literal(audit.baseSha),
    committedPaths: z.array(z.string()).min(1), descendantVerified: z.literal(true), upstreamDescendantVerified: z.literal(true),
    metadataOnlyReuse: z.literal(false) }).parse(details.simulatorReleaseProvenance);
  if (!isValidSimulatorSupportClaim(claim) || claim.phase !== "VERIFYING" || claim.revision !== input.revision ||
      claim.releaseSha !== input.release || !claim.deployment || claim.recheckQueuedAt || claim.verificationCycle ||
      !(Date.parse(claim.leaseExpiresAt) + 86_400_000 < now.getTime()) || details.simulatorRepairPending ||
      details.simulatorEngineeringVerification || details.simulatorVerificationCloseout ||
      claim.originalSourceFingerprint !== claim.sourceFingerprint || claim.sourceFingerprint !== target.offeringSourceFingerprint ||
      repair.offeringSourceFingerprint !== claim.sourceFingerprint || repair.incidentId !== target.incidentId ||
      !proof.committedPaths.every(path => claim.plannedPaths.includes(path))) {
    throw new Error("Preserve active, changed or incomplete verification.");
  }
  assertSimulatorSupportDeployment(claim.deployment, input.release, now);
  const [ref] = target.searchRefs;
  const search = await tx.teeSearch.findUnique({ where: { id: ref.id },
    select: { ...SIMULATOR_SUPPORT_SOURCE_SELECT, checkLeaseToken: true, nextCheckAt: true } });
  const offering = await tx.courseOffering.findUnique({ where: { id: input.offering },
    include: { course: true, simulatorSupportIncident: true } });
  const incident = offering?.simulatorSupportIncident;
  if (!offering?.active || offering.kind !== "SIMULATOR" || offering.courseId !== target.courseId ||
      offering.monitoringRevision !== claim.offeringRevision || offering.activeAccessRecipeId ||
      offering.observationToken || offering.observationExpiresAt || getSimulatorOfferingSourceFingerprint(offering) !== claim.sourceFingerprint ||
      !incident || incident.id !== target.incidentId || incident.status !== "AUTO_INVESTIGATING" ||
      incident.reason !== "DISCOVERY_CODE_REPAIR" || target.cycle !== 1 || incident.updatedAt.toISOString() !== target.updatedAt) {
    throw new Error("Simulator or incident changed.");
  }
  if (!search || search.status !== "COMPLETED" || search.mode !== "SIMULATOR" || search.trafficClass !== "PUBLIC" ||
      search.checkStatus !== "STOPPED" || search.checkLeaseToken || search.checkLeaseExpiresAt || search.nextCheckAt ||
      search.scheduleVersion !== ref.scheduleVersion + 1 || search.alertGeneration !== ref.alertGeneration ||
      !search.preferences.some(p => p.offeringId === input.offering && p.courseId === offering.courseId) ||
      ref.intentDigest !== createSimulatorSupportIntentDigest(search) ||
      isSearchWindowActive({ date: search.date, endTime: search.endTime, courseTimeZones: [offering.course.timeZone],
        fallbackTimeZone: search.userTimeZone, now })) throw new Error("Original demand has not cleanly ended.");

  const job = await tx.courseDiscoveryJob.findUnique({ where: { id: repair.failedJobId } });
  if (!job?.completedAt || job.status !== "FAILED" || job.courseId !== offering.courseId || job.offeringId !== offering.id ||
      job.sourceFingerprint !== repair.learningSourceFingerprint ||
      await tx.teeSearch.findFirst({ where: { status: { in: ["ACTIVE", "PAUSED"] },
        preferences: { some: { offeringId: offering.id } } }, select: { id: true } }) ||
      await tx.courseDiscoveryJob.findFirst({ where: { offeringId: offering.id, status: { in: ["RUNNING", "QUEUED"] } }, select: { id: true } }) ||
      await tx.localReaderJob.findFirst({ where: { courseId: offering.courseId, status: { in: ["LEASED", "PENDING"] },
        jobExpiresAt: { gt: now } }, select: { id: true } })) throw new Error("Preserve changed or outstanding work.");

  const publishedWorkerHead = verifyGit(claim.branch, input.release);
  const closeout = { version: 1, reason: "SOURCE_WITHDRAWN", observedAt: now.toISOString(), publishedWorkerHead,
    originalLeaseExpiresAt: claim.leaseExpiresAt, claimRevision: claim.revision, monitoringVerified: false, customerAcceptance: false };
  if (input.apply) {
    const changed = await tx.automationRun.updateMany({ where: { id: rows[0].id, status: "RUNNING", completedAt: null,
      audit: { equals: rows[0].audit as Prisma.InputJsonValue } }, data: { status: "COMPLETED", completedAt: now,
      outcome: "simulator_source_withdrawn", audit: { ...details, simulatorVerificationCloseout: closeout } as Prisma.InputJsonValue } });
    if (changed.count !== 1) throw new Error("Assignment changed during closeout.");
  }
  return { applied: input.apply, offering: input.offering, ...closeout };
}

export async function retireEndedVerification(value: Options) {
  const input = options.parse(value);
  if (new URL(process.env.DATABASE_URL ?? "").hostname !== input.host) throw new Error("Database host mismatch.");
  const result = await runWithCourseSupportWriterTransitionLease(() => withCourseSupportWriteConflictRetry(() =>
    prisma.$transaction(async tx => {
      const [clock] = await tx.$queryRaw<Array<{ now: Date }>>(Prisma.sql`SELECT clock_timestamp() AS "now"`);
      return closeEndedVerification(tx, input, clock.now);
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 15_000 })));
  if (!result.acquired) throw new Error("Simulator writer is busy.");
  return result.value;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { values } = parseArgs({ options: { offering: { type: "string" }, revision: { type: "string" },
    release: { type: "string" }, host: { type: "string" }, apply: { type: "boolean" } } });
  retireEndedVerification(options.parse(values)).then(console.log).catch(() => {
    console.error("Could not verify ended assignment. Preserve ownership and inspect the original work.");
    process.exitCode = 1;
  }).finally(() => prisma.$disconnect());
}
