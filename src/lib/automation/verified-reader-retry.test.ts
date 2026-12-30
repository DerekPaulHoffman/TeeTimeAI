import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ActiveAutomationSearch } from "./db-service";
import { verifiedReaderRetry } from "./verified-reader-retry";
import { CHRONOGOLF_READ_CLIENTS } from "@/lib/course-discovery/chronogolf-source";

const mock = vi.hoisted(() => ({
  recipe: vi.fn(), verification: vi.fn(), prior: vi.fn(), family: vi.fn(), alias: vi.fn(),
}));
vi.mock("@/lib/course-discovery/service", () => ({ getActiveAccessRecipe: mock.recipe, matchesSavedCpsCalendar: mock.alias }));
vi.mock("@/lib/local-reader/service", async () => ({
  getLocalReaderCourseKey: (await import("@/lib/local-reader/course-key")).getLocalReaderCourseKey,
  getLocalReaderCourseVerification: mock.verification,
}));
vi.mock("./db-service", () => ({ lastSuccessUsedReader: mock.prior }));
vi.mock("./course-monitoring-playbook", () => ({ assessAutomationPlaybook: mock.family }));

const search = { mode: "OUTDOOR", date: new Date("2026-12-17T00:00:00Z"), players: 2 } as ActiveAutomationSearch;
const now = new Date("2026-12-15T19:50:00Z");
const due = new Date("2026-12-15T19:05:00Z");
const failure = new Date("2026-12-15T18:30:00Z");
const observedAt = new Date("2026-12-15T19:46:37Z");
const profileUrl = "https://www.chronogolf.com/club/blackstone-national-golf-club-massachusetts-sutton";
const incident = { status: "AUTO_INVESTIGATING", engineeringOnly: true, cycle: 1, lastSeenAt: failure };
const status = { state: "AUTO_INVESTIGATING", lastFailureAt: failure,
  revalidationRequestedAt: due, nextAutomaticAttemptAt: due };
const course = { id: "course", isPublic: true, monitoringMode: "AUTOMATIC", bookingMethod: "PUBLIC_ONLINE",
  bookingAccessMode: "PUBLIC_SIGNED_OUT", automationReason: "NONE", automationEligibility: "ALLOWED",
  timeZone: "America/New_York", supportIncident: incident, monitoringStatus: status,
  activeAccessRecipeId: "active", detectedBookingUrl: "https://chronogolf.com/club/19793" };
const plain = { activeAccessRecipeId: null, detectedBookingUrl: "https://www.chronogolf.com/club/highfields-golf-country-club" };
const cps = { activeAccessRecipeId: null, detectedBookingUrl: "https://swansea.cps.golf/",
  bookingAccessMode: "CAPTCHA_OR_QUEUE", automationReason: "CAPTCHA_OR_QUEUE", automationEligibility: "NEEDS_REVIEW" };

function run(fields: Record<string, unknown> = {}) {
  return verifiedReaderRetry(search, { courseId: course.id, course: { ...course, ...fields } } as unknown as
    ActiveAutomationSearch["preferences"][number], now);
}

describe("signed calendar verification for a new alert check", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mock.family.mockReturnValue({ conclusion: "INCOMPLETE" });
    mock.recipe.mockResolvedValue({ record: { id: "active" }, recipe: { engine: "EXISTING_ADAPTER",
      adapter: { family: "CHRONOGOLF", clubId: 19793, profileUrl, timeZone: course.timeZone,
        publicPlayerTypeId: 56, catalogHash: "a".repeat(64), clients: CHRONOGOLF_READ_CLIENTS,
        courses: [{ id: 7, uuid: "0bae7da1-b55e-4203-ac78-92b750f9c2d0", name: "Blackstone National",
          layoutHoles: 18, bookableHoles: [9, 18] }] } } });
    mock.verification.mockResolvedValue({ status: "COMPLETED", observedAt, slots: [] });
    mock.prior.mockResolvedValue(false);
  });
  it("rechecks only a verified single-course local Chronogolf profile at independent confirmation", async () => {
    const metadata = { clubId: 18153, courseIds: ["bdca0078-280d-47d3-92c0-e10b76d72ba6"],
      bookingBaseUrl: "https://www.chronogolf.com/club/canaan-country-club" };
    const local = { activeAccessRecipeId: null, detectedBookingUrl: metadata.bookingBaseUrl,
      monitoringMode: "LOCAL_READER_ONLY", providerFamilyKey: "CHRONOGOLF", bookingMetadata: metadata,
      automationReason: "OTHER", automationEligibility: "NEEDS_REVIEW" };
    expect(await run(local)).toBeNull();
    mock.family.mockReturnValue({ conclusion: "INCOMPLETE", nextStage: "INDEPENDENT_CONFIRMATION" });
    for (const change of [
      { bookingMetadata: { ...metadata, courseIds: ["one", "two"] } },
      { detectedBookingUrl: profileUrl }, { activeAccessRecipeId: "another" },
      { bookingAccessMode: "CAPTCHA_OR_QUEUE" }, { providerFamilyKey: "CPS" },
      { supportIncident: { ...incident, activeBatchId: "owned" } },
      { supportIncident: { ...incident, engineeringOnly: false } },
    ]) expect(await run({ ...local, ...change })).toBeNull();
    expect(mock.verification).not.toHaveBeenCalled();
    mock.verification.mockResolvedValueOnce({ status: "COMPLETED", observedAt: due });
    expect(await run(local)).toBeNull();
    expect(await run(local)).toBe(metadata.bookingBaseUrl);
  });
  it("requires a fresh verification for this public profile, date and party", async () => {
    expect(await run()).toBe(profileUrl);
    expect(mock.verification).toHaveBeenCalledWith({ bookingUrl: profileUrl, targetDate: "2026-12-17",
      courseId: "course", players: 2, notBefore: new Date(due.getTime() + 1) });
  });
  it.each([plain, cps])("accepts exact public calendars with a signed result %#", async fields => {
    expect(await run(fields)).toBe(fields.detectedBookingUrl);
  });
  it("requires an exact WebTrac golf tenant and fresh signed evidence from the updated reader", async () => {
    const detectedBookingUrl = "https://ctguilfordweb.myvscloud.com/webtrac/web/search.html";
    const bookingMetadata = { provider: "WEBTRAC", bookingBaseUrl: detectedBookingUrl + "?module=GR" };
    const tenant = { ...cps, detectedBookingUrl, bookingMetadata, monitoringMode: "LOCAL_READER_ONLY",
      providerFamilyKey: "WEBTRAC", automationReason: "OTHER" };
    expect(await run(tenant)).toBeNull();
    mock.family.mockReturnValue({ conclusion: "INCOMPLETE", nextStage: "INDEPENDENT_CONFIRMATION" });
    for (const change of [
      { bookingMetadata: { ...bookingMetadata, courseCode: "other" } },
      { bookingMetadata: { ...bookingMetadata, bookingBaseUrl: bookingMetadata.bookingBaseUrl.replace("ctguilfordweb", "other") } },
      { detectedBookingUrl: detectedBookingUrl + "?module=GR" }, { providerFamilyKey: "TENFORE" },
      { activeAccessRecipeId: "other" }, { monitoringMode: "AUTOMATIC" }, { isPublic: false },
      { supportIncident: { ...incident, activeBatchId: "owned" } },
      { supportIncident: { ...incident, engineeringOnly: false } },
    ]) expect(await run({ ...tenant, ...change })).toBeNull();
    expect(mock.verification).not.toHaveBeenCalled();
    const current = { status: "COMPLETED", readerVersion: "webtrac-rendered-v2", observedAt, slots: [] };
    for (const proof of [null, { ...current, observedAt: due }, { ...current, status: "TERMINAL" },
      { ...current, readerVersion: "webtrac-rendered-v1" }]) {
      mock.verification.mockResolvedValueOnce(proof);
      expect(await run(tenant)).toBeNull();
    }
    mock.verification.mockResolvedValue(current);
    expect(await run(tenant)).toBe(detectedBookingUrl);
    expect(mock.verification).toHaveBeenLastCalledWith({ courseId: "course", bookingUrl: detectedBookingUrl,
      targetDate: "2026-12-17", players: 2, notBefore: new Date(due.getTime() + 1) });
  });
  it("requires exact municipal course, round and current signed verification on a reopened outdoor test", async () => {
    const source = "https://wimilwaukeectyweb.myvscloud.com/webtrac/web/search.html?module=GR&secondarycode=10&numberofholes=9";
    const metadata = { provider: "WEBTRAC", bookingBaseUrl: source, courseCode: "10", roundHoles: 9 };
    const selected = { ...course, monitoringMode: "LOCAL_READER_ONLY", automationEligibility: "NEEDS_REVIEW",
      automationReason: "OTHER", providerFamilyKey: "WEBTRAC", detectedBookingUrl: source,
      activeAccessRecipeId: null, supportIncident: { ...incident, engineeringOnly: false, activeRealSearchCount: 0 } };
    const check = (bookingMetadata = metadata) => verifiedReaderRetry(
      { ...search, trafficClass: "TEST", syntheticMultiCycle: true },
      { courseId: course.id, course: { ...selected, bookingMetadata } } as unknown as ActiveAutomationSearch["preferences"][number], now);
    mock.family.mockReturnValue({ conclusion: "INCOMPLETE", nextStage: "OFFICIAL_IDENTITY" });
    mock.verification.mockResolvedValue({ status: "COMPLETED", readerVersion: "webtrac-rendered-v2", observedAt, slots: [] });
    expect(await check({ ...metadata, courseCode: "9" })).toBeNull();
    expect(await check({ ...metadata, roundHoles: 18 })).toBeNull();
    expect(await run({ ...selected, bookingMetadata: metadata })).toBeNull();
    expect(await check()).toBe(source);
    mock.verification.mockResolvedValue(null);
    expect(await check()).toBeNull();
  });

  it("uses an exact signed town search only to start an independent read for that day and party", async () => {
    const source = "https://ctgreenwichweb.myvscloud.com/webtrac/web/search.html?module=GR&interfaceparameter=WebTrac_2&webscreendesign=webtrac%20golf%20design%202&";
    const metadata = { provider:"WEBTRAC", bookingBaseUrl:source };
    const current = { monitoringMode:"LOCAL_READER_ONLY", providerFamilyKey:"WEBTRAC", automationReason:"OTHER",
      automationEligibility:"NEEDS_REVIEW", activeAccessRecipeId:null, detectedBookingUrl:source, bookingMetadata:metadata };
    mock.family.mockReturnValue({ conclusion:"INCOMPLETE", nextStage:"OFFICIAL_IDENTITY" });
    const proof = { status:"COMPLETED", readerVersion:"webtrac-rendered-v2", observedAt, slots:[] };
    mock.verification.mockResolvedValue(proof);
    for (const change of [
      { supportIncident:{...incident, engineeringOnly:false} }, { supportIncident:{...incident, activeBatchId:"owned"} },
      { bookingMetadata:{...metadata, courseCode:"3"} }, { bookingMetadata:{...metadata, roundHoles:9} },
      { bookingMetadata:{...metadata, bookingBaseUrl:source.slice(0,-1)} }, { bookingAccessMode:"CAPTCHA_OR_QUEUE" },
      ...[source+"date=12/16/2026",source.replace("WebTrac_2","WebTrac_1"),source.replace("design%202","design")].map(
        url=>({detectedBookingUrl:url,bookingMetadata:{...metadata, bookingBaseUrl:url}})),
    ]) expect(await run({...current,...change})).toBeNull();
    expect(mock.verification).not.toHaveBeenCalled();
    expect(await run(current)).toBe(source);
    expect(mock.verification).toHaveBeenCalledWith({courseId:course.id,bookingUrl:source,
      players:2,targetDate:"2026-12-17",notBefore:new Date(+due+1)});
    for(const invalid of [null,{...proof,readerVersion:"webtrac-rendered-v1"},{...proof,observedAt:due}]) {
      mock.verification.mockResolvedValueOnce(invalid);
      expect(await run(current)).toBeNull();
    }
    mock.family.mockReturnValue({conclusion:"INCOMPLETE",nextStage:"INDEPENDENT_CONFIRMATION"});
    expect(await run(current)).toBeNull();
  });

  it("only retries an outdoor TenFore tenant with newer independent proof for the requested day and party", async () => {
    const detectedBookingUrl = "https://fox.tenfore.golf/raceway";
    const tenant = { ...cps, detectedBookingUrl, monitoringMode: "LOCAL_READER_ONLY",
      providerFamilyKey: "TENFORE", automationReason: "OTHER" };
    expect(await run(tenant)).toBeNull();
    mock.family.mockReturnValue({ conclusion: "INCOMPLETE", nextStage: "INDEPENDENT_CONFIRMATION" });
    for (const change of [
      { providerFamilyKey: "OTHER" }, { monitoringMode: "AUTOMATIC" }, { activeAccessRecipeId: "changed" },
      { automationEligibility: "BLOCKED" }, { automationReason: "ACCOUNT_REQUIRED" }, { isPublic: false },
      { detectedBookingUrl: detectedBookingUrl + "?date=2026-12-19" },
      { detectedBookingUrl: detectedBookingUrl + "/activities" },
      { supportIncident: { ...incident, activeBatchId: "owned" } },
      { supportIncident: { ...incident, engineeringOnly: false } },
    ]) expect(await run({ ...tenant, ...change })).toBeNull();
    expect(mock.verification).not.toHaveBeenCalled();
    mock.verification.mockResolvedValueOnce(null).mockResolvedValueOnce({ status: "TERMINAL" })
      .mockResolvedValueOnce({ status: "COMPLETED", observedAt: due });
    for (let i = 0; i < 3; i++) expect(await run(tenant)).toBeNull();
    expect(await run(tenant)).toBe(detectedBookingUrl);
    expect(mock.verification).toHaveBeenLastCalledWith({ courseId: "course", bookingUrl: detectedBookingUrl,
      targetDate: "2026-12-17", players: 2, notBefore: new Date(due.getTime() + 1) });
  });
  it("confirms a single public browser facility only at the independent check and only with new evidence", async () => {
    const url = "https://coldwater-golf-park.book.teeitup.com/?course=26";
    const bookingMetadata = { bookingBaseUrl: url, facilityIds: [26] };
    const facility = { detectedBookingUrl: url, monitoringMode: "LOCAL_READER_ONLY", providerFamilyKey: "TEEITUP",
      activeAccessRecipeId: null, bookingMetadata };
    expect(await run(facility)).toBeNull();
    mock.family.mockReturnValue({ conclusion: "INCOMPLETE", nextStage: "INDEPENDENT_CONFIRMATION" });
    for (const overrides of [
      { monitoringMode: "AUTOMATIC" }, { providerFamilyKey: "UNKNOWN" }, { activeAccessRecipeId: "changed" },
      { bookingAccessMode: "UNKNOWN" }, { supportIncident: { ...incident, activeBatchId: "worker" } },
      { bookingMetadata: null }, { bookingMetadata: { ...bookingMetadata, facilityIds: [27] } },
      { bookingMetadata: { ...bookingMetadata, facilityIds: [26, 27] } },
      { bookingMetadata: { ...bookingMetadata, bookingBaseUrl: url.replace("coldwater", "other") } },
      ...[url.split("?")[0], url + "&course=27", url.replace("26", "026"), url.replace("https:", "http:")]
        .map(link => ({ detectedBookingUrl: link, bookingMetadata: { ...bookingMetadata, bookingBaseUrl: link } })),
    ]) expect(await run({ ...facility, ...overrides })).toBeNull();
    expect(mock.verification).not.toHaveBeenCalled();
    expect(await run(facility)).toBe(url);
    expect(mock.verification).toHaveBeenCalledWith({ bookingUrl: url, targetDate: "2026-12-17",
      courseId: "course", players: 2, notBefore: new Date(due.getTime() + 1) });
    mock.verification.mockResolvedValue({ status: "COMPLETED", observedAt: due });
    expect(await run(facility)).toBeNull();
  });
  it.each([
    { isPublic: false }, { isPublic: null }, { monitoringMode: "SERVER_ONLY" },
    { bookingAccessMode: "ACCOUNT_REQUIRED" }, { automationEligibility: "BLOCKED" },
    { activeAccessRecipeId: "changed" }, { detectedBookingUrl: "https://chronogolf.com/club/19794" },
    { detectedBookingUrl: "https://www.chronogolf.com/club/unknown?code=X" },
    { ...cps, detectedBookingUrl: "https://swansea.cps.golf.invalid/" },
    { ...cps, automationReason: "ACCOUNT_REQUIRED" }, { ...plain, ...cps, detectedBookingUrl: plain.detectedBookingUrl },
    { supportIncident: { ...incident, engineeringOnly: false } }, { supportIncident: { ...incident, activeBatchId: "held" } },
    { supportIncident: { ...incident, humanReviewReason: "REVIEW" } }, { supportIncident: { ...incident, escalatedAt: due } },
    { monitoringStatus: { ...status, state: "FINAL_TECHNICAL" } },
    { monitoringStatus: { ...status, nextAutomaticAttemptAt: new Date(now.getTime() + 1) } },
    { monitoringStatus: { ...status, lastFailureAt: observedAt } },
  ])("preserves access, identity and investigation boundaries %#", async fields => {
    expect(await run(fields)).toBeNull();
  });
  it.each([null, { status: "PENDING" }, { status: "TERMINAL" }, { status: "COMPLETED", observedAt: due },
    { status: "COMPLETED", observedAt: new Date(now.getTime() + 1) }])("rejects stale or missing results %#", async result => {
    mock.verification.mockResolvedValue(result);
    expect(await run()).toBeNull();
  });
  it("does not reopen exhausted work", async () => {
    mock.family.mockReturnValue({ conclusion: "UNRESOLVED_EXHAUSTED" });
    expect(await run()).toBeNull();
  });
  it("requires a bound public calendar and fresh signed proof before switching a restored CPS course", async () => {
    const detectedBookingUrl = "https://juniperhill.cps.golf/";
    const restored = { detectedBookingUrl, supportIncident: { ...incident, status: "RESOLVED", resolution: "MONITORING_RESTORED" },
      monitoringStatus: { ...status, state: "HEALTHY", lastSuccessfulAt: due, revalidationRequestedAt: null } };
    mock.alias.mockResolvedValue(false);
    expect(await run(restored)).toBeNull();
    expect(mock.verification).not.toHaveBeenCalled();
    mock.alias.mockResolvedValue(true);
    expect(await run(restored)).toBe(detectedBookingUrl);
    expect(mock.alias).toHaveBeenCalledWith("course", "active", detectedBookingUrl);
    expect(mock.verification).toHaveBeenCalledWith({ bookingUrl: detectedBookingUrl, targetDate: "2026-12-17",
      courseId: "course", players: 2, notBefore: new Date(due.getTime() + 1) });
    mock.verification.mockResolvedValue({ status: "COMPLETED", observedAt: due });
    expect(await run(restored)).toBeNull();
    mock.verification.mockResolvedValue(null);
    expect(await run(restored)).toBeNull();
    mock.prior.mockResolvedValue(true);
    expect(await run(restored)).toBe(detectedBookingUrl);
    expect(await run({ ...restored, ...cps, activeAccessRecipeId: "active" })).toBeNull();
    expect(await run({ detectedBookingUrl })).toBeNull();
    expect(await run({ ...restored, supportIncident: { ...restored.supportIncident, activeBatchId: "held" } })).toBeNull();
  });
  it("keeps a restored browser route only if the latest success belongs to this exact source", async () => {
    const restored = { ...cps, supportIncident: { ...incident, status: "RESOLVED", resolution: "MONITORING_RESTORED" },
      monitoringStatus: { ...status, state: "HEALTHY", lastSuccessfulAt: observedAt, revalidationRequestedAt: null } };
    expect(await run(restored)).toBeNull();
    mock.prior.mockResolvedValue(true);
    expect(await run(restored)).toBe(cps.detectedBookingUrl);
    expect(mock.prior).toHaveBeenCalledWith(course.id, cps.detectedBookingUrl, observedAt);
    expect(mock.verification).not.toHaveBeenCalled();
  });
  it("keeps a healthy sibling running when another course wakes the alert for deadline recovery", async () => {
    const target = { courseId: course.id, course: { ...course, ...cps,
      supportIncident: { ...incident, id: "resolved", status: "RESOLVED", resolution: "MONITORING_RESTORED" },
      monitoringStatus: { ...status, state: "HEALTHY", lastSuccessfulAt: observedAt, revalidationRequestedAt: null } } };
    const peer = { courseId: "other", course: { ...course, id: "other", supportIncident: { ...incident, id: "open" } } };
    const check = (remediationDispatchKey: string, preference: unknown = target) => verifiedReaderRetry(
      { ...search, preferences: [target, peer], remediationDispatchKey } as unknown as ActiveAutomationSearch,
      preference as ActiveAutomationSearch["preferences"][number], now);
    mock.prior.mockResolvedValue(true);
    expect(await check("endpoint-deadline:open:1")).toBe(cps.detectedBookingUrl);
    for (const key of ["endpoint-deadline:open:2", "endpoint-deadline:resolved:1", "worker-dispatch"]) {
      expect(await check(key)).toBeNull();
    }
    expect(await check("endpoint-deadline:open:1", peer)).toBeNull();
    expect(mock.verification).not.toHaveBeenCalled();
  });
});
