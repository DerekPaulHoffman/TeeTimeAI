import { z } from "zod";
import { readCourseSupportLineage } from "./course-support-lineage";

const sha = z.string().regex(/^[0-9a-f]{40}$/);
const uuid = z.string().regex(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/);
export const endedOwnerSchema = z.object({
  kind: z.literal("ENDED_IDLE_RECOVERY"), assignmentRef: z.string().regex(/^course-assignment-[a-f0-9-]{36}$/),
  owner: uuid, batch: z.string().min(1).max(200), base: sha, runtime: sha, expires: z.iso.datetime(),
  priorTurn: uuid, turn: uuid, prepared: z.iso.datetime(), completed: z.number().int().positive(),
  observed: z.number().int().positive(),
}).strict();
export type EndedOwner = z.infer<typeof endedOwnerSchema>;
type Batch = {
  ownerThreadId?: string | null; ownerAutomationRunId?: string | null; baseSha?: string;
  revision: number; reference?: string; heartbeatAt?: Date; leaseExpiresAt: Date; summary: unknown;
};

// Only a single same-owner continuation that acquired no work is eligible.
// This never grants a provider action, transfers ownership or records success.
export function matchesEndedOwner(batch: Batch, proof: unknown, head: string, now: Date) {
  const parsed = endedOwnerSchema.safeParse(proof);
  if (!parsed.success || batch.revision !== 1 || !Number.isFinite(batch.leaseExpiresAt?.getTime()) ||
      !Number.isFinite(batch.heartbeatAt?.getTime())) return false;
  const p = parsed.data;
  const summary = z.object({
    dispatchAssignmentRef: z.literal(p.assignmentRef),
    backgroundRecoveryRunV1: z.object({schemaVersion: z.literal(1), recoveredAt: z.iso.datetime(), ownerThreadId: z.literal(p.owner)}),
    remediation: z.object({workMode: z.literal("IMPLEMENT_REUSABLE_SUPPORT")}),
    searchExecutionFence: z.object({
      settled:z.literal(true), probeCount:z.literal(0), teeSearchCount:z.literal(0), preferenceCount:z.literal(0),
      batchSearchCount:z.literal(0), reasons:z.tuple([]), memberships:z.tuple([]), deletedSearchRefs:z.tuple([]),
      probeEvidenceBySearch:z.tuple([]), probeEvidenceRefs:z.tuple([]), providerExecutionAttemptCourseRefs:z.tuple([]),
      searchExecutionMayHaveStartedCourseRefs:z.tuple([]),
    }),
    releaseProvenance: z.nullish(z.never()), recheckDispatch: z.nullish(z.never()),
  }).safeParse(batch.summary);
  const lineage = readCourseSupportLineage(batch.summary);
  if (!summary.success || lineage?.completeness !== "COMPLETE_FROM_CLAIM" ||
      lineage.originalAutomationRunId !== batch.ownerAutomationRunId || lineage.events.length !== 2) return false;
  const recovered = summary.data.backgroundRecoveryRunV1.recoveredAt;
  const [claim, transfer] = lineage.events;
  return p.owner === batch.ownerThreadId && p.batch === batch.reference && p.base === batch.baseSha && head === p.runtime &&
    p.turn !== p.priorTurn && p.expires === batch.leaseExpiresAt.toISOString() &&
    claim.ownerThreadId === p.owner && claim.actorThreadId === p.owner && transfer.kind === "RECOVERY_TRANSFER" &&
    transfer.ownerThreadId === p.owner && transfer.actorThreadId === p.owner && transfer.previousOwnerThreadId === p.owner &&
    transfer.observedAt === recovered && batch.heartbeatAt?.toISOString() === recovered &&
    Date.parse(p.prepared) <= Date.parse(recovered) && Date.parse(recovered) < +batch.leaseExpiresAt &&
    Date.parse(recovered) <= p.completed * 1000 + 999 && p.completed * 1000 <= p.observed &&
    p.observed >= +batch.leaseExpiresAt && p.observed <= +now && +now - p.observed < 16 * 60_000;
}
