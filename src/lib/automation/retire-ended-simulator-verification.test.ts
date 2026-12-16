import { describe, expect, it, vi } from "vitest";
import type { Prisma } from "@prisma/client";
import { getSimulatorOfferingSourceFingerprint } from "../simulators/source-fingerprint";
import { createSimulatorSupportIntentDigest, type SimulatorSupportSource } from "./simulator-support-policy";
import { closeEndedVerification } from "../../../scripts/automation/retire-ended-simulator-verification";

function fixture() {
  const release = "a".repeat(40), baseSha = "b".repeat(40), when = "2026-10-01T12:00:00.000Z";
  const now = new Date("2026-10-10T12:00:00Z");
  const offering = { id: "bay", courseId: "course", course: { timeZone: "America/New_York" }, active: true,
    kind: "SIMULATOR", monitoringRevision: 0, supportedDurationsMinutes: [],
    simulatorSupportIncident: { id: "incident", reason: "DISCOVERY_CODE_REPAIR", updatedAt: new Date(when), status: "AUTO_INVESTIGATING" } };
  const fingerprint = getSimulatorOfferingSourceFingerprint(offering as unknown as Parameters<typeof getSimulatorOfferingSourceFingerprint>[0]);
  const search = { id: "s", user: { id: "u" }, trafficClass: "PUBLIC", date: new Date(when), createdAt: new Date(when),
    endTime: "17:00", mode: "SIMULATOR", status: "COMPLETED", checkStatus: "STOPPED", scheduleVersion: 2, alertGeneration: 0,
    additionalEmails: [], preferences: [{ offeringId: "bay", courseId: "course", rank: 1 }] };
  const audit = { schemaVersion: 1, assignmentRef: "a", tickRef: "t", ownerThreadId: "owner", childThreadId: "child",
    baseSha, state: "CONSUMED", reservedAt: when, expiresAt: when,
    target: { courseId: "course", offeringId: "bay", mode: "SIMULATOR", incidentId: "incident", cycle: 1, updatedAt: when,
      trafficClass: "REAL", providerFamilyKey: "UNKNOWN", failureFingerprint: fingerprint, offeringSourceFingerprint: fingerprint,
      searchRefs: [{ id: "s", alertGeneration: 0, scheduleVersion: 1,
        intentDigest: createSimulatorSupportIntentDigest(search as unknown as SimulatorSupportSource) }],
      fullRepair: { version: 1, kind: "FAILED_LEARNER_FULL_REPAIR", incidentId: "incident", failedJobId: "job",
        offeringSourceFingerprint: fingerprint, learningSourceFingerprint: fingerprint } },
    simulatorClaim: { phase: "VERIFYING", revision: 1, claimedAt: when, leaseExpiresAt: when, token: "fixture", releaseSha: release,
      originalSourceFingerprint: fingerprint, sourceFingerprint: fingerprint, branch: "worker", offeringRevision: 0,
      plannedPaths: ["path"], verificationCycle: 0, recheckQueuedAt: null,
      deployment: { source: "git", branch: "main", commitSha: release, deploymentId: "d", deploymentUrl: "https://app.vercel.app",
        aliases: ["teetimespot.com", "www.teetimespot.com"], state: "READY", deployedAt: when } },
    simulatorReleaseProvenance: { releaseSha: release, originalBaseSha: baseSha, committedPaths: ["path"],
      metadataOnlyReuse: false, descendantVerified: true, upstreamDescendantVerified: true } };
  const update = vi.fn().mockResolvedValue({ count: 1 }), busy = vi.fn().mockResolvedValue(null);
  const tx = { automationRun: { findMany: async () => [{ id: "r", audit }], updateMany: update },
    teeSearch: { findUnique: async () => search, findFirst: busy }, courseOffering: { findUnique: async () => offering },
    courseDiscoveryJob: { findUnique: async () => ({ status: "FAILED", completedAt: now, courseId: "course",
      offeringId: "bay", sourceFingerprint: fingerprint }), findFirst: busy }, localReaderJob: { findFirst: busy } };
  const git = vi.fn(() => release);
  const run = (apply = true) => closeEndedVerification(tx as unknown as Prisma.TransactionClient,
    { offering: "bay", host: "example", revision: 1, release, apply }, now, git);
  return { audit, search, offering, run, update, busy, git };
}

describe("ended simulator verification", () => {
  it("only closes the exact audit and never claims success", async () => {
    const { run, update, audit } = fixture();
    expect(await run(false)).toMatchObject({ applied: false });
    expect(update).not.toHaveBeenCalled();
    expect(await run()).toMatchObject({ applied: true, monitoringVerified: false, customerAcceptance: false });
    expect(update.mock.calls[0][0]).toMatchObject({ where: { status: "RUNNING", audit: { equals: audit } },
      data: { status: "COMPLETED", outcome: "simulator_source_withdrawn", audit: { ...audit, simulatorVerificationCloseout: { claimRevision: 1 } } } });
  });
  it.each(["active", "new demand", "edited", "revision", "lease", "unpublished", "changed", "release", "in flight"])("preserves %s work", async reason => {
    const { run, search, busy, audit, offering, git, update } = fixture();
    if (reason === "active") search.status = "ACTIVE";
    if (reason === "new demand") busy.mockResolvedValue({ id: "other" });
    if (reason === "edited") search.endTime = "18:00";
    if (reason === "revision") audit.simulatorClaim.revision++;
    if (reason === "lease") audit.simulatorClaim.leaseExpiresAt = "2026-10-10T11:58:00Z";
    if (reason === "unpublished") git.mockImplementation(() => { throw new Error("unmerged"); });
    if (reason === "changed") offering.monitoringRevision++;
    if (reason === "release") audit.simulatorClaim.deployment.aliases.pop();
    if (reason === "in flight") Object.assign(audit, { simulatorRepairPending: {} });
    await expect(run()).rejects.toThrow();
    expect(update).not.toHaveBeenCalled();
  });
  it("refuses a concurrent audit change", async () => {
    const { run, update } = fixture();
    update.mockResolvedValue({ count: 0 });
    await expect(run()).rejects.toThrow("changed during closeout");
  });
});
