import { afterEach, describe, expect, it, vi } from "vitest";
import { buildGooglePlaceReviewIndex, type GooglePlaceReviewRecord } from "./google-place-reviews";
import type { GooglePlace } from "./google";
import { filterSimulatorPlaces, getSimulatorVenueForDemand, searchNearbySimulatorVenues, searchSimulatorVenuesByName, SimulatorVenueConfirmationUnavailableError } from "./simulator-google";
import { buildSimulatorOfferingIndex, type SimulatorOfferingRecord } from "./simulator-offerings";
import { readOfficialSimulatorEvidence } from "./simulator-official-evidence";
vi.mock("./simulator-official-evidence", () => ({ readOfficialSimulatorEvidence: vi.fn(async () => "ABSENT") }));

const reviews = buildGooglePlaceReviewIndex([]);
const emptyOfferings = buildSimulatorOfferingIndex([]);
const place: GooglePlace = { id: "place-1", displayName: { text: "Example Indoor Golf" },
  primaryType: "indoor_golf_course", types: ["indoor_golf_course"], businessStatus: "OPERATIONAL",
  location: { latitude: 41.24, longitude: -73.2 }, websiteUri: "https://venue.example" };
const oldKey = process.env.GOOGLE_PLACES_API_KEY;
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.mocked(readOfficialSimulatorEvidence).mockReset().mockResolvedValue("ABSENT"); if (oldKey === undefined) delete process.env.GOOGLE_PLACES_API_KEY; else process.env.GOOGLE_PLACES_API_KEY = oldKey; });

describe("simulator Places discovery", () => {
  it("recovers an exact pending venue by name and town without implying rental access or ignoring closure", async () => {
    process.env.GOOGLE_PLACES_API_KEY = "test-key";
    const row = { id: "bay", courseId: "course", active: true, publicAccessStatus: "UNVERIFIED",
      bookingUrl: "https://venue.example/sims", evidenceUrl: "https://venue.example", verifiedAt: new Date(),
      updatedAt: new Date(), maxPartySize: null, supportedDurationsMinutes: [], automationEligibility: "UNKNOWN", monitoringState: "UNKNOWN",
      course: { id: "course", googlePlaceId: "place-1", name: "Hillside Golf Club", address: "2 Main St, Example, CT 06000",
        latitude: 41.24, longitude: -73.2, timeZone: "America/New_York", website: "https://venue.example", phone: null } };
    const input = { query: "Hillside Golf Club Example, CT" };
    const results: GooglePlace[] = [];
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ places: results })));
    const lookup = (change = {}, query = input.query) =>
      searchSimulatorVenuesByName({ query }, reviews, buildSimulatorOfferingIndex([{ ...row, ...change }]));
    expect(await lookup()).toMatchObject([{ offeringId: "bay", monitoringReadiness: "VERIFYING", publicAccessStatus: "UNVERIFIED" }]);
    expect(await lookup({}, "Hillside Golf Club Elsewhere")).toEqual([]);
    const legalName = { course: { ...row.course, name: "Hillside Golf Club LLC" } };
    expect(await lookup(legalName)).toMatchObject([{ offeringId: "bay" }]);
    expect(await lookup(legalName, "Hillside Golf Club LLC Example CT")).toHaveLength(1);
    expect(await lookup(legalName, "Hillside Golf Club Elsewhere CT")).toEqual([]);
    expect(await lookup(legalName, "Golf Club LLC")).toEqual([]);
    expect(await lookup({}, "Golf Club")).toEqual([]);
    expect(await lookup({}, "Hillside CT")).toMatchObject([{ offeringId: "bay", publicAccessStatus: "UNVERIFIED" }]);
    expect(await lookup({}, "Hillside Main")).toEqual([]);
    expect(await lookup({}, "Golf Club Example CT")).toEqual([]);
    expect(await lookup({}, "Hillside Elsewhere CT")).toEqual([]);
    expect(await lookup({ active: false })).toEqual([]);
    expect(await lookup({ publicAccessStatus: "NOT_PUBLIC" })).toEqual([]);
    results.push({ ...place, businessStatus: "CLOSED_PERMANENTLY" });
    expect(await lookup()).toEqual([]);
    expect(await lookup({}, "Hillside CT")).toEqual([]);
    expect(await searchNearbySimulatorVenues({ latitude: 41.24, longitude: -73.2 }, reviews,
      buildSimulatorOfferingIndex([row]))).toEqual([]);
  });

  it("recovers abbreviated names with a location while preserving the rental's existing status", async () => {
    process.env.GOOGLE_PLACES_API_KEY = "test-key";
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ places: [] })));
    const offering = (id: string, name: string, address: string, manual = false) => ({
      id, courseId: id, active: true, publicAccessStatus: manual ? "PUBLIC" : "UNVERIFIED",
      bookingUrl: "https://venue.example/sims", evidenceUrl: "https://venue.example", verifiedAt: new Date(),
      updatedAt: new Date(), maxPartySize: null, supportedDurationsMinutes: [],
      automationEligibility: "UNKNOWN", monitoringState: manual ? "FINAL_TECHNICAL" : "UNKNOWN",
      course: { id, googlePlaceId: id, name, address, latitude: 41.24, longitude: -73.2,
        timeZone: "America/New_York", website: "https://venue.example", phone: null }
    });
    const offerings = buildSimulatorOfferingIndex([
      offering("lounge", "Brookfield Indoor Golf + Event Lounge at Maggie McFly's", "195 Federal Rd, Brookfield, CT 06804, USA", true),
      offering("windham", "Windham Golf Course", "184 Club Rd, North Windham, CT 06256, USA"),
      offering("ct", "Bushwood Indoor Golf", "188 W Town St, Norwich, CT 06360, USA"),
      offering("other", "Bushwood Indoor Golf", "12 Main St, Norwich, NY 13815, USA")
    ]);
    const search = (query: string) => searchSimulatorVenuesByName({ query }, reviews, offerings);
    expect(await search("Maggie McFlys Brookfield CT")).toMatchObject([{ offeringId: "lounge", monitoringSupport: "MANUAL_ONLY" }]);
    expect(await search("Maggie McFly’s Brookfield")).toHaveLength(1);
    expect(await search("Windham Golf CT")).toMatchObject([{ offeringId: "windham", monitoringSupport: "UNCONFIRMED" }]);
    expect(await search("Bushwood CT")).toMatchObject([{ offeringId: "ct" }]);
    for (const query of ["Brookfield CT", "Bush CT", "Golf CT", "Indoor Golf Norwich CT", "Bushwood Hartford CT", "Maggie CT"]) {
      expect(await search(query)).toEqual([]);
    }
  });
  it.each(["golf_instructor", "sports_coaching", "sports_school", "indoor_golf_course"])("admits a coaching venue as unverified demand only after official bay evidence (%s)", async primaryType => {
    process.env.GOOGLE_PLACES_API_KEY = "test-key";
    const hybrid = { ...place, displayName: { text: "Example Golf Academy" }, primaryType, types: [primaryType] };
    vi.stubGlobal("fetch", vi.fn(async (url: string) => Response.json(url.includes("searchText") ? { places: [hybrid] } : hybrid)));
    expect(await searchSimulatorVenuesByName({ query: "Example Golf Academy" }, reviews, emptyOfferings)).toEqual([]);
    expect(filterSimulatorPlaces([hybrid], reviews, emptyOfferings)).toEqual([]);
    vi.mocked(readOfficialSimulatorEvidence).mockResolvedValue("LIKELY");
    const candidates = await searchSimulatorVenuesByName({ query: "Example Golf Academy" }, reviews, emptyOfferings);
    expect(candidates).toHaveLength(1);
    expect(candidates[0]).toMatchObject({ publicAccessStatus: "UNVERIFIED", monitoringSupport: "UNCONFIRMED" });
    expect(candidates[0].simulatorEvidenceUrl).toBeUndefined();
    await expect(getSimulatorVenueForDemand("place-1", reviews)).resolves.toMatchObject({ googlePlaceId: "place-1" });
  });
  it.each([
    { displayName: { text: "Members Only Golf Academy" }, primaryType: "golf_instructor" },
    { displayName: { text: "Example Golf Academy" }, primaryType: "sporting_goods_store" },
    { displayName: { text: "Example Golf Academy" }, primaryType: "golf_instructor", websiteUri: "https://academy.example/golf-lessons" },
    { displayName: { text: "Example Golf Academy" }, primaryType: "golf_instructor", businessStatus: "CLOSED_PERMANENTLY" },
  ])("does not bypass hard rental exclusions for a coaching venue", async overrides => {
    process.env.GOOGLE_PLACES_API_KEY = "test-key";
    const candidate = { ...place, ...overrides };
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ places: [candidate] })));
    vi.mocked(readOfficialSimulatorEvidence).mockResolvedValue("LIKELY");
    expect(await searchSimulatorVenuesByName({ query: candidate.displayName.text }, reviews, emptyOfferings)).toEqual([]);
    expect(readOfficialSimulatorEvidence).not.toHaveBeenCalled();
  });
  it.each(["restaurant", "sports_club"])("recovers an unverified simulator at a %s only from current official evidence", async primaryType => {
    process.env.GOOGLE_PLACES_API_KEY = "test-key";
    const hybrid = { ...place, displayName: { text: "The Clubhouse" }, primaryType, types: [primaryType] };
    const fetch = vi.fn(async (url: string) => Response.json(url.includes("searchText") ? { places: [hybrid] } : hybrid));
    vi.stubGlobal("fetch", fetch);
    vi.mocked(readOfficialSimulatorEvidence).mockResolvedValueOnce("LIKELY").mockResolvedValueOnce("LIKELY");
    const candidates = await searchSimulatorVenuesByName({ query: "The Clubhouse Exampletown" }, reviews, emptyOfferings);
    expect(candidates).toHaveLength(1);
    expect(candidates[0]).toMatchObject({ name: "The Clubhouse", publicAccessStatus: "UNVERIFIED", monitoringSupport: "UNCONFIRMED" });
    expect(candidates[0].simulatorEvidenceUrl).toBeUndefined();
    expect(await getSimulatorVenueForDemand("place-1", reviews)).toMatchObject({ name: "The Clubhouse" });
  });
  it("never uses official-site corroboration to bypass a private, closed or residential identity", async () => {
    process.env.GOOGLE_PLACES_API_KEY = "test-key";
    const index = buildGooglePlaceReviewIndex([review("place-1", "PRIVATE_MEMBER_CONTROLLED", "VERIFIED_PRIVATE")]);
    const variants = [{ ...place, primaryType: "restaurant", types: ["restaurant"] },
      { ...place, businessStatus: "CLOSED_TEMPORARILY" }, { ...place, primaryType: "apartment_complex", types: ["apartment_complex"] }];
    for (const candidate of variants) {
      vi.mocked(readOfficialSimulatorEvidence).mockClear();
      vi.stubGlobal("fetch", vi.fn(async () => Response.json({ places: [candidate] })));
      expect(await searchSimulatorVenuesByName({ query: candidate.displayName!.text! }, index, emptyOfferings)).toEqual([]);
      expect(readOfficialSimulatorEvidence).not.toHaveBeenCalled();
    }
  });
  it("bounds exact-lookup official reads to two and treats a confirmation outage as unavailable", async () => {
    process.env.GOOGLE_PLACES_API_KEY = "test-key";
    const hybrid = { ...place, displayName: { text: "The Clubhouse" }, primaryType: "restaurant", types: ["restaurant"] };
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ places: [0, 1, 2, 3].map(i => ({ ...hybrid, id: `venue-${i}` })) })));
    vi.mocked(readOfficialSimulatorEvidence).mockClear();
    expect(await searchSimulatorVenuesByName({ query: "The Clubhouse" }, reviews, emptyOfferings)).toEqual([]);
    expect(readOfficialSimulatorEvidence).toHaveBeenCalledTimes(2);
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(hybrid)));
    vi.mocked(readOfficialSimulatorEvidence).mockResolvedValueOnce("UNAVAILABLE");
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await expect(getSimulatorVenueForDemand("place-1", reviews)).rejects.toBeInstanceOf(SimulatorVenueConfirmationUnavailableError);
  });
  it("allows a private bay but rejects members-only facilities and non-rental fittings", () => {
    const records = [place, { ...place, id: "private-bay", displayName: { text: "Example Indoor Golf Private Bays" } },
      { ...place, id: "members", displayName: { text: "Members Only Indoor Golf" } },
      { ...place, id: "fitting", displayName: { text: "Indoor Golf Club Fitting" } }];
    expect(filterSimulatorPlaces(records, reviews, emptyOfferings).map((item) => item.id)).toEqual(["place-1", "private-bay"]);
  });

  it("retains outdoor simulator exclusions without bypassing other exact exclusions", () => {
    const facts = [review("place-1", "INDOOR_SIMULATOR"), review("bad", "NON_COURSE_PARKING")];
    const index = buildGooglePlaceReviewIndex(facts);
    expect(filterSimulatorPlaces([place, { ...place, id: "bad" }], index, emptyOfferings)).toEqual([place]);
  });

  it("excludes a reviewed members-only simulator even when its outdoor access is unclassified", () => {
    const facts = buildGooglePlaceReviewIndex([review("place-1", "MEMBERS_ONLY_SIMULATOR", null)]);
    expect(filterSimulatorPlaces([place], facts, emptyOfferings)).toEqual([]);
  });

  it("refreshes the exact provider identity for pending demand and retains canonical alias correction", async () => {
    process.env.GOOGLE_PLACES_API_KEY = "test-key";
    const fetch = vi.fn(async () => new Response(JSON.stringify(whitneyPlayersClub), { status: 200 }));
    vi.stubGlobal("fetch", fetch);
    const candidate = await getSimulatorVenueForDemand(whitneyPlayersClub.id as string,
      buildGooglePlaceReviewIndex([whitneySimulatorAlias()]));
    expect(candidate).toMatchObject({ googlePlaceId: whitneyCourse.id,
      name: whitneyCourse.displayName?.text, website: "https://www.whitneyfarmsgc.com/" });
    expect(fetch.mock.calls[0][0]).toBe(`https://places.googleapis.com/v1/places/${whitneyPlayersClub.id}`);
  });

  it("saves safe provider identity without passing a private or credential-bearing source URL", async () => {
    process.env.GOOGLE_PLACES_API_KEY = "test-key";
    for (const websiteUri of ["http://127.0.0.1/", "https://secret:token@venue.example/"]) {
      vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ ...place, websiteUri }), { status: 200 })));
      expect((await getSimulatorVenueForDemand("place-1", reviews)).website).toBeUndefined();
    }
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ ...place, websiteUri: undefined }), { status: 200 })));
    expect((await getSimulatorVenueForDemand("place-1", reviews)).website).toBeUndefined();
  });

  it("rejects a mismatched provider ID and never fetches an arbitrary input URL", async () => {
    process.env.GOOGLE_PLACES_API_KEY = "test-key";
    const fetch = vi.fn(async () => new Response(JSON.stringify({ ...place, id: "different-place" }), { status: 200 }));
    vi.stubGlobal("fetch", fetch);
    await expect(getSimulatorVenueForDemand("place-1", reviews)).rejects.toThrow(/could not be confirmed/i);
    await expect(getSimulatorVenueForDemand("https://127.0.0.1/admin", reviews)).rejects.toThrow(/invalid/i);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each([403, 429, 503])("classifies upstream HTTP %s as retryable without leaking provider error details", async (status) => {
    process.env.GOOGLE_PLACES_API_KEY = "private-api-key";
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: {
      code: status, status: "PERMISSION_DENIED", message: "private-api-key owner@example.com https://example.com/?key=secret",
      details: [{ reason: "private-api-key" }],
    } }), { status, headers: { "Retry-After": "60" } })));
    await expect(getSimulatorVenueForDemand("place-1", reviews)).rejects.toMatchObject({
      name: "SimulatorVenueConfirmationUnavailableError",
      diagnostic: { reason: "UPSTREAM_HTTP_ERROR", upstreamStatus: status, googleErrorCode: status, googleErrorStatus: "PERMISSION_DENIED" },
    });
    expect(log).toHaveBeenCalledWith("[simulator-place-confirmation-unavailable]", {
      reason: "UPSTREAM_HTTP_ERROR", upstreamStatus: status, googleErrorCode: status, googleErrorStatus: "PERMISSION_DENIED",
    });
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/private-api-key|owner@example|key=secret/);
  });

  it.each([null, {}, { ...place, id: undefined }, { ...place, location: undefined }, { ...place, types: "indoor_golf_course" }])(
    "treats incomplete or malformed successful Details responses as unavailable", async (body) => {
      process.env.GOOGLE_PLACES_API_KEY = "test-key";
      vi.spyOn(console, "error").mockImplementation(() => undefined);
      vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(body), { status: 200 })));
      await expect(getSimulatorVenueForDemand("place-1", reviews)).rejects.toMatchObject({
        name: "SimulatorVenueConfirmationUnavailableError", diagnostic: { reason: "MALFORMED_RESPONSE", upstreamStatus: 200 },
      });
    },
  );

  it("does not expose transport failures or malformed JSON as an invalid venue", async () => {
    process.env.GOOGLE_PLACES_API_KEY = "test-key";
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("secret url and provider data"); }));
    await expect(getSimulatorVenueForDemand("place-1", reviews)).rejects.toMatchObject({
      diagnostic: { reason: "REQUEST_FAILED" },
    });
    vi.stubGlobal("fetch", vi.fn(async () => new Response("not-json secret provider data", { status: 200 })));
    await expect(getSimulatorVenueForDemand("place-1", reviews)).rejects.toMatchObject({
      diagnostic: { reason: "MALFORMED_RESPONSE" },
    });
    expect(JSON.stringify(log.mock.calls)).not.toContain("secret");
  });

  it("preserves simulator classification across Search and exact Details for mixed-use indoor venues", async () => {
    process.env.GOOGLE_PLACES_API_KEY = "test-key";
    const hybrid = { ...place, types: ["indoor_golf_course", "golf_course", "sports_coaching", "sports_school", "sports_bar"] };
    expect(filterSimulatorPlaces([hybrid], reviews, emptyOfferings)).toEqual([hybrid]);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(hybrid), { status: 200 })));
    await expect(getSimulatorVenueForDemand("place-1", reviews)).resolves.toMatchObject({ googlePlaceId: "place-1" });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ ...hybrid, primaryType: "golf_instructor" }), { status: 200 })));
    const error = await getSimulatorVenueForDemand("place-1", reviews).catch((error: unknown) => error);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(SimulatorVenueConfirmationUnavailableError);
    expect((error as Error).message).toMatch(/could not be confirmed/);
  });

  it.each([
    { overrides: { id: "secret-other-place" }, reason: "EXACT_ID_MISMATCH", primaryType: "indoor_golf_course", businessStatus: "OPERATIONAL" },
    { overrides: { businessStatus: "CLOSED_TEMPORARILY" }, reason: "NOT_OPERATIONAL", primaryType: "indoor_golf_course", businessStatus: "CLOSED_TEMPORARILY" },
    { overrides: { businessStatus: "secret-unrecognized-status" }, reason: "NOT_OPERATIONAL", primaryType: "indoor_golf_course" },
    { overrides: { displayName: { text: "secret-name Members Only Indoor Golf" } }, reason: "EXCLUDED_NAME", primaryType: "indoor_golf_course", businessStatus: "OPERATIONAL" },
    { overrides: { primaryType: "secret_unrecognized_store" }, reason: "EXCLUDED_PRIMARY_TYPE", businessStatus: "OPERATIONAL" },
    { overrides: { websiteUri: "https://secret.example/golf-lessons/private" }, reason: "EXCLUDED_WEBSITE_PATH", primaryType: "indoor_golf_course", businessStatus: "OPERATIONAL" },
    { overrides: { displayName: { text: "secret-name" }, primaryType: "secret_unrecognized_type", types: [] }, reason: "MISSING_SIMULATOR_EVIDENCE", businessStatus: "OPERATIONAL" },
  ])("records a bounded reason for genuine rejection: $reason", async ({ overrides, reason, primaryType, businessStatus }) => {
    process.env.GOOGLE_PLACES_API_KEY = "secret-api-key";
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const providerPlace = { ...place, ...overrides, formattedAddress: "secret-address" };
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(providerPlace), { status: 200 })));
    const error = await getSimulatorVenueForDemand("place-1", reviews).catch((error: unknown) => error);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(SimulatorVenueConfirmationUnavailableError);
    expect((error as Error).message).toMatch(/could not be confirmed/);
    expect(log).toHaveBeenCalledWith("[simulator-place-confirmation-rejected]", {
      reason, upstreamStatus: 200, ...(primaryType ? { primaryType } : {}), ...(businessStatus ? { businessStatus } : {}),
    });
    expect(JSON.stringify(log.mock.calls)).not.toContain("secret");
  });

  it("keeps exact reviewed exclusions as400 with a fixed diagnostic", async () => {
    process.env.GOOGLE_PLACES_API_KEY = "test-key";
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(place), { status: 200 })));
    await expect(getSimulatorVenueForDemand("place-1", buildGooglePlaceReviewIndex([
      review("place-1", "MEMBERS_ONLY_SIMULATOR", null),
    ]))).rejects.toThrow(/could not be confirmed/);
    expect(log).toHaveBeenCalledWith("[simulator-place-confirmation-rejected]", {
      reason: "REVIEWED_MEMBERS_ONLY", upstreamStatus: 200, primaryType: "indoor_golf_course", businessStatus: "OPERATIONAL",
    });
  });

  it.each(["direct", "canonical alias"])("does not recover a %s private rental from saved provisional demand", async (identity) => {
    process.env.GOOGLE_PLACES_API_KEY = "test-key";
    const pending = { id: "rental-1", courseId: "course-1", active: true, publicAccessStatus: "UNVERIFIED",
      bookingUrl: null, evidenceUrl: null, verifiedAt: null, updatedAt: new Date(), maxPartySize: null,
      supportedDurationsMinutes: [], automationEligibility: "UNKNOWN", monitoringState: "UNKNOWN",
      course: { id: "course-1", googlePlaceId: "place-1", name: "Venue", address: null,
        latitude: 41.24, longitude: -73.2, timeZone: "America/New_York", website: null, phone: null },
    } satisfies SimulatorOfferingRecord;
    const facts = buildGooglePlaceReviewIndex(identity === "direct"
      ? [review("place-1", "MEMBERS_ONLY_SIMULATOR", null)]
      : [{ ...review("place-1", "INDOOR_SIMULATOR"), canonicalPlaceId: "canonical-members-only" },
        review("canonical-members-only", "MEMBERS_ONLY_SIMULATOR", null)]);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ places: [] }), { status: 200 })));
    expect(await searchNearbySimulatorVenues({ latitude: 41.24, longitude: -73.2 }, facts,
      buildSimulatorOfferingIndex([pending]))).toEqual([]);
  });

  it("does not mistake a residential website or unrelated text match for a simulator rental", () => {
    const residence = { ...place, id: "residence", displayName: { text: "Taunton Residences at Deep Brook" },
      websiteUri: "https://www.tauntonapts.com/", primaryType: "apartment_complex", types: ["apartment_complex"] };
    const records = [residence, { ...residence, id: "missing-residential-type", primaryType: undefined, types: [] },
      { ...place, id: "unrelated", displayName: { text: "Example Sportsplex" }, primaryType: "sports_complex", types: ["sports_complex"] },
      { ...place, id: "golf-apartments", displayName: { text: "Golf View Apartments" }, primaryType: "apartment_building", types: ["apartment_building"] }];
    expect(filterSimulatorPlaces(records, reviews, emptyOfferings)).toEqual([]);
  });

  it("retains genuine golf hybrids and indoor venues without claiming verified rental access", () => {
    const records = [
      { ...place, id: "oasis", displayName: { text: "Golf Oasis CT" }, primaryType: "bar", types: ["bar"] },
      { ...place, id: "whitney", displayName: { text: "Chris Bargas Golf Club at Whitney Farms" }, primaryType: "golf_course", types: ["golf_course"] },
      { ...place, id: "lounge", displayName: { text: "Golf Lounge 18" }, primaryType: "bar", types: ["bar"] },
      { ...place, id: "hybrid", displayName: { text: "Example Sportsplex" }, primaryType: "sports_complex", types: ["sports_complex", "indoor_golf_course"] }
    ];
    expect(filterSimulatorPlaces(records, reviews, emptyOfferings)).toEqual(records);
  });

  it("excludes instruction, fitting, and retail surfaces without reviewed public rental evidence", () => {
    const records = [
      { ...place, id: "instructor", displayName: { text: "Example Golf Center" }, primaryType: "golf_instructor" },
      { ...place, id: "coaching", displayName: { text: "Example Golf Center" }, primaryType: "sports_coaching" },
      { ...place, id: "retail", displayName: { text: "Example Golf" }, primaryType: "sporting_goods_store" },
      { ...place, id: "store", displayName: { text: "Example Golf" }, primaryType: "store" },
      { ...place, id: "lesson-url", displayName: { text: "GOLFTEC Trumbull" }, websiteUri: "https://www.golftec.com/golf-lessons/trumbull?utm_source=gmb" },
      { ...place, id: "fitting-url", displayName: { text: "Example Golf Center" }, websiteUri: "https://venue.example/club-fitting" }
    ];
    expect(filterSimulatorPlaces(records, reviews, emptyOfferings)).toEqual([]);
  });

  it("preserves an exact indoor review for a hybrid whose name does not mention golf", () => {
    const hybrid = { ...place, displayName: { text: "Example Sportsplex" }, primaryType: "sports_complex", types: ["sports_complex"] };
    expect(filterSimulatorPlaces([hybrid], buildGooglePlaceReviewIndex([review("place-1", "INDOOR_SIMULATOR")]), emptyOfferings)).toEqual([hybrid]);
  });

  it("queries indoor secondary types and bounded text, then enforces the actual radius", async () => {
    process.env.GOOGLE_PLACES_API_KEY = "test-key";
    const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ places: [place,
      { ...place, id: "far", location: { latitude: 43, longitude: -73 } }] }), { status: 200 }));
    // Each network response must have its own readable body.
    fetch.mockImplementation(async () => new Response(JSON.stringify({ places: [place,
      { ...place, id: "far", location: { latitude: 43, longitude: -73 } }] }), { status: 200 }));
    vi.stubGlobal("fetch", fetch);
    const courses = await searchNearbySimulatorVenues({ latitude: 41.24, longitude: -73.2, radiusMeters: 24140 }, reviews, emptyOfferings);
    expect(courses).toHaveLength(1);
    expect(courses[0]).toMatchObject({ mode: "SIMULATOR", publicAccessStatus: "UNVERIFIED" });
    const bodies = fetch.mock.calls.map((call) => JSON.parse(call[1].body));
    expect(bodies[0]).toMatchObject({ includedTypes: ["indoor_golf_course"], maxResultCount: 20 });
    expect(bodies[1].textQuery).toBe("golf simulators");
    expect(bodies[2].textQuery).toBe("indoor golf");
  });

  it("does not force simulator name lookup into the outdoor golf-course type", async () => {
    process.env.GOOGLE_PLACES_API_KEY = "test-key";
    const fetch = vi.fn(async () => new Response(JSON.stringify({ places: [place] }), { status: 200 }));
    vi.stubGlobal("fetch", fetch);
    expect(await searchSimulatorVenuesByName({ query: "Example Indoor Golf" }, reviews, emptyOfferings)).toHaveLength(1);
    const body = JSON.parse((fetch.mock.calls[0] as unknown as [string, RequestInit])[1].body as string);
    expect(body).not.toHaveProperty("includedType");
    expect(body).not.toHaveProperty("strictTypeFiltering");
  });

  it("preserves neighboring same-name branches unless an exact alias is reviewed", async () => {
    process.env.GOOGLE_PLACES_API_KEY = "test-key";
    const second = { ...place, id: "place-2", location: { latitude: 41.241, longitude: -73.201 } };
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ places: [place, second] }), { status: 200 })));
    expect(await searchSimulatorVenuesByName({ query: "Example Indoor Golf" }, reviews, emptyOfferings)).toHaveLength(2);
  });

  it("collapses the reviewed Whitney Farms simulator alias without claiming rental readiness", async () => {
    process.env.GOOGLE_PLACES_API_KEY = "test-key";
    const index = buildGooglePlaceReviewIndex([whitneySimulatorAlias()]);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      places: [whitneyCourse, whitneyPlayersClub]
    }), { status: 200 })));

    const candidates = await searchNearbySimulatorVenues({ latitude: 41.304, longitude: -73.213 }, index, emptyOfferings);
    expect(candidates).toHaveLength(1);
    expect(candidates[0]).toMatchObject({
      googlePlaceId: whitneyCourse.id, name: whitneyCourse.displayName?.text,
      website: "https://www.whitneyfarmsgc.com/", mode: "SIMULATOR",
      publicAccessStatus: "UNVERIFIED", monitoringReadiness: "VERIFYING"
    });
    expect(candidates[0]).not.toHaveProperty("offeringId");
    expect(index.verifiedPublicCourses).toEqual([]);
  });

  it("recovers the Whitney Farms canonical venue from its simulator alias when the course is absent", async () => {
    process.env.GOOGLE_PLACES_API_KEY = "test-key";
    const index = buildGooglePlaceReviewIndex([whitneySimulatorAlias()]);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ places: [whitneyPlayersClub] }), { status: 200 })));

    const nearby = await searchNearbySimulatorVenues({ latitude: 41.304, longitude: -73.213 }, index, emptyOfferings);
    const lookup = await searchSimulatorVenuesByName({ query: "The Players Club at Whitney Farms Golf Club" }, index, emptyOfferings);
    for (const candidates of [nearby, lookup]) {
      expect(candidates).toHaveLength(1);
      expect(candidates[0]).toMatchObject({
        googlePlaceId: whitneyCourse.id, name: whitneyCourse.displayName?.text,
        address: "175 Shelton Rd, Monroe, CT 06468, USA", website: "https://www.whitneyfarmsgc.com/",
        mode: "SIMULATOR", publicAccessStatus: "UNVERIFIED", monitoringReadiness: "VERIFYING"
      });
    }
  });

  it("does not let the Whitney Farms indoor alias override a canonical private review", async () => {
    process.env.GOOGLE_PLACES_API_KEY = "test-key";
    const alias = whitneySimulatorAlias();
    const privateCourse = review(whitneyCourse.id as string, "PRIVATE_MEMBER_CONTROLLED", "VERIFIED_PRIVATE");
    const index = buildGooglePlaceReviewIndex([alias, privateCourse]);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ places: [whitneyCourse, whitneyPlayersClub] }), { status: 200 })));

    expect(await searchNearbySimulatorVenues({ latitude: 41.304, longitude: -73.213 }, index, emptyOfferings)).toEqual([]);
    expect(index.byPlaceId.get(whitneyCourse.id as string)?.accessOverride).toBe("VERIFIED_PRIVATE");
    expect(index.byPlaceId.get(whitneyPlayersClub.id as string)?.accessOverride).toBe("VERIFIED_NON_COURSE");
    expect(index.verifiedPublicCourses).toEqual([]);
  });

  it("keeps direct name lookup stricter than the bounded nearby golf-name fallback", async () => {
    process.env.GOOGLE_PLACES_API_KEY = "test-key";
    const golfNamedPlace = { ...place, displayName: { text: "Example Golf Club" }, primaryType: "golf_course", types: ["golf_course"] };
    expect(filterSimulatorPlaces([golfNamedPlace], reviews, emptyOfferings)).toEqual([golfNamedPlace]);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ places: [golfNamedPlace] }), { status: 200 })));
    expect(await searchSimulatorVenuesByName({ query: "Example Golf Club" }, reviews, emptyOfferings)).toEqual([]);
  });

  it("uses independent public rental evidence despite an outdoor private classification", () => {
    const index = buildGooglePlaceReviewIndex([review("place-1", "PRIVATE_MEMBER_CONTROLLED", "VERIFIED_PRIVATE")]);
    const offering = { id: "rental-1", courseId: "course-1", active: true, publicAccessStatus: "PUBLIC",
      bookingUrl: "https://booking.example", evidenceUrl: "https://venue.example/public-rental", verifiedAt: new Date(),
      updatedAt: new Date(), maxPartySize: 4, supportedDurationsMinutes: [60], automationEligibility: "UNKNOWN", monitoringState: "UNKNOWN",
      course: { id: "course-1", googlePlaceId: "place-1", name: "Venue", address: null, latitude: 41.24, longitude: -73.2,
        timeZone: "America/New_York", website: "https://venue.example", phone: null } } satisfies SimulatorOfferingRecord;
    expect(filterSimulatorPlaces([place], index, buildSimulatorOfferingIndex([offering]))).toEqual([place]);
    const rentalInHybridStore = { ...place, displayName: { text: "Example Golf Equipment Store" }, primaryType: "sporting_goods_store", types: ["sporting_goods_store"] };
    expect(filterSimulatorPlaces([rentalInHybridStore], index, buildSimulatorOfferingIndex([offering]))).toEqual([rentalInHybridStore]);
  });
});

function review(googlePlaceId: string, classification: string, accessOverride: GooglePlaceReviewRecord["accessOverride"] = "VERIFIED_NON_COURSE"): GooglePlaceReviewRecord {
  return { googlePlaceId, name: "Reviewed Venue", classification, accessOverride, evidenceUrl: "https://venue.example", reviewedAt: new Date(), active: true,
    canonicalPlaceId: null, canonicalName: null, canonicalAddress: null, canonicalWebsiteUrl: null, canonicalPhone: null,
    latitude: null, longitude: null, retainWhenCanonicalAbsent: false };
}

// Official venue identity and simulator lounge are distinct Places records for one facility.
const whitneyCourse: GooglePlace = {
  ...place, id: "ChIJZ3Rrpzzi54kR_g0Sly9n8Bc", displayName: { text: "Chris Bargas Golf Club at Whitney Farms" },
  primaryType: "golf_course", types: ["golf_course", "indoor_golf_course"],
  formattedAddress: "175 Shelton Rd, Monroe, CT 06468, USA", websiteUri: "https://www.whitneyfarmsgc.com/",
  location: { latitude: 41.304, longitude: -73.213 }
};
const whitneyPlayersClub: GooglePlace = {
  ...whitneyCourse, id: "ChIJDb2t7lHj54kRl0o341PUdx0", displayName: { text: "The Players Club at Whitney Farms Golf Club" },
  primaryType: "indoor_golf_course", types: ["indoor_golf_course"],
  websiteUri: "https://www.whitneyfarmsgc.com/the-players-club-trackman-simulators"
};

function whitneySimulatorAlias(): GooglePlaceReviewRecord {
  return {
    ...review(whitneyPlayersClub.id as string, "INDOOR_SIMULATOR"),
    name: whitneyPlayersClub.displayName?.text as string,
    evidenceUrl: "https://www.whitneyfarmsgc.com/the-players-club-trackman-simulators",
    canonicalPlaceId: whitneyCourse.id as string, canonicalName: whitneyCourse.displayName?.text as string,
    canonicalAddress: whitneyCourse.formattedAddress as string,
    canonicalWebsiteUrl: "https://www.whitneyfarmsgc.com/", canonicalPhone: "(203) 268-0707",
    retainWhenCanonicalAbsent: true
  };
}
