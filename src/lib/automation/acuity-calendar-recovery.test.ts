// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { parseAccessRecipe, hashAccessRecipe } from "@/lib/course-discovery/recipe";
import { deriveAcuityOfficialContact } from "@/lib/course-discovery/acuity-official-contact";
import { registerFreshNativeOfficialIdentityPage } from "@/lib/course-discovery/native-official-page-attestation";
import type { OfficialIdentityPage } from "@/lib/course-discovery/teeitup-official-identity";
import type { NativeOfficialPageReader } from "@/lib/course-discovery/native-official-page-reader";
import { assertAcuityCalendarRecoverySource, assertAcuityCalendarRecoveryPair, verifyAcuityCalendarRecoveryProvider,
  acuityCalendarRecoveryObservationSchema, type AcuityRecoveryInput } from "./acuity-calendar-recovery";
import { verifyAcuityCalendarRecoveryContact } from "./acuity-calendar-recovery-local";

const source = { officialUrl: "https://example.org/cedar/", bookingUrl: "https://cedar.as.me/schedule/owner123",
  venueName: "Cedar Indoor Golf & Bar", venueAddress: "10 Cedar Street Unit 7, Example, MA 01844, USA", timeZone: "America/New_York", providerFamily: "ACUITY" };
const phone = "+14126226959", runtime = "a".repeat(40), date = "2030-10-11";
function freshPage() {
  const page: OfficialIdentityPage = { url: source.officialUrl, browserTransport: "NATIVE_CHROME",
    html: `<h1>Cedar</h1><ul><li>Market Place<br>10 Cedar Street<br>Example, Massachusetts 01844<br><a href="https://maps.example.org/">Map &amp; Directions</a></li><li>${phone}</li></ul><iframe src="https://cedar.as.me/"></iframe>`,
    visibleEvidence: { title: "Cedar", headings: ["Cedar"], linkUrls: ["https://maps.example.org/"],
      addressTexts: ["Market Place, 10 Cedar Street, Example, Massachusetts 01844, Map & Directions"], phoneTexts: [phone], phoneTextsOmitted: false,
      delegatedFrameSources: { rows: [{ src: "https://cedar.as.me/", visible: true, srcdoc: false, inForm: false }], omitted: false } } };
  return registerFreshNativeOfficialIdentityPage(page, source.officialUrl, new Date(Date.now() + 30_000));
}
function fixture() {
  const contact = deriveAcuityOfficialContact(source, freshPage(), "Cedar", phone);
  const recipe = parseAccessRecipe({ schemaVersion: 1, engine: "EXISTING_ADAPTER", source,
    target: { courseId: "course", offeringId: "offering", kind: "SIMULATOR" }, adapter: { family: "ACUITY", ownerKey: "owner123", businessId: "345",
      rentalProductIds: ["101", "102"], rentalScope: "PUBLIC_ONE_HOUR_POOLED_VARIANTS_V1", publicCatalogSha256: "c".repeat(64), officialContactProof: contact } });
  const input: AcuityRecoveryInput = { offering: { id: "offering", courseId: "course", active: true, kind: "SIMULATOR", publicAccessStatus: "PUBLIC",
    automationEligibility: "UNKNOWN", monitoringState: "DEGRADED_RETRYING", monitoringMode: "AUTOMATIC", observationToken: null,
    activeAccessRecipeId: "old-method", monitoringRevision: 3, bookingUrl: source.bookingUrl, evidenceUrl: source.bookingUrl,
    verifiedAt: new Date("2020-01-01"), providerFamilyKey: "ACUITY", providerMetadata: { rentalProductIds: ["101", "102"], ownerKey: "owner123" },
    maxPartySize: null, supportedDurationsMinutes: [60], bookingWindowDaysAhead: null, bookingReleaseTimeLocal: null,
    course: { name: source.venueName, address: source.venueAddress, website: source.officialUrl, phone, timeZone: source.timeZone } },
    storedRecipe: { id: "old-method", courseId: "course", offeringId: "offering", hash: hashAccessRecipe(recipe), sourceFingerprint: "d".repeat(64), payload: recipe } };
  let clock = new Date("2030-10-08T14:00:00Z");
  const now = () => new Date(clock);
  const configuration = { family: "ACUITY" as const, ownerKey: "owner123", businessId: "345", timeZone: source.timeZone, maxPartySize: null,
    rentals: [{ id: "101", durationMinutes: 60, calendarIds: ["501", "502", "503", "504", "505", "506"] }],
    resources: ["501", "502", "503", "504", "505", "506"].map(id => ({ id, timeZone: source.timeZone })) };
  const readConfiguration = vi.fn(async () => ({ venueName: "Cedar", configuration }));
  const readAvailability = vi.fn(async () => {
    clock = new Date(+clock + 10);
    return { complete: true as const, observedAt: now(), evidenceUrl: "https://app.acuityscheduling.com/api/scheduling/v1/availability/times",
      slots: [{ sourceId: "slot", offeringId: "offering", resourceId: "501", productId: "101", bookingUrl: source.bookingUrl,
        startsAt: new Date("2030-10-11T15:00:00Z"), endsAt: new Date("2030-10-11T16:00:00Z"), maxPartySize: null }] };
  });
  return { input, now, configuration, readConfiguration, readAvailability, deps: { readConfiguration, readAvailability, now } };
}

describe("independent Acuity calendar recovery library", () => {
  it("binds a fresh official native contact to the immutable current active method", async () => {
    const f = fixture(), reader = vi.fn<NativeOfficialPageReader>(async () => freshPage());
    const contact = await verifyAcuityCalendarRecoveryContact({ ...f.input, deadlineAt: new Date(+f.now() + 30_000) }, { readNativeOfficialPage: reader, now: f.now });
    expect(reader).toHaveBeenCalledOnce(); expect(reader.mock.calls[0][1]).toBe(source.officialUrl);
    expect(contact).toMatchObject({ oldMethodId: "old-method", recipeHash: f.input.storedRecipe.hash, oldSourceFingerprint: "d".repeat(64) });
  });
  it("rejects copied or changed official proof instead of trusting saved contact metadata", async () => {
    const f = fixture();
    await expect(verifyAcuityCalendarRecoveryContact({ ...f.input, deadlineAt: new Date(+f.now() + 30_000) },
      { readNativeOfficialPage: async () => structuredClone(freshPage()), now: f.now })).rejects.toThrow();
  });
  it.each(["hash", "pointer", "phone", "source", "blocked", "metadata", "eligibility", "owner", "lease"])("rejects changed %s before any provider reads", async kind => {
    const f = fixture(), o = f.input.offering;
    if (kind === "hash") f.input.storedRecipe.hash = "b".repeat(64);
    if (kind === "pointer") o.activeAccessRecipeId = "other";
    if (kind === "phone") o.course.phone = "+14126226950";
    if (kind === "source") o.evidenceUrl = source.officialUrl;
    if (kind === "blocked") o.monitoringState = "FINAL_TECHNICAL";
    if (kind === "metadata") o.providerMetadata = { ownerKey: "owner123", rentalProductIds: ["101"] };
    if (kind === "eligibility") o.automationEligibility = "ALLOWED";
    if (kind === "owner") o.providerFamilyKey = "USCHEDULE";
    if (kind === "lease") o.observationToken = "owned";
    await expect(verifyAcuityCalendarRecoveryProvider({ ...f.input, date, runtime }, f.deps)).rejects.toThrow();
    expect(f.readConfiguration).not.toHaveBeenCalled(); expect(f.readAvailability).not.toHaveBeenCalled();
  });
  it("returns no source URLs or personal identity and requires fresh contact plus two distinct production observations", async () => {
    const f = fixture(), contact = await verifyAcuityCalendarRecoveryContact({ ...f.input, deadlineAt: new Date(+f.now() + 30_000) },
      { readNativeOfficialPage: async () => freshPage(), now: f.now });
    const first = await verifyAcuityCalendarRecoveryProvider({ ...f.input, date, runtime }, f.deps);
    const second = await verifyAcuityCalendarRecoveryProvider({ ...f.input, date, runtime }, f.deps);
    expect(acuityCalendarRecoveryObservationSchema.parse(second)).toEqual(second);
    expect(JSON.stringify(second)).not.toMatch(/https:|Cedar|01844|14126226959/u);
    const plan = assertAcuityCalendarRecoveryPair({ ...f.input, contact, first, second, runtime, now: f.now() });
    expect(plan.metadata).toEqual({ ownerKey: "owner123", rentalProductIds: ["101"] });
    expect(plan.audit.oldMethodId).toBe("old-method"); expect(plan.audit.oldSourceFingerprint).toBe("d".repeat(64));
    expect(f.input.offering.activeAccessRecipeId).toBe("old-method");
    expect(f.readConfiguration).toHaveBeenCalledTimes(2); expect(f.readAvailability).toHaveBeenCalledTimes(2);
    expect(() => assertAcuityCalendarRecoveryPair({ ...f.input, contact, first, second: first, runtime, now: f.now() })).toThrow();
    expect(() => assertAcuityCalendarRecoveryPair({ ...f.input, contact, first, second, runtime, now: new Date(+f.now() + 300_001) })).toThrow();
  });
  it.each(["foreign runtime", "changed source", "future contact", "altered method", "foreign metadata"])("refuses a pair with %s", async kind => {
    const f = fixture(), contact = await verifyAcuityCalendarRecoveryContact({ ...f.input, deadlineAt: new Date(+f.now() + 30_000) },
      { readNativeOfficialPage: async () => freshPage(), now: f.now });
    const first = await verifyAcuityCalendarRecoveryProvider({ ...f.input, date, runtime }, f.deps);
    const second = await verifyAcuityCalendarRecoveryProvider({ ...f.input, date, runtime }, f.deps);
    if (kind === "foreign runtime") second.proof.runtime = "b".repeat(40);
    if (kind === "changed source") second.proof.sourceFingerprint = "e".repeat(64);
    if (kind === "future contact") contact.observedAt = new Date(+f.now() + 1).toISOString();
    if (kind === "altered method") second.proof.oldMethodId = "other-method";
    if (kind === "foreign metadata") { first.metadata.ownerKey = "foreign"; second.metadata.ownerKey = "foreign"; }
    expect(() => assertAcuityCalendarRecoveryPair({ ...f.input, contact, first, second, runtime, now: f.now() })).toThrow();
  });
  it.each(["wrong calendar", "duplicate catalog", "wrong provider", "empty", "partial interval", "source changed"])("retains %s as unverified", async kind => {
    const f = fixture();
    if (kind === "duplicate catalog") f.configuration.resources[1].id = "501";
    if (kind === "wrong provider") f.configuration.businessId = "999";
    const read = f.readAvailability;
    f.deps.readAvailability = vi.fn(async () => {
      const result = await read();
      if (kind === "wrong calendar") result.slots[0].resourceId = "restricted";
      if (kind === "empty") result.slots = [];
      if (kind === "partial interval") result.slots[0].endsAt = new Date(+result.slots[0].startsAt + 1_800_000);
      if (kind === "source changed") f.input.offering.monitoringRevision++;
      return result;
    });
    await expect(verifyAcuityCalendarRecoveryProvider({ ...f.input, date, runtime }, f.deps)).rejects.toThrow();
  });
  it("checks the old recipe hash and current source independently rather than equating fingerprint kinds", () => {
    const f = fixture(), binding = assertAcuityCalendarRecoverySource(f.input).binding;
    expect(binding.oldSourceFingerprint).not.toBe(binding.sourceFingerprint);
    expect(binding.oldSourceFingerprint).toBe(f.input.storedRecipe.sourceFingerprint);
  });
});
