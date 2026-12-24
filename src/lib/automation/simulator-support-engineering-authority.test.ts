import { Prisma } from "@prisma/client";
import { describe, expect, it, vi } from "vitest";
import { getSimulatorOfferingSourceFingerprint } from "@/lib/simulators/source-fingerprint";
import { listSimulatorSupportDispatchCandidates, validateSimulatorEngineeringAuthority } from "./simulator-support-incidents";
import { parseCourseDispatchAudit, type CourseDispatchAudit } from "./course-support-course-dispatch";
import type { SimulatorEngineeringAuthority } from "./simulator-support-policy";
import { readSimulatorResearchState, SIMULATOR_RESEARCH_IMPLEMENTATION_VERSION } from "./simulator-support-research-policy";

const now = new Date("2026-10-08T14:00:00Z");
function fixture() {
  const offering = { id: "offering", courseId: "course", kind: "SIMULATOR", active: true, publicAccessStatus: "UNVERIFIED", bookingUrl: "https://official.example.test/book",
    evidenceUrl: null, verifiedAt: null, providerFamilyKey: null, providerMetadata: null, maxPartySize: null, supportedDurationsMinutes: [],
    bookingWindowDaysAhead: null, bookingReleaseTimeLocal: null, monitoringMode: "AUTOMATIC", course: { timeZone: "UTC" } };
  const fingerprint = getSimulatorOfferingSourceFingerprint(offering);
  const audit: CourseDispatchAudit = { schemaVersion: 1, tickRef: "prior", assignmentRef: "original", state: "CONSUMED", ownerThreadId: "parent", childThreadId: "native-child",
    baseSha: "a".repeat(40), reservedAt: "2026-10-08T11:00:00Z", launchStartedAt: "2026-10-08T11:00:01Z", boundAt: "2026-10-08T11:00:02Z", consumedAt: "2026-10-08T11:00:03Z", expiresAt: "2026-10-08T11:10:00Z",
    target: { mode: "SIMULATOR", offeringId: "offering", offeringSourceFingerprint: fingerprint, incidentId: "incident", courseId: "course", cycle: 1,
      providerFamilyKey: "SIMULATOR_SOURCE_PENDING", failureFingerprint: fingerprint, updatedAt: "2026-10-08T11:00:00Z", trafficClass: "SYNTHETIC",
      searchRefs: [{ id: "ended-test", scheduleVersion: 0, alertGeneration: 0, intentDigest: "d".repeat(64) }] },
    simulatorClaim: { token: "private", revision: 5, phase: "CLAIMED", claimedAt: "2026-10-08T11:00:03Z", leaseExpiresAt: "2026-10-08T11:20:00Z",
      sourceFingerprint: fingerprint, originalSourceFingerprint: fingerprint, offeringRevision: 0, plannedPaths: [], releaseSha: null, branch: "worker", deployment: null, recheckQueuedAt: null, verificationCycle: 0 } };
  const row = { id: "origin", kind: "OTHER", status: "COMPLETED", outcome: "simulator_retryable_failed", completedAt: new Date("2026-10-08T11:05:00Z"), audit };
  const rows = [row];
  const tx = { simulatorSupportIncident: { findMany: vi.fn(async () => [{ id: "incident", offeringId: "offering", offering, updatedAt: now }]) },
    coursePreference: { findMany: vi.fn(async () => []) }, automationRun: { findMany: vi.fn(async (args: { where: { id?: { in: string[] } } }) =>
      args.where.id ? rows.filter(candidate => args.where.id!.in.includes(candidate.id)) : rows) } };
  const authority: SimulatorEngineeringAuthority = { schemaVersion: 1, originRunId: "origin", originAssignmentRef: "original", originSourceFingerprint: fingerprint,
    lineageRunId: "origin", lineageAssignmentRef: "original", sourceFingerprint: fingerprint };
  return { offering, audit, row, rows, tx, authority, client: tx as unknown as Prisma.TransactionClient };
}

describe("durable simulator engineering authority", () => {
  it.each(["new handoff", "old handoff", "already tried", "denied", "spent budget"])("retains repeated-closeout fencing unless there is new unused source evidence: %s", async scenario => {
    const f = fixture(), official = "https://official.example.test/", alternative = "https://calendar.example.test/booking/new-source";
    Object.assign(f.offering.course, { website: official });
    f.row.outcome = "simulator_research_failed";
    const prior = structuredClone(f.row);
    prior.id = "previous";
    f.rows.push(prior);
    f.row.completedAt = now;
    const fingerprint = getSimulatorOfferingSourceFingerprint(f.offering), observedAt = new Date(now.getTime() - 60_000).toISOString();
    const evidence = { sourceFingerprint: fingerprint, accessControlsObserved: true, accessControls: [], method: "HTTP" };
    const publicReceipt = { source: "official", requestedUrl: official, sourceUrl: official, sourceFingerprint: fingerprint,
      observedAt, requestId: "11111111-1111-4111-8111-111111111111", outcome: "READ", rendered: false, httpStatus: 200,
      publicReadEvidence: evidence };
    const failure = { source: "booking", requestedUrl: f.offering.bookingUrl, sourceUrl: f.offering.bookingUrl, sourceFingerprint: fingerprint,
      observedAt: now.toISOString(), requestId: "22222222-2222-4222-8222-222222222222", outcome: "HARD_FAILED", rendered: false,
      httpStatus: 0, failure: { stage: "PUBLIC_READ", category: "BUDGET", code: "PUBLIC_BODY_LIMIT" } };
    const history = [publicReceipt, failure];
    if (scenario === "spent budget") history.unshift(...Array.from({ length: 4 }, () => ({ ...publicReceipt })));
    f.audit.simulatorResearch = readSimulatorResearchState({ version: 1, sourceFingerprint: fingerprint, readCount: history.length,
      history, links: [alternative], bookingLinks: [alternative], bookingLinkRoles: [{ url: alternative,
        observedAt: scenario === "old handoff" ? prior.completedAt.toISOString() : observedAt }], linkBaseUrl: official, inFlight: null }, fingerprint);
    if (scenario === "already tried") prior.audit.simulatorResearch = readSimulatorResearchState({ version: 1, sourceFingerprint: fingerprint,
      readCount: 1, history: [{ ...publicReceipt, requestedUrl: alternative, sourceUrl: alternative }], links: [], bookingLinks: [], linkBaseUrl: null, inFlight: null }, fingerprint);
    if (scenario === "denied") Object.assign(f.audit, { simulatorResearchPriorFailures: { version: 1, sourceFingerprint: fingerprint,
      routes: [{ url: alternative, rendered: true, httpStatus: 403 }] } });
    const before = JSON.stringify(f.rows);
    expect(await listSimulatorSupportDispatchCandidates(now, f.client)).toHaveLength(scenario === "new handoff" ? 1 : 0);
    expect(JSON.stringify(f.rows)).toBe(before);
  });
  it.each(["plain handoff", "controller attempted", "current plain stopped", "access retained"])("distinguishes actual research from repeated coarse closeout labels: %s", async scenario => {
    const f = fixture(), homepage = "https://official.example.test/";
    f.offering.bookingUrl = homepage; Object.assign(f.offering.course, { website: homepage });
    const fingerprint = getSimulatorOfferingSourceFingerprint(f.offering);
    Object.assign(f.audit.target, { offeringSourceFingerprint: fingerprint, failureFingerprint: fingerprint });
    Object.assign(f.audit.simulatorClaim!, { sourceFingerprint: fingerprint, originalSourceFingerprint: fingerprint });
    const failure = { stage: "PUBLIC_READ", category: "UNKNOWN", code: "UNCLASSIFIED_FAILURE", researchPhase: "BROWSER_REQUEST",
      sourceLocation: "src/lib/automation/simulator-interactive-browser.ts:263" };
    const legacy = { source: "booking", requestedUrl: homepage, sourceUrl: homepage, sourceFingerprint: fingerprint,
      observedAt: "2026-10-08T11:04:00.000Z", httpStatus: 0, rendered: true, outcome: "HARD_FAILED",
      requestId: "11111111-1111-4111-8111-111111111111", failure, researchImplementationVersion: "public-calendar-document-scoped-evidence-v37" };
    f.audit.simulatorResearch = readSimulatorResearchState({ version: 1, sourceFingerprint: fingerprint, readCount: 1,
      history: [legacy], inFlight: null, links: [], bookingLinks: [], linkBaseUrl: null }, fingerprint);
    f.row.outcome = "simulator_research_failed";
    f.rows.push({ ...structuredClone(f.row), id: "previous" });
    Object.assign(f.audit, { reservedAt: "2026-10-08T11:05:01Z", launchStartedAt: "2026-10-08T11:05:02Z",
      boundAt: "2026-10-08T11:05:03Z", consumedAt: "2026-10-08T11:05:04Z" });
    f.audit.simulatorClaim!.claimedAt = f.audit.consumedAt!;
    f.row.completedAt = new Date("2026-10-08T11:06:00Z");
    const plain = { ...legacy, observedAt: "2026-10-08T11:05:30.000Z", httpStatus: 200, rendered: false, outcome: "READ", failure: undefined,
      requestId: "22222222-2222-4222-8222-222222222222", researchImplementationVersion: scenario === "current plain stopped" ? SIMULATOR_RESEARCH_IMPLEMENTATION_VERSION : "public-calendar-document-scoped-evidence-v38",
      publicReadEvidence: { method: "HTTP", sourceFingerprint: fingerprint, accessControlsObserved: true, accessControls: [] } };
    const history = scenario === "controller attempted" ? [plain, { ...legacy,
      researchImplementationVersion: SIMULATOR_RESEARCH_IMPLEMENTATION_VERSION, observedAt: "2026-10-08T11:05:35.000Z" }] : [plain];
    f.audit.simulatorResearch = readSimulatorResearchState({ version: 1, sourceFingerprint: fingerprint, readCount: history.length,
      history, inFlight: null, links: [], bookingLinks: [], linkBaseUrl: null }, fingerprint);
    Object.assign(f.audit, { simulatorResearchPriorFailures: { version: 1, sourceFingerprint: fingerprint,
      routes: [{ url: homepage, rendered: true, httpStatus: 0, failure, observedAt: legacy.observedAt,
        requestId: legacy.requestId, researchImplementationVersion: legacy.researchImplementationVersion },
      ...(scenario === "access retained" ? [{ url: homepage, rendered: false, httpStatus: 403 }] : [])] } });
    const before = JSON.stringify(f.rows);
    expect(await listSimulatorSupportDispatchCandidates(now, f.client)).toHaveLength(scenario === "plain handoff" ? 1 : 0);
    expect(JSON.stringify(f.rows)).toBe(before);
  });
  it.each(["repaired controller", "current controller failure", "different failure", "access barrier", "future failure"])("reconsiders only a different public read after a known controller repair: %s", async scenario => {
    const f = fixture(), homepage = "https://official.example.test/";
    f.offering.bookingUrl = homepage; Object.assign(f.offering.course, { website: homepage });
    const fingerprint = getSimulatorOfferingSourceFingerprint(f.offering);
    Object.assign(f.audit.target, { offeringSourceFingerprint: fingerprint, failureFingerprint: fingerprint });
    Object.assign(f.audit.simulatorClaim!, { sourceFingerprint: fingerprint, originalSourceFingerprint: fingerprint });
    Object.assign(f.authority, { sourceFingerprint: fingerprint, originSourceFingerprint: fingerprint });
    const failure = { stage: "PUBLIC_READ", category: "UNKNOWN", code: "UNCLASSIFIED_FAILURE", researchPhase: "BROWSER_REQUEST",
      sourceLocation: scenario === "different failure" ? "src/lib/automation/simulator-interactive-browser.ts:262" : "src/lib/automation/simulator-interactive-browser.ts:263" };
    const observedAt = scenario === "future failure" ? new Date(now.getTime() + 1).toISOString() : "2026-10-08T11:04:00.000Z";
    const legacy = { source: "booking", requestedUrl: homepage, sourceUrl: homepage, sourceFingerprint: fingerprint,
      observedAt, httpStatus: 0, rendered: true, outcome: "HARD_FAILED", requestId: "11111111-1111-4111-8111-111111111111", failure,
      researchImplementationVersion: scenario === "current controller failure" ? "public-calendar-document-scoped-evidence-v38" : "public-calendar-document-scoped-evidence-v37" };
    f.audit.simulatorResearch = readSimulatorResearchState({ version: 1, sourceFingerprint: fingerprint, readCount: 1, history: [legacy],
      inFlight: null, links: [], bookingLinks: [], linkBaseUrl: null }, fingerprint);
    if (scenario === "access barrier") Object.assign(f.audit, { simulatorResearchPriorFailures: { version: 1, sourceFingerprint: fingerprint,
      routes: [{ url: homepage, rendered: false, httpStatus: 403 }] } });
    f.row.outcome = "simulator_research_failed";
    const before = JSON.stringify(f.audit);
    expect(await listSimulatorSupportDispatchCandidates(now, f.client)).toHaveLength(scenario === "repaired controller" ? 1 : 0);
    expect(JSON.stringify(f.audit)).toBe(before);
  });

  it.each([false, true])("reconsiders an unused official render after a linked calendar; protected=%s", async protectedRead => {
    const f = fixture(), homepage = "https://official.example.test/", calendar = "https://calendar.example.test/services";
    f.offering.bookingUrl = homepage;
    Object.assign(f.offering.course, { website: homepage });
    const fingerprint = getSimulatorOfferingSourceFingerprint(f.offering);
    Object.assign(f.audit.target, { offeringSourceFingerprint: fingerprint, failureFingerprint: fingerprint });
    Object.assign(f.audit.simulatorClaim!, { sourceFingerprint: fingerprint, originalSourceFingerprint: fingerprint });
    Object.assign(f.authority, { sourceFingerprint: fingerprint, originSourceFingerprint: fingerprint });
    const observedAt = new Date(now.getTime() - 90 * 60_000).toISOString();
    const evidence = { sourceFingerprint: fingerprint, accessControlsObserved: true, accessControls: [], method: "HTTP" };
    const receipt = { observedAt, sourceFingerprint: fingerprint, httpStatus: 200, outcome: "READ", rendered: false,
      researchImplementationVersion: SIMULATOR_RESEARCH_IMPLEMENTATION_VERSION, publicReadEvidence: evidence };
    f.audit.simulatorResearch = readSimulatorResearchState({ version: 1, sourceFingerprint: fingerprint, readCount: 3, inFlight: null,
      history: [
        { ...receipt, source: "booking", requestedUrl: homepage, sourceUrl: homepage, requestId: "11111111-1111-4111-8111-111111111111" },
        { ...receipt, source: "link", requestedUrl: calendar, sourceUrl: calendar, requestId: "22222222-2222-4222-8222-222222222222" },
        { ...receipt, source: "link", requestedUrl: calendar, sourceUrl: `${calendar}/public-service`, rendered: true,
          requestId: "33333333-3333-4333-8333-333333333333", renderWarning: "SECONDARY_REQUESTS_BLOCKED",
          publicReadEvidence: { ...evidence, method: "BROWSER", renderComplete: false,
            accessControls: protectedRead ? ["ACCOUNT_REQUIRED"] : [] } },
      ], links: [calendar], bookingLinks: [calendar], bookingLinkRoles: [{ url: calendar, observedAt }],
      linkBaseUrl: `${calendar}/public-service`, venueLinkRoles: [] }, fingerprint);
    const before = JSON.stringify(f.audit);
    expect(await listSimulatorSupportDispatchCandidates(now, f.client)).toHaveLength(protectedRead ? 0 : 1);
    expect(JSON.stringify(f.audit)).toBe(before);
  });

  it("admits the unresolved incident from a positively consumed historical synthetic claim, without any active alert", async () => {
    const f = fixture();
    const candidates = await listSimulatorSupportDispatchCandidates(now, f.client);
    expect(candidates).toMatchObject([{ sources: [], engineeringAuthority: f.authority, engineeringSearchRefs: f.audit.target.searchRefs }]);
    expect(f.tx.coursePreference.findMany.mock.calls[0][0]).toMatchObject({ where: { teeSearch: { status: "ACTIVE" } } });
  });

  it.each(["missing authority", "unconsumed", "real demand", "malformed child", "missing binding", "unknown outcome", "wrong fingerprint"])("rejects %s as durable engineering authority", async scenario => {
    const f = fixture();
    if (scenario === "missing authority") f.rows.length = 0;
    if (scenario === "unconsumed") f.audit.state = "BOUND";
    if (scenario === "real demand") f.audit.target.trafficClass = "REAL";
    if (scenario === "malformed child") (f.audit as unknown as { childThreadId: unknown }).childThreadId = 123;
    if (scenario === "missing binding") delete f.audit.boundAt;
    if (scenario === "unknown outcome") f.row.outcome = "arbitrary_completed";
    if (scenario === "wrong fingerprint") f.audit.simulatorClaim!.sourceFingerprint = "e".repeat(64);
    expect(await listSimulatorSupportDispatchCandidates(now, f.client)).toEqual([]);
  });

  it("requires original root provenance even when the latest row claims engineering authority", async () => {
    const f = fixture();
    f.audit.target.engineeringAuthority = f.authority;
    await expect(validateSimulatorEngineeringAuthority(f.client, f.authority, f.audit.target, now)).rejects.toThrow("original consumed");
  });

  it("keeps current lineage through adopted source changes and rejects another incident or forged root", async () => {
    const f = fixture(), nextFingerprint = "b".repeat(64);
    const lineageAudit = structuredClone(f.audit);
    lineageAudit.assignmentRef = "replacement";
    lineageAudit.target.engineeringAuthority = f.authority;
    lineageAudit.simulatorClaim!.sourceFingerprint = nextFingerprint;
    const lineage = { ...f.row, id: "lineage", audit: lineageAudit };
    f.rows.push(lineage);
    const authority = { ...f.authority, lineageRunId: "lineage", lineageAssignmentRef: "replacement", sourceFingerprint: nextFingerprint };
    await expect(validateSimulatorEngineeringAuthority(f.client, authority, { ...f.audit.target, offeringSourceFingerprint: nextFingerprint }, now)).resolves.toBeDefined();
    await expect(validateSimulatorEngineeringAuthority(f.client, authority, { ...f.audit.target, incidentId: "another", offeringSourceFingerprint: nextFingerprint }, now)).rejects.toThrow("original consumed");
    await expect(validateSimulatorEngineeringAuthority(f.client, { ...authority, originRunId: "missing" }, { ...f.audit.target, offeringSourceFingerprint: nextFingerprint }, now)).rejects.toThrow("original consumed");
  });

  it("can prove newest current lineage within 64 rows but fails closed when evidence would require another read", async () => {
    const valid = fixture();
    valid.rows.push(...Array.from({ length: 63 }, (_, index) => ({ ...valid.row, id: `old-${index}`, outcome: "unknown" })));
    expect(await listSimulatorSupportDispatchCandidates(now, valid.client)).toHaveLength(1);
    valid.row.outcome = "unknown";
    await expect(listSimulatorSupportDispatchCandidates(now, valid.client)).rejects.toThrow("bounded read limit");
  });

  it("does not accept malformed engineering metadata or empty provenance references in the dispatch parser", () => {
    const f = fixture();
    f.audit.target.engineeringAuthority = { ...f.authority, extra: "unknown" } as SimulatorEngineeringAuthority;
    expect(parseCourseDispatchAudit(f.audit)).toBeNull();
    f.audit.target.engineeringAuthority = f.authority;
    f.audit.target.searchRefs = [];
    expect(parseCourseDispatchAudit(f.audit)).toBeNull();
  });
});
