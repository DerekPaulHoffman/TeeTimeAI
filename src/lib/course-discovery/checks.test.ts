import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ActiveAutomationSearch } from "@/lib/automation/db-service";
import { checkLearnedOutdoor, getLearnedAvailability, queueFailedOutdoorDiscovery, queueFailedSimulatorDiscovery, verifiedCalendarProfile } from "./checks";
import { CHRONOGOLF_READ_CLIENTS } from "./chronogolf-source";
import { SimulatorAvailabilityError } from "@/lib/simulators/providers/types";
import { getProviderExecutionEvidenceObservedAt } from "@/lib/automation/provider-execution-evidence";

const mocked = vi.hoisted(() => ({ review: vi.fn(), pilot: vi.fn(), activeRecipe: vi.fn(), activeJob: vi.fn(), ensure: vi.fn(), refresh: vi.fn(),
  runnable: vi.fn(), readerKey: vi.fn(), execution: vi.fn(), success: vi.fn(), needsRepair: vi.fn(), degrade: vi.fn(),
  commitMatches: vi.fn(), recordProbe: vi.fn(), recordMonitoringSuccess: vi.fn() }));
vi.mock("./config", () => ({ isDiscoveryPilotSearch: mocked.pilot, isExistingOutdoorTest: vi.fn(async () => true) }));
vi.mock("./service", () => ({ getActiveAccessRecipe: mocked.activeRecipe, ensureDiscoveryJob: mocked.ensure, degradeRecipe: mocked.degrade }));
vi.mock("./sources", () => ({ refreshMissingDiscoverySource: mocked.refresh }));
vi.mock("@/lib/prisma", () => ({ prisma: { courseDiscoveryJob: { findUnique: mocked.activeJob },
  googlePlaceReview: { findUnique: mocked.review } } }));
vi.mock("@/lib/automation/provider-capabilities", () => ({ resolveProviderCapability: mocked.runnable }));
vi.mock("@/lib/local-reader/service", () => ({ getLocalReaderCourseKey: mocked.readerKey }));
vi.mock("./runtime", () => ({ getOrQueueRecipeExecution: mocked.execution, recipeResultIsSuccessful: mocked.success,
  recipeExecutionNeedsRepair: mocked.needsRepair, recipeFailureIsRetryable: () => false, assertRecipeObservationCurrent: vi.fn() }));
vi.mock("@/lib/automation/db-service", () => ({ commitCurrentCourseTeeTimeMatches: mocked.commitMatches, recordCourseProbe: mocked.recordProbe }));
vi.mock("@/lib/automation/course-monitoring", () => ({ recordCourseMonitoringSuccess: mocked.recordMonitoringSuccess }));
vi.mock("@/lib/automation/runtime-version", () => ({ getAutomationRuntimeVersion: () => "test" }));

const search = { id: "search-1", mode: "OUTDOOR", createdAt: new Date(), date: new Date(Date.now() + 86_400_000), endTime: "18:00",
  preferences: [{ courseId: "course-1", offeringId: null, course: { id: "course-1", isPublic: true,
    detectedBookingUrl: "https://example.org/times", website: "https://example.org", timeZone: "UTC" } }] } as unknown as ActiveAutomationSearch;
const simulator = { ...search, mode: "SIMULATOR", durationMinutes: 60, preferences: [{ ...search.preferences[0], offeringId: "offering-1",
  offering: { id: "offering-1", kind: "SIMULATOR", active: true, publicAccessStatus: "PUBLIC", bookingUrl: "https://example.as.me/schedule/owner123",
    verifiedAt: new Date(), evidenceUrl: "https://example.org/", supportedDurationsMinutes: [60], providerFamilyKey: "ACUITY" } }] } as unknown as ActiveAutomationSearch;

beforeEach(() => {
  vi.clearAllMocks(); mocked.pilot.mockResolvedValue(true); mocked.activeRecipe.mockResolvedValue(null);
  mocked.activeJob.mockResolvedValue(null); mocked.ensure.mockResolvedValue({ id: "job-1", status: "QUEUED" });
  mocked.refresh.mockResolvedValue(undefined); mocked.runnable.mockReturnValue({ isRunnable: true }); mocked.readerKey.mockReturnValue(null);
});
describe("rendered public calendars", () => {
  const profileUrl = "https://www.chronogolf.com/club/example-golf-club";
  const numericUrl = "https://chronogolf.com/club/1234";
  const sheet = { id: 5678, uuid: "0bae7da1-b55e-4203-ac78-92b750f9c2d0",
    name: "Example North", layoutHoles: 18, bookableHoles: [9, 18] };
  const adapter = { family: "CHRONOGOLF", clubId: 1234, profileUrl, timeZone: "UTC", publicPlayerTypeId: 56,
    courses: [sheet], clients: CHRONOGOLF_READ_CLIENTS, catalogHash: "a".repeat(64) };
  const status = { state: "HEALTHY", lastSuccessfulAt: new Date("2026-10-01"), revalidationRequestedAt: null };
  const preference = (extras: Record<string, unknown> = {}) => ({ ...search.preferences[0], course: {
    ...search.preferences[0].course, activeAccessRecipeId: "saved", detectedBookingUrl: numericUrl,
    monitoringMode: "AUTOMATIC", automationEligibility: "ALLOWED", bookingMethod: "PUBLIC_ONLINE",
    bookingAccessMode: "PUBLIC_SIGNED_OUT", monitoringStatus: status, ...extras,
  } }) as unknown as ActiveAutomationSearch["preferences"][number];
  const now = new Date("2026-12-15");
  beforeEach(() => {
    mocked.activeRecipe.mockResolvedValue({ record: { id: "saved" }, recipe: { engine: "EXISTING_ADAPTER", adapter } });
    mocked.readerKey.mockReturnValue("chronogolf:example-golf-club");
  });
  it.each([numericUrl, profileUrl])("resolves an exact saved source %s without starting discovery", async detectedBookingUrl => {
    expect(await verifiedCalendarProfile(search, preference({ detectedBookingUrl }), now)).toBe(profileUrl);
    expect(mocked.activeRecipe).toHaveBeenCalledWith({ courseId: "course-1" });
    expect(mocked.ensure).not.toHaveBeenCalled();
  });
  it("accepts an unknown public flag only with an exact reviewed calendar venue", async () => {
    const venue = { name: "Example", latitude: 41, longitude: -71 };
    const candidate = preference({ ...venue, isPublic: null, googlePlaceId: "known" });
    const proof = { ...venue, active: true, accessOverride: "VERIFIED_PUBLIC", canonicalPlaceId: null };
    mocked.review.mockResolvedValueOnce(proof).mockResolvedValueOnce({ ...proof, longitude: -73 });
    expect(await verifiedCalendarProfile(search, candidate, now)).toBe(profileUrl);
    expect(await verifiedCalendarProfile(search, candidate, now)).toBeNull();
  });
  it("never starts discovery or repair for a synthetic outdoor replay", async () => {
    const dry = { ...search, trafficClass: "TEST" as const, syntheticMultiCycle: true };
    mocked.pilot.mockResolvedValue(false);
    mocked.execution.mockResolvedValueOnce({ state: "ready", result: { complete: false, evidence: { reason: "ADAPTER_READ_FAILED" } } });
    mocked.success.mockReturnValueOnce(false);
    expect(await getLearnedAvailability(dry, preference())).toMatchObject({ state: "failed", outcome: "ADAPTER_READ_FAILED" });
    mocked.activeRecipe.mockResolvedValueOnce(null);
    expect(await getLearnedAvailability(dry, preference())).toMatchObject({ state: "failed", outcome: "LOCAL_CAPABILITY_UNAVAILABLE" });
    expect(mocked.ensure).not.toHaveBeenCalled();
    expect(mocked.refresh).not.toHaveBeenCalled();
  });
  it.each([
    { detectedBookingUrl: numericUrl + "5" }, { detectedBookingUrl: profileUrl + "-other" },
    { detectedBookingUrl: numericUrl + "?token=unknown" }, { activeAccessRecipeId: "changed" },
    { isPublic: false }, { monitoringMode: "SERVER_ONLY" }, { bookingAccessMode: "ACCOUNT_REQUIRED" },
    { monitoringStatus: { ...status, lastFailureAt: now } }, { monitoringStatus: { ...status, revalidationRequestedAt: now } },
    { supportIncident: { status: "OPEN" } }, { timeZone: "America/Phoenix" },
  ])("rejects changed or unapproved bindings %#", async fields => {
    expect(await verifiedCalendarProfile(search, preference(fields), now)).toBeNull();
  });
  it("does not mix sheets or trust a missing recipe", async () => {
    mocked.activeRecipe.mockResolvedValueOnce(null).mockResolvedValueOnce({ record: { id: "saved" },
      recipe: { engine: "EXISTING_ADAPTER", adapter: { ...adapter, courses: [sheet, { ...sheet, id: 4567 }] } } });
    expect(await verifiedCalendarProfile(search, preference(), now)).toBeNull();
    expect(await verifiedCalendarProfile(search, preference(), now)).toBeNull();
  });
  describe("standard public ForeUP feeds", () => {
    const source = "https://foreupsoftware.com/index.php/booking/12345/4321#teetimes";
    const saved = (fields = {}, bookingUrl = source) => ({ record: { id: "saved" }, recipe: {
      engine: "EXISTING_ADAPTER", source: { bookingUrl }, adapter: {
        family: "FOREUP", inventoryScope: "STANDARD_PUBLIC_CLASS_V1", facilityId: 12345, scheduleId: 4321,
        bookingClassId: 432, publicCatalogSha256: "a".repeat(64), ...fields,
      },
    } });
    const run = (fields = {}) => verifiedCalendarProfile(search, preference({
      detectedBookingUrl: source, bookingMetadata: null, ...fields,
    }), now);
    beforeEach(() => {
      mocked.activeRecipe.mockResolvedValue(saved());
      mocked.runnable.mockReturnValue({ providerFamilyKey: "FOREUP" });
      mocked.pilot.mockResolvedValue(false);
    });
    it("binds a public schedule without replacing an existing method", async () => {
      expect(await run()).toEqual({ bookingBaseUrl: source, scheduleId: 4321, bookingClassId: 432 });
      expect(await run({ bookingMetadata: {} })).toBeNull();
      expect(await run({ detectedBookingUrl: source + "?extra" })).toBeNull();
      mocked.pilot.mockResolvedValueOnce(true);
      expect(await run()).toBeNull();
      mocked.runnable.mockReturnValueOnce({ providerFamilyKey: "SOURCE_CONFLICT" });
      expect(await run()).toBeNull();
    });
    it.each([saved({ facilityId: 12346 }), saved({ scheduleId: 4322 }), saved({ bookingClassId: 0 }),
      saved({ inventoryScope: undefined }), saved({ publicCatalogSha256: undefined }), saved({}, source + "x")])(
      "rejects changed bindings or unverified inventory %#", async recipe => {
        mocked.activeRecipe.mockResolvedValueOnce(recipe);
        expect(await run()).toBeNull();
      });
  });
  describe("single-facility TeeItUp feeds", () => {
    const source = "https://example-club.book.teeitup.com/";
    const saved = (alias = "example-club", facilityIds = [123], bookingUrl = source) =>
      ({ record: { id: "saved" }, recipe: { engine: "EXISTING_ADAPTER", source: { bookingUrl },
        adapter: { family: "TEEITUP", alias, facilityIds } } });
    const run = (fields = {}) => verifiedCalendarProfile(search,
      preference({ detectedBookingUrl: source, bookingMetadata: null, ...fields }), now);
    beforeEach(() => {
      mocked.activeRecipe.mockResolvedValue(saved());
      mocked.runnable.mockReturnValue({ providerFamilyKey: "TEEITUP", isRunnable: false });
      mocked.pilot.mockResolvedValue(false);
    });
    it("requires an exact public place review for a previously unclassified course", async () => {
      const fields = { isPublic: null, name: "Example", googlePlaceId: "known", latitude: 41, longitude: -71 };
      const review = { active: true, name: fields.name, canonicalPlaceId: null, accessOverride: "VERIFIED_PUBLIC",
        latitude: fields.latitude, longitude: fields.longitude };
      mocked.review.mockResolvedValue(review);
      expect(await run(fields)).toMatchObject({ facilityIds: [123] });
      expect(mocked.review).toHaveBeenCalledWith(expect.objectContaining({ where: { googlePlaceId: "known" } }));
      expect(await run({ ...fields, isPublic: false })).toBeNull();
      for (const change of [{ active: false }, { name: "Another" }, { canonicalPlaceId: "elsewhere" },
        { accessOverride: "VERIFIED_PRIVATE" }, { accessOverride: "VERIFIED_NON_COURSE" },
        { latitude: 42 }, { longitude: -70 }, { latitude: null }]) {
        mocked.review.mockResolvedValueOnce({ ...review, ...change });
        expect(await run(fields)).toBeNull();
      }
      mocked.review.mockResolvedValueOnce(null);
      expect(await run(fields)).toBeNull();
    });
    it("binds the live feed to the one verified facility without scheduling browser work", async () => {
      expect(await run()).toEqual({ aliases: ["example-club"], facilityIds: [123], bookingBaseUrl: source + "?course=123" });
      expect(mocked.readerKey).not.toHaveBeenCalled();
      expect(mocked.ensure).not.toHaveBeenCalled();
    });
    it.each([saved("other"), saved(undefined, []), saved(undefined, [1, 2]), saved(undefined, [0]),
      saved(undefined, [123], source + "?course=222")])("rejects changed or ambiguous source %#", async recipe => {
      mocked.activeRecipe.mockResolvedValueOnce(recipe);
      expect(await run()).toBeNull();
    });
    it.each([{ bookingMetadata: {} }, { isPublic: null }, { detectedBookingUrl: source + "?course=123" },
      { monitoringMode: "LOCAL_READER_ONLY" }, { supportIncident: { status: "AUTO_INVESTIGATING" } }])(
      "preserves existing routes and review restrictions %#", async fields => {
        expect(await run(fields)).toBeNull();
      });
    it("preserves conflict and discovery checks", async () => {
      mocked.runnable.mockReturnValueOnce({ providerFamilyKey: "SOURCE_CONFLICT" });
      expect(await run()).toBeNull();
      mocked.pilot.mockResolvedValueOnce(true);
      expect(await run()).toBeNull();
    });
  });
});

describe("failed established public-method learning", () => {
  const failedPreference = () => ({ ...search.preferences[0], course: { ...search.preferences[0].course,
    monitoringMode: "AUTOMATIC", supportIncident: { status: "AUTO_INVESTIGATING", kind: "READER_CANDIDATE", engineeringOnly: false },
    monitoringStatus: { lastSuccessfulAt: new Date("2030-01-01T10:00:00Z"), lastFailureAt: new Date("2030-01-01T11:00:00Z") },
  } }) as unknown as typeof search.preferences[number];
  it("learns a replacement for an automatic source whose latest real reader check failed", async () => {
    const preference = failedPreference();
    mocked.readerKey.mockReturnValue("chronogolf:public-course");
    expect(await getLearnedAvailability(search, preference)).toMatchObject({ state: "pending" });
    expect(mocked.ensure).toHaveBeenCalledWith({ courseId: "course-1", kind: "OUTDOOR", searchId: "search-1" });
  });
  describe("scheduled retries after a public adapter failure", () => {
    const expired = { ...search, createdAt: new Date(Date.now() - 60 * 60_000) };
    const timeout = { status: "TIMED_OUT", outcome: "QUEUE_DEADLINE", firstPickedUpAt: null,
      completedAt: new Date("2030-01-01T09:00:00Z") };
    const retry = () => {
      const preference = failedPreference();
      Object.assign(preference.course, { automationEligibility: "ALLOWED", bookingMethod: "PUBLIC_ONLINE",
        bookingAccessMode: "PUBLIC_SIGNED_OUT", activeAccessRecipeId: null });
      Object.assign(preference.course.supportIncident!, { kind: "FETCH_FAILED", activeBatchId: null });
      Object.assign(preference.course.monitoringStatus!, { state: "DEGRADED_RETRYING", revalidationRequestedAt: null });
      return preference;
    };
    beforeEach(() => { mocked.ensure.mockResolvedValue(timeout); });
    it("lets the normal check revalidate a working adapter after an older setup timeout", async () => {
      const lease = { token: "lease-1", searchId: search.id, scheduleVersion: 0, expiresAt: new Date(Date.now() + 60_000) };
      expect(await checkLearnedOutdoor(expired, retry(), "run-1", lease)).toBeNull();
      expect(mocked.recordProbe).not.toHaveBeenCalled();
      expect(mocked.commitMatches).not.toHaveBeenCalled();
      expect(mocked.refresh).not.toHaveBeenCalled();
      expect(mocked.execution).not.toHaveBeenCalled();
    });
    it.each(["never worked", "new source", "human review", "owned repair", "reader", "blocked", "new timeout"] as const)(
      "keeps the terminal result for %s", async reason => {
        const preference = retry();
        const { course } = preference;
        if (reason === "never worked") course.monitoringStatus!.lastSuccessfulAt = null;
        if (reason === "new source") course.intelligenceVerifiedAt = new Date("2030-01-01T10:30:00Z");
        if (reason === "human review") course.supportIncident!.status = "NEEDS_HUMAN";
        if (reason === "owned repair") course.supportIncident!.activeBatchId = "batch-1";
        if (reason === "reader") course.supportIncident!.kind = "READER_CANDIDATE";
        if (reason === "blocked") course.automationEligibility = "BLOCKED";
        if (reason === "new timeout") mocked.ensure.mockResolvedValue({ ...timeout, completedAt: new Date("2030-01-01T11:00:00Z") });
        expect(await getLearnedAvailability(expired, preference)).toMatchObject({ state: "failed", outcome: "QUEUE_DEADLINE" });
      });
    it("continues to wait for an active repair and respects a completed investigation", async () => {
      mocked.activeJob.mockResolvedValueOnce({ id: "job-1" });
      mocked.ensure.mockResolvedValueOnce({ status: "RUNNING" }).mockResolvedValueOnce({ status: "FAILED", outcome: "TOOL_FAILURE" });
      expect(await getLearnedAvailability(expired, retry())).toMatchObject({ state: "pending" });
      expect(await getLearnedAvailability(expired, retry())).toMatchObject({ state: "failed", outcome: "TOOL_FAILURE" });
    });
  });
  it.each(["recovered", "engineering", "resolved"])("preserves a supported %s source", async condition => {
    const preference = failedPreference();
    if (condition === "recovered") preference.course.monitoringStatus!.lastSuccessfulAt = new Date("2030-01-01T12:00:00Z");
    if (condition === "engineering") preference.course.supportIncident!.engineeringOnly = true;
    if (condition === "resolved") preference.course.supportIncident!.status = "RESOLVED";
    expect(await getLearnedAvailability(search, preference)).toBeNull();
    expect(mocked.ensure).not.toHaveBeenCalled();
  });
  it("retains an explicit reader-only route even when a generic recipe or failed reader exists", async () => {
    const preference = failedPreference(); preference.course.monitoringMode = "LOCAL_READER_ONLY";
    mocked.activeRecipe.mockResolvedValue({ record: { id: "recipe-1" } });
    expect(await getLearnedAvailability(search, preference)).toBeNull();
    expect(await queueFailedOutdoorDiscovery(search, preference, "FETCH_FAILED")).toBe(false);
    expect(mocked.activeRecipe).not.toHaveBeenCalled(); expect(mocked.ensure).not.toHaveBeenCalled();
  });
  it("retains the same method for a fresh success after its bounded repair fails", async () => {
    const demand = { ...simulator, date: new Date("2030-01-02T00:00:00Z"), players: 2, startTime: "10:00", endTime: "20:00" };
    mocked.activeRecipe.mockResolvedValue({ record: { id: "recipe-1", hash: "same-hash" } });
    const failure = { state: "ready", jobId: "execution-1", recipeId: "recipe-1", result: { status: "INCOMPLETE", complete: false,
      slots: [], evidence: { reason: "INVALID_SOURCE", recipeHash: "same-hash" } } };
    mocked.execution.mockResolvedValue(failure); mocked.success.mockReturnValue(false); mocked.needsRepair.mockReturnValue(true);
    expect(await getLearnedAvailability(demand, demand.preferences[0])).toMatchObject({ state: "pending" });
    expect(mocked.ensure).toHaveBeenCalledWith({ courseId: "course-1", offeringId: "offering-1", kind: "SIMULATOR", searchId: "search-1", failedRecipeId: "recipe-1" });
    mocked.ensure.mockResolvedValue({ id: "job-1", status: "FAILED", attempts: 2, outcome: "TOOL_FAILURE" });
    expect(await getLearnedAvailability(demand, demand.preferences[0])).toMatchObject({ state: "failed", outcome: "TOOL_FAILURE" });
    const fresh = { ...failure, jobId: "execution-2", result: { status: "AVAILABLE", complete: true, slots: [{}], evidence: { recipeHash: "same-hash" } } };
    mocked.execution.mockResolvedValue(fresh); mocked.success.mockReturnValue(true);
    expect(await getLearnedAvailability(demand, demand.preferences[0])).toMatchObject({ ...fresh, target: { offeringId: "offering-1" } });
    expect(mocked.ensure).toHaveBeenCalledTimes(2);
    expect(mocked.degrade).not.toHaveBeenCalled();
  });
  it("leaves a supported method on its established path before any actual failure", async () => {
    expect(await getLearnedAvailability(search, search.preferences[0])).toBeNull();
    expect(mocked.ensure).not.toHaveBeenCalled();
  });
  it("uses the course-scoped typed and learned paths for a previously authorized migrated outdoor preference", async () => {
    const offering = { id: "outdoor-course-1", courseId: "course-1", kind: "OUTDOOR" } as typeof simulator.preferences[number]["offering"];
    const preference = { ...search.preferences[0], offeringId: offering!.id, offering };
    const target = { courseId: "course-1", kind: "OUTDOOR" };
    expect(await getLearnedAvailability(search, preference)).toBeNull();
    expect(mocked.activeRecipe).toHaveBeenCalledExactlyOnceWith(target);
    expect(mocked.ensure).not.toHaveBeenCalled();
    mocked.activeRecipe.mockResolvedValue({ record: { id: "recipe-1" } });
    mocked.execution.mockResolvedValue({ state: "pending" });
    expect(await getLearnedAvailability(search, preference)).toEqual({ state: "pending", target });
    expect(mocked.execution).toHaveBeenCalledWith(expect.objectContaining({ searchId: search.id, target }));
    mocked.activeRecipe.mockClear();
    mocked.pilot.mockResolvedValue(false);
    expect(await getLearnedAvailability(search, preference)).toBeNull();
    expect(mocked.activeRecipe).not.toHaveBeenCalled();
  });
  it("does not use a mismatched offering as an outdoor learner target", async () => {
    const offering = { ...simulator.preferences[0].offering!, id: "outdoor-course-1", courseId: "course-1" };
    expect(await getLearnedAvailability(search, { ...search.preferences[0], offeringId: offering.id, offering })).toBeNull();
    expect(mocked.activeRecipe).not.toHaveBeenCalled();
  });
  it("admits the concrete failed method then joins its bounded pending job", async () => {
    expect(await queueFailedOutdoorDiscovery(search, search.preferences[0], "FETCH_FAILED")).toBe(true);
    expect(mocked.ensure).toHaveBeenCalledWith({ courseId: "course-1", searchId: "search-1" });
    mocked.activeJob.mockResolvedValue({ id: "job-1" });
    mocked.ensure.mockResolvedValue({ id: "job-1", status: "RUNNING" });
    expect(await getLearnedAvailability(search, search.preferences[0])).toMatchObject({ state: "pending" });
  });
  it("joins a failed local-reader method only after a discovery job was admitted", async () => {
    mocked.runnable.mockReturnValue({ isRunnable: false }); mocked.readerKey.mockReturnValue("simsbury-farms");
    expect(await getLearnedAvailability(search, search.preferences[0])).toBeNull();
    mocked.activeJob.mockResolvedValue({ id: "job-1" });
    expect(await getLearnedAvailability(search, search.preferences[0])).toMatchObject({ state: "pending" });
  });
  it.each(["cps:public-course.cps.golf", "chronogolf:public-course", "tenfore:public-course"])(
    "a recognized dynamic reader URL %s is not an established saved method", async key => {
      mocked.runnable.mockReturnValue({ isRunnable: false }); mocked.readerKey.mockReturnValue(key);
      expect(await getLearnedAvailability(search, search.preferences[0])).toMatchObject({ state: "pending" });
      expect(mocked.ensure).toHaveBeenCalledWith({ courseId: "course-1", kind: "OUTDOOR", searchId: "search-1" });
    });
  it("does not reopen exhausted jobs or enroll a non-pilot", async () => {
    mocked.ensure.mockResolvedValue({ id: "job-1", status: "FAILED" });
    expect(await queueFailedOutdoorDiscovery(search, search.preferences[0], "FETCH_FAILED")).toBe(false);
    mocked.pilot.mockResolvedValue(false); mocked.ensure.mockClear();
    expect(await queueFailedOutdoorDiscovery(search, search.preferences[0], "FETCH_FAILED")).toBe(false);
    expect(mocked.ensure).not.toHaveBeenCalled();
  });
  it("reads the terminal receipt without repeating source discovery after the saved cutoff", async () => {
    const expired = { ...search, createdAt: new Date(Date.now() - 16 * 60_000) };
    mocked.runnable.mockReturnValue({ isRunnable: false });
    mocked.ensure.mockResolvedValue({ status: "TIMED_OUT", outcome: "QUEUE_DEADLINE" });
    expect(await getLearnedAvailability(expired, search.preferences[0])).toMatchObject({ state: "failed", outcome: "QUEUE_DEADLINE" });
    expect(mocked.refresh).not.toHaveBeenCalled();
    expect(mocked.execution).not.toHaveBeenCalled();
  });
  it.each([false, true])("records accepted empty tee sheets and identifies new direct checks (%s)", async freshDirectRead => {
    const observedAt = new Date();
    mocked.activeRecipe.mockResolvedValue({ record: { id: "recipe-1" } });
    mocked.execution.mockResolvedValue({ state: "ready", jobId: "execution-1", recipeId: "recipe-1", freshDirectRead,
      result: { status: "EMPTY", complete: true, slots: [], observedAt: observedAt.toISOString(),
        sourceUrl: "https://example.org/times", evidence: { recipeHash: "hash-1" } } });
    mocked.success.mockReturnValue(true);
    mocked.recordMonitoringSuccess.mockResolvedValue({ sourceEvidenceAccepted: true });
    mocked.commitMatches.mockResolvedValue({ sourceEvidenceAccepted: true, persistedMatchStates: [] });
    const lease = { token: "lease-1", searchId: search.id, scheduleVersion: 0, expiresAt: new Date(Date.now() + 60_000) };

    const accepted = vi.fn();
    expect(await checkLearnedOutdoor(search, search.preferences[0], "run-1", lease, accepted)).toMatchObject({ outcome: "NO_MATCH" });
    if (freshDirectRead) expect(accepted).toHaveBeenCalledWith(observedAt, "recipe-1");
    else expect(accepted).toHaveBeenCalledWith(observedAt);
    mocked.commitMatches.mockResolvedValueOnce({ sourceEvidenceAccepted: false });
    expect(await checkLearnedOutdoor(search, search.preferences[0], "run-2", lease, accepted)).toMatchObject({ outcome: "CHECK_PENDING" });
    expect(accepted).toHaveBeenCalledOnce();
    const [probe] = mocked.recordProbe.mock.calls.at(-1)!;
    expect(probe.rawSummary).toMatchObject({ recipeExecutionId: "execution-1", complete: true });
    expect(getProviderExecutionEvidenceObservedAt({ rawSummary: probe.rawSummary, probeObservedAt: observedAt })).toEqual(observedAt);
    expect(mocked.ensure).not.toHaveBeenCalled();
  });
  it.each(["NO_MATCH", "MATCH_FOUND", "CHECK_PENDING"] as const)("does not admit discovery for an established %s result", async outcome => {
    expect(await queueFailedOutdoorDiscovery(search, search.preferences[0], outcome)).toBe(false);
    expect(mocked.ensure).not.toHaveBeenCalled();
  });
  it("keeps an established simulator on its normal adapter until a failure", async () => {
    expect(await getLearnedAvailability(simulator, simulator.preferences[0])).toBeNull();
    expect(mocked.activeJob).toHaveBeenCalledWith({ where: { activeTargetKey: "offering:offering-1" }, select: { id: true } });
    expect(mocked.ensure).not.toHaveBeenCalled();
  });
  it("joins a simulator's admitted job instead of racing its prior adapter", async () => {
    mocked.activeJob.mockResolvedValue({ id: "job-1" });
    expect(await getLearnedAvailability(simulator, simulator.preferences[0])).toMatchObject({ state: "pending" });
    expect(mocked.ensure).toHaveBeenCalledWith({ courseId: "course-1", offeringId: "offering-1", kind: "SIMULATOR", searchId: "search-1" });
  });
  it.each([{ publicAccessStatus: "UNVERIFIED" }, { verifiedAt: null }, { evidenceUrl: null }, { providerFamilyKey: null }, { supportedDurationsMinutes: [] }])(
    "admits a fresh simulator without a complete established method", async change => {
      const preference = { ...simulator.preferences[0], offering: { ...simulator.preferences[0].offering!, ...change } } as typeof simulator.preferences[number];
      expect(await getLearnedAvailability(simulator, preference)).toMatchObject({ state: "pending" });
      expect(mocked.ensure).toHaveBeenCalled();
    });
  it("admits a genuine failed simulator read with its exact offering", async () => {
    expect(await queueFailedSimulatorDiscovery(simulator, simulator.preferences[0], "FETCH_FAILED", new Error("schema mismatch"))).toBe(true);
    expect(mocked.ensure).toHaveBeenCalledWith({ courseId: "course-1", offeringId: "offering-1", searchId: "search-1" });
  });
  it.each([null, new SimulatorAvailabilityError("HTTP_ERROR", "throttled", true, 429)])("does not invoke discovery for contention or throttling", async failure => {
    expect(await queueFailedSimulatorDiscovery(simulator, simulator.preferences[0], "FETCH_FAILED", failure)).toBe(false);
    expect(mocked.ensure).not.toHaveBeenCalled();
  });
  it("preserves terminal and non-pilot simulator ownership", async () => {
    mocked.ensure.mockResolvedValue({ status: "FAILED" });
    expect(await queueFailedSimulatorDiscovery(simulator, simulator.preferences[0], "FETCH_FAILED", new Error("failed"))).toBe(false);
    mocked.pilot.mockResolvedValue(false); mocked.ensure.mockClear();
    expect(await queueFailedSimulatorDiscovery(simulator, simulator.preferences[0], "FETCH_FAILED", new Error("failed"))).toBe(false);
    expect(mocked.ensure).not.toHaveBeenCalled();
  });
});
