import type { Prisma } from "@prisma/client";
import { describe, expect, it, vi } from "vitest";
import { baySource, bayScope, validBayPair, saveBayRecipe } from "./simulator-bay-recovery";
import type { RentalProof } from "./simulator-background-check";
import { hashAccessRecipe, parseAccessRecipe } from "@/lib/course-discovery/recipe";

const root = "https://example.org/";
const source = (path = "golf-simulator") => ({ bookingUrl: root + path, evidenceUrl: root + path, course: { website: root } });

describe("unbound simulator bay source admission", () => {
  it.each(["golf-simulator", "golf-simulators"])("accepts the exact first-party dedicated %s page and matching evidence", path => {
    expect(baySource(source(path))).toBe(true);
  });
  it.each([
    "http://example.org/golf-simulator", "https://other.example.org/golf-simulator", "https://www.example.org/golf-simulator",
    "https://example.org/", "https://example.org/book", "https://example.org/golf-simulator/book",
    "https://example.org/other/golf-simulator", "https://example.org/golf-simulator?session=private",
    "https://example.org/golf-simulator#private", "https://user:password@example.org/golf-simulator",
    "https://example.org:8443/golf-simulator", "https://example.org/golf%2Dsimulator", "file:///golf-simulator", "not a URL",
  ])("rejects an unrelated, ambiguous or unsafe booking source: %s", bookingUrl => {
    expect(baySource({ ...source(), bookingUrl, evidenceUrl: bookingUrl })).toBe(false);
  });
  it.each([null, "http://example.org/", "https://example.org/about", "https://example.org/?token=private",
    "https://example.org/#private", "https://user:password@example.org/", "https://example.org:8443/"])
    ("requires a canonical credential-free HTTPS root: %s", website => {
      expect(baySource({ ...source(), course: { website } })).toBe(false);
    });
  it("requires both the observed booking page and its exact evidence URL", () => {
    for (const change of [{ bookingUrl: null }, { evidenceUrl: null }, { evidenceUrl: root },
      { evidenceUrl: root + "golf-simulators" }, { evidenceUrl: "https://other.example.org/golf-simulator" }])
      expect(baySource({ ...source(), ...change })).toBe(false);
  });
});

describe("independent one-hour bay verification pair", () => {
  const now = Date.parse("2030-01-01T12:00:00Z");
  const first = (): RentalProof => ({ observedAt: new Date(now - 10000).toISOString(), starts: 3,
    date: "2030-01-04", runtime: "a".repeat(40), offeringId: "offering", revision: 12, source: "b".repeat(64) });
  const second = (): RentalProof => ({ ...first(), observedAt: new Date(now - 5000).toISOString(), starts: 2, date: "2030-01-05" });
  it("requires independent increasing observations of one exact recipe/runtime and consecutive venue dates", () => {
    const a = first(), b = second(), snapshot = structuredClone([a, b]);
    expect(validBayPair(a, b, now)).toBe(true);
    expect([a, b]).toEqual(snapshot);
    expect(validBayPair(b, a, now)).toBe(false);
  });
  it.each([
    { source: "c".repeat(64) }, { runtime: "c".repeat(40) }, { offeringId: "another" }, { revision: 13 },
    { date: "2030-01-04" }, { date: "2030-01-06" }, { date: "2030-01-03" },
    { observedAt: new Date(now - 10000).toISOString() }, { observedAt: new Date(now - 11000).toISOString() },
    { observedAt: "invalid" }, { observedAt: new Date(now + 5001).toISOString() },
  ])("rejects drift, duplicate observations or incomplete date coverage: %j", change => {
    expect(validBayPair(first(), { ...second(), ...change }, now)).toBe(false);
  });
  it.each([0, -1, 0.5, NaN, Infinity])("requires positive integral slot counts on both reads: %s", starts => {
    expect(validBayPair({ ...first(), starts }, second(), now)).toBe(false);
    expect(validBayPair(first(), { ...second(), starts }, now)).toBe(false);
  });
  it.each(["", "recipe-id", "b".repeat(63), "b".repeat(65), "g".repeat(64)])("requires an actual identical recipe hash: %s", source => {
    expect(validBayPair({ ...first(), source }, { ...second(), source }, now)).toBe(false);
  });
  it.each(["", "release-name", "a".repeat(39), "a".repeat(41), "g".repeat(40)])("requires an actual identical runtime SHA: %s", runtime => {
    expect(validBayPair({ ...first(), runtime }, { ...second(), runtime }, now)).toBe(false);
  });
  it("enforces both freshness bounds including the permitted five-second clock offset", () => {
    expect(validBayPair({ ...first(), observedAt: new Date(now - 300000).toISOString() },
      { ...second(), observedAt: new Date(now + 5000).toISOString() }, now)).toBe(true);
    expect(validBayPair({ ...first(), observedAt: new Date(now - 300001).toISOString() }, second(), now)).toBe(false);
    expect(validBayPair({ ...first(), observedAt: new Date(now + 5001).toISOString() },
      { ...second(), observedAt: new Date(now + 5002).toISOString() }, now)).toBe(false);
    expect(validBayPair({ ...first(), observedAt: new Date(now - 300002).toISOString() },
      { ...second(), observedAt: new Date(now - 300001).toISOString() }, now)).toBe(false);
  });
  it.each([["2030-01-31", "2030-02-01"], ["2028-02-28", "2028-02-29"], ["2028-02-29", "2028-03-01"],
    ["2029-12-31", "2030-01-01"]])("uses calendar-day succession across %s to %s", (a, b) => {
    expect(validBayPair({ ...first(), date: a }, { ...second(), date: b }, now)).toBe(true);
  });
  it.each(["invalid", "2029-02-30", "2030-01-04T00:00:00Z"])("does not normalize malformed requested dates into a proof: %s", date => {
    expect(validBayPair({ ...first(), date }, second(), now)).toBe(false);
    expect(validBayPair(first(), { ...second(), date }, now)).toBe(false);
  });
});

describe("detached bay recovery scope", () => {
  it("excludes customer demand, existing recipes/readers/jobs and settled or not-yet-due incidents", () => {
    const now = new Date("2030-01-01T12:00:00Z");
    expect(bayScope(now)).toMatchObject({
      active: true, kind: "SIMULATOR", publicAccessStatus: "PUBLIC", monitoringMode: "AUTOMATIC",
      automationEligibility: "UNKNOWN", monitoringState: "UNKNOWN", activeAccessRecipeId: null,
      observationToken: null, publicCalendar: null, providerFamilyKey: null,
      simulatorSupportIncident: { status: "AUTO_INVESTIGATING", reason: "DISCOVERY_CODE_REPAIR", resolvedAt: null,
        OR: [{ retryAt: null }, { retryAt: { lte: now } }] },
      preferences: { none: { teeSearch: { status: { in: ["ACTIVE", "PAUSED"] } } } },
      discoveryJobs: { none: { activeTargetKey: { not: null } } },
    });
  });
});

function adoption() {
  const now = new Date("2030-01-01T12:00:00Z"), runtime = "a".repeat(40), runId = "reserved-run";
  const o = { id: "offering", courseId: "course", monitoringRevision: 12, activeAccessRecipeId: null,
    bookingUrl: root + "golf-simulator", evidenceUrl: root + "golf-simulator", providerFamilyKey: null, providerMetadata: null,
    publicAccessStatus: "PUBLIC", automationEligibility: "UNKNOWN", supportedDurationsMinutes: [60], maxPartySize: null,
    course: { name: "Example Golf", address: "10 Main St, Example, CT 06066, USA", website: root,
      phone: "+17815550123", timeZone: "America/New_York" }, incident: { id: "incident" } };
  const recipe = parseAccessRecipe({ schemaVersion: 1, engine: "EXISTING_ADAPTER",
    target: { kind: "SIMULATOR", courseId: o.courseId, offeringId: o.id },
    source: { venueName: o.course.name, venueAddress: o.course.address, officialUrl: root, bookingUrl: o.bookingUrl,
      providerFamily: "PLAYBYPOINT", timeZone: o.course.timeZone },
    adapter: { family: "PLAYBYPOINT", entryUrl: o.bookingUrl, bookingRoot: "https://book.example.org/",
      widgetUrl: "https://greenfield.playbypoint.com/booking/select?whiteLabelHost=true&whiteLabelFacilityUuid=13bb78da-12d1-6280-3b0e-0234297bb93d",
      facilityUuid: "13bb78da-12d1-6280-3b0e-0234297bb93d", facilityId: "463", timeZone: o.course.timeZone,
      warmTransport: "NATIVE_CHROME", requiredCapability: "LOCAL_CHROME", resources: [{ id: "4642", name: "Golf Bay" }] } });
  const proof: RentalProof = { offeringId: o.id, revision: 12, runtime, source: hashAccessRecipe(recipe),
    date: "2030-01-04", observedAt: new Date(+now - 10000).toISOString(), starts: 2 };
  const parameters = { date: proof.date, timeZone: o.course.timeZone, durationMinutes: 60, players: 1, startTime: "10:00", endTime: "12:00" };
  const reads = { recipe, first: { proof, parameters }, second: { proof: { ...proof, date: "2030-01-05",
    observedAt: new Date(+now - 5000).toISOString() }, parameters: { ...parameters, date: "2030-01-05" } } };
  const reservation = { id: runId, promptVersion: "simulator-public-recovery-v1", runtimeVersion: runtime,
    outcome: "verification_reserved", startedAt: new Date(+now - 20000),
    audit: { scheduled: true, offeringId: o.id, incidentId: o.incident.id, revision: 12, strategy: "numbered-bays-v1" } };
  const create = vi.fn(async () => ({ id: "new-recipe" }));
  const owner = vi.fn(async ({ where }: { where: { id: string; promptVersion: string; runtimeVersion: string; outcome: string;
    startedAt: { gte: Date }; AND: { audit: { path: string[]; equals: unknown } }[] } }) => {
    const fields = reservation.audit as Record<string, unknown>;
    return where.id === reservation.id && where.promptVersion === reservation.promptVersion &&
      where.runtimeVersion === reservation.runtimeVersion && where.outcome === reservation.outcome &&
      +reservation.startedAt >= +where.startedAt.gte && where.AND.every(row => row.audit.path.length === 1 &&
        fields[row.audit.path[0]] === row.audit.equals) ? { id: reservation.id } : null;
  });
  const calendar = vi.fn(async () => ({ offeringId: "capable-local-reader" }));
  const tx = { simulatorCalendar: { findFirst: calendar }, automationRun: { findFirst: owner },
    courseAccessRecipe: { findFirst: vi.fn(async () => ({ version: 2 })), create } };
  const save = () => saveBayRecipe(tx as unknown as Prisma.TransactionClient,
    o as unknown as Parameters<typeof saveBayRecipe>[1], reads, runId, runtime, now);
  return { o, reads, reservation, create, owner, calendar, tx, save, now, runtime };
}

describe("bay recipe adoption authority", () => {
  it("uses the exact current reservation and immutable verified recipe when the control fixture qualifies", async () => {
    const f = adoption();
    await expect(f.save()).resolves.toEqual({ automationEligibility: "ALLOWED", verifiedAt: f.now, activeAccessRecipeId: "new-recipe" });
    expect(f.create).toHaveBeenCalledExactlyOnceWith({ data: expect.objectContaining({ targetKey: "offering:offering",
      courseId: "course", offeringId: "offering", version: 3, hash: f.reads.first.proof.source,
      payload: f.reads.recipe, sourceFingerprint: expect.stringMatching(/^[a-f0-9]{64}$/),
      verification: { kind: "SCHEDULED_PUBLIC_BAYS", runtime: f.runtime, runId: "reserved-run",
        observations: [f.reads.first, f.reads.second] } }) });
    expect(f.calendar).toHaveBeenCalledWith(expect.objectContaining({ where: { readerVersion: f.runtime, failure: null,
      observedAt: { gte: new Date(+f.now - 300000), lte: f.now } } }));
  });
  it.each(["run", "runtime", "prompt", "outcome", "stale", "unscheduled", "offering", "incident", "revision", "strategy"])
    ("does not persist a recipe against mismatched reservation %s", async scenario => {
      const f = adoption();
      if (scenario === "run") f.reservation.id = "other-run";
      if (scenario === "runtime") f.reservation.runtimeVersion = "b".repeat(40);
      if (scenario === "prompt") f.reservation.promptVersion = "another-worker";
      if (scenario === "outcome") f.reservation.outcome = "public_rental_unconfirmed";
      if (scenario === "stale") f.reservation.startedAt = new Date(+f.now - 300001);
      if (scenario === "unscheduled") f.reservation.audit.scheduled = false;
      if (scenario === "offering") f.reservation.audit.offeringId = "other-offering";
      if (scenario === "incident") f.reservation.audit.incidentId = "other-incident";
      if (scenario === "revision") f.reservation.audit.revision++;
      if (scenario === "strategy") f.reservation.audit.strategy = "public-day-v1";
      await expect(f.save()).rejects.toThrow("BAY_RESERVATION_CHANGED");
      expect(f.create).not.toHaveBeenCalled();
      expect(f.tx.courseAccessRecipe.findFirst).not.toHaveBeenCalled();
    });
  it.each(["hash", "runtime", "offering", "revision", "source-name", "source-url", "target", "replay-hash", "replay-date", "parameters", "changed-window", "changed-duration", "empty", "reader"])
    ("does not write or consult reservation authority after a changed binding: %s", async scenario => {
      const f = adoption();
      if (scenario === "hash") f.reads.first.proof.source = "f".repeat(64);
      if (scenario === "runtime") f.reads.first.proof.runtime = "f".repeat(40);
      if (scenario === "offering") f.reads.first.proof.offeringId = "other-offering";
      if (scenario === "revision") f.reads.first.proof.revision++;
      if (scenario === "source-name") f.reads.recipe.source.venueName = "Different Golf";
      if (scenario === "source-url") f.reads.recipe.source.officialUrl = "https://other.example.org/";
      if (scenario === "target") f.reads.recipe.target.offeringId = "other-offering";
      if (scenario === "replay-hash") f.reads.second.proof.source = "f".repeat(64);
      if (scenario === "replay-date") f.reads.second.proof.date = f.reads.first.proof.date;
      if (scenario === "parameters") f.reads.second.parameters.date = f.reads.first.parameters.date;
      if (scenario === "changed-window") f.reads.first.parameters.startTime = "11:00";
      if (scenario === "changed-duration") f.reads.second.parameters.durationMinutes = 30;
      if (scenario === "empty") f.reads.second.proof.starts = 0;
      if (scenario === "reader") f.calendar.mockResolvedValue(null as never);
      await expect(f.save()).rejects.toThrow("BAY_BINDING_CHANGED");
      expect(f.owner).not.toHaveBeenCalled();
      expect(f.create).not.toHaveBeenCalled();
    });
});
