import type { Prisma } from "@prisma/client";
import { describe, expect, it, vi } from "vitest";

// The persisted action-plan parser has separate contract tests. Keep this
// test focused on scheduled selection and its original-owner/source fences.
vi.mock("./course-support-batches", async importOriginal => {
  const actual = await importOriginal<typeof import("./course-support-batches")>();
  return { ...actual,
    readCourseSupportRemediationDirective: (summary: { remediation: unknown }) => summary.remediation,
    readCourseSupportRemediationClaimAttempt: ({ summary }: { summary: { claim: unknown } }) => summary.claim,
  };
});
import { collectOwnedFullRepairContinuations } from "./course-support-course-dispatch";
import { buildCourseSupportProviderSnapshotFingerprint } from "./course-support-verification";

function fixture() {
  const now = new Date("2030-01-01T12:00:00Z"), baseSha = "a".repeat(40);
  const course = { id: "course", providerFamilyKey: "FOREUP", timeZone: "America/New_York", updatedAt: now };
  const claim = { failureFingerprint: "failure", providerSnapshotFingerprint: buildCourseSupportProviderSnapshotFingerprint(course as never),
    actionPlan: { primaryAction: "IMPLEMENT_REUSABLE_SUPPORT", allowedActions: ["IMPLEMENT_REUSABLE_SUPPORT"] } };
  const batch = { id: "batch", reference: "original-batch", ownerThreadId: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
    status: "CLAIMED", baseSha, releaseSha: null, deployedAt: null, completedAt: null,
    createdAt: new Date(now.getTime() - 3600000), leaseExpiresAt: new Date(now.getTime() - 60000),
    providerFamilyKey: "FOREUP", failureFingerprint: "failure", verificationRuntimeHold: null,
    recheckDispatchKey: null, recheckDispatchStartedAt: null, recheckDispatchedAt: null,
    summary: { plannedPaths: [] as string[], searchExecutionFence: null,
      dispatchAssignmentRef: "course-assignment-12345678-1234-4234-8234-123456789abc",
      remediation: { reason: "IMPLEMENTATION_REQUIRED", workMode: "IMPLEMENT_REUSABLE_SUPPORT" }, claim },
    incidents: [{ courseId: course.id, incidentId: "incident", cycle: 1, result: "PENDING", course,
      verificationRequests: [] as { id: string }[],
      incident: { status: "AUTO_INVESTIGATING", activeBatchId: "batch", cycle: 1, engineeringOnly: true,
        providerFamilyKey: "FOREUP", failureFingerprint: "failure" } }],
  };
  const audit = { schemaVersion: 1, assignmentRef: batch.summary.dispatchAssignmentRef, tickRef: "original-tick",
    ownerThreadId: "parent", childThreadId: batch.ownerThreadId, launcherReceiptPath: "/private/launcher.receipt.private.json",
    state: "CONSUMED", baseSha, reservedAt: batch.createdAt.toISOString(), expiresAt: batch.createdAt.toISOString(),
    target: { courseId: course.id, incidentId: "incident", cycle: 1, providerFamilyKey: "FOREUP", failureFingerprint: "failure",
      updatedAt: now.toISOString(), incidentFingerprint: "b".repeat(64), trafficClass: "SYNTHETIC", searchRefs: [], detachedOutdoor: true } };
  const tx = { courseSupportBatch: { findMany: vi.fn(async () => [batch]) },
    automationRun: { findMany: vi.fn(async () => [{ audit }]) },
    coursePreference: { findMany: vi.fn(async () => []) }, providerRequestLease: { findFirst: vi.fn(async () => null) } };
  const run = () => collectOwnedFullRepairContinuations(tx as unknown as Prisma.TransactionClient, [batch] as never, now);
  return { batch, audit, tx, run, now };
}

describe("scheduled implementation follow-through", () => {
  it("returns the acknowledged original owner for an expired independent implementation with no progress", async () => {
    const f = fixture(), before = structuredClone(f.batch);
    expect(await f.run()).toEqual([expect.objectContaining({ threadId: f.batch.ownerThreadId,
      batchReference: f.batch.reference, continuationMode: "PENDING_IMPLEMENTATION", releaseSha: null })]);
    expect(f.batch).toEqual(before);
  });
  it.each(["live-lease", "changed-action", "claimed-path", "source-drift", "foreign-owner", "provider-busy", "verification"])
    ("does not wake or transfer a claim on %s", async scenario => {
      const f = fixture();
      if (scenario === "live-lease") f.batch.leaseExpiresAt = new Date(f.now.getTime() + 60000);
      if (scenario === "changed-action") f.batch.summary.claim.actionPlan.primaryAction = "VERIFY_CURRENT_RUNTIME";
      if (scenario === "claimed-path") f.batch.summary.plannedPaths.push("src/lib/owned.ts");
      if (scenario === "source-drift") f.batch.summary.claim.providerSnapshotFingerprint = "c".repeat(64);
      if (scenario === "foreign-owner") f.audit.childThreadId = "another-owner";
      if (scenario === "provider-busy") f.tx.providerRequestLease.findFirst.mockResolvedValue({ slot: 1 } as never);
      if (scenario === "verification") f.batch.incidents[0].verificationRequests.push({ id: "request" });
      expect(await f.run()).toEqual([]);
    });
});
