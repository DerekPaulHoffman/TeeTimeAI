import { describe, expect, it } from "vitest";
import { PLAYBYPOINT_QUERY, PLAYBYPOINT_CLIENT_HASH, PLAYBYPOINT_CLIENT_URL, playbyPointClientHash, parsePlaybyPointWidget, playbyPointReadInput, playbyPointReadDiagnostic, playbyPointResourceSelection,
  playbyPointHourLabel,playbyPointOptionsDiagnostic,type PlaybyPointOptions } from "./playbypoint-public";
import { playbyPointRouteAllowed, playbyPointFailureCode } from "./playbypoint-reader";

it("pairs each public script with its own digest and rejects lookalikes", () => {
  const december31 = "https://greenfield.playbypoint.com/assets/index-ek5sKNy-.js";
  expect(playbyPointClientHash(december31)).toBe("d5e3b01ddc5c15cd8c7aee921fcdec2fb10243ef9472c413d6caea5f6d105bf1");
  for(const changed of [december31+"?other",december31.replace("greenfield","other"),december31.replace("KNy-","KNy")])
    expect(playbyPointClientHash(changed)).toBeNull();
  const current = "https://greenfield.playbypoint.com/assets/index-FmmQMkcG.js";
  const december18 = "https://greenfield.playbypoint.com/assets/index-DmZuyqYM.js";
  expect(playbyPointClientHash(december18)).toBe("858d13a9d3b761c5b9ad1a5ba85dc110adf17de464ce5c78e36df9e3cee481e8");
  expect(playbyPointClientHash(december18 + "?other")).toBeNull();
  expect(playbyPointClientHash(december18.replace("greenfield", "other"))).toBeNull();
  expect(playbyPointClientHash(PLAYBYPOINT_CLIENT_URL)).toBe(PLAYBYPOINT_CLIENT_HASH);
  expect(playbyPointClientHash(current)).toMatch(/^[a-f0-9]{64}$/u);
  expect(playbyPointClientHash(current)).not.toBe(PLAYBYPOINT_CLIENT_HASH);
  expect(playbyPointClientHash(current + "?v=2")).toBeNull();
  expect(playbyPointClientHash(current.replace("greenfield", "other"))).toBeNull();
});

it("loads the verified booking client without queuing decorative assets", () => {
  const scope = { root: "https://book.example.com/", widget: null, date: "2030-01-02" };
  const request = { method: "GET", headers: {}, body: null, type: "script", url: PLAYBYPOINT_CLIENT_URL };
  expect(playbyPointRouteAllowed(request, scope)).toBe(true);
  expect(playbyPointRouteAllowed({ ...request, type: "image", url: scope.root + "hero.jpg" }, scope)).toBe(false);
  expect(playbyPointRouteAllowed({ ...request, type: "font", url: "https://fonts.gstatic.com/a.woff" }, scope)).toBe(false);
});

it("retains the failed public-read phase without private browser error text", () => {
  const timeout = Object.assign(Error("PRIVATE_URL?token=PRIVATE"), { name: "TimeoutError" });
  expect(playbyPointFailureCode(timeout, "IDENTITY")).toBe("PLAYBYPOINT_IDENTITY_TIMEOUT");
  expect(playbyPointFailureCode(timeout, "DATE_CONTROL")).toBe("PLAYBYPOINT_DATE_CONTROL_TIMEOUT");
  expect(playbyPointFailureCode(timeout, "PRIVATE_URL")).toBe("PLAYBYPOINT_UNKNOWN_TIMEOUT");
  expect(playbyPointFailureCode(Error("PLAYBYPOINT_CLIENT_CHANGED"), "AVAILABILITY")).toBe("PLAYBYPOINT_CLIENT_CHANGED");
});

const facilityUuid = "13bb78da-12d1-6280-3b0e-0234297bb93d";
const body = (input: object = {}, query = PLAYBYPOINT_QUERY) => JSON.stringify({
  operationName: "GetPublicBookingOptions", variables: { input: {
    dateFrom: "2026-11-17", dateTo: "2026-11-30", date: "2026-11-19", sport: "SIMULATOR", ...input,
  } }, query,
});
function options(): PlaybyPointOptions {
  return { id: "463", bookingOptions: {
    timeZone: "America/New_York",
    schedule: { dateFrom: "2026-11-17", dateTo: "2026-11-30", openDates: ["2026-11-19"],
      date: "2026-11-19", suggestedDate: "2026-11-19", maximumDuration: 21600,
      startOptions: [{ hourStart: 36000, hourEnds: [39600] }] },
    location: { sports: [{ value: "SIMULATOR", text: "Simulator", available: true }],
      surfaces: [{ value: "simulator", text: "Simulator", sport: "SIMULATOR", available: true }],
      courts: { mode: "MANUAL", options: [{ id: "4642", name: "Golf Sim 1", surface: "simulator" },
        { id: "4643", name: "Golf Sim 2", surface: "simulator" }], candidateCourtId: null } },
    selection: { status: "INCOMPLETE", conflictingFields: [] },
  } };
}
const expected = { facilityId: "463", date: "2026-11-19", timeZone: "America/New_York", start: 36000, end: 39600 };
describe("PlaybyPoint public full-hour availability", () => {
  it("projects schema mismatch paths and known surface enums without provider data",()=>{
    const value=options();value.id="PRIVATE_ID";value.bookingOptions.location.courts.options[0].name="PRIVATE_NAME";
    value.bookingOptions.location.courts.options[0].surface="golf" as "simulator";
    const result=playbyPointOptionsDiagnostic({data:{whiteLabelFacility:value}});
    expect(result.schemaMatches).toBe(false);
    expect(result.issues).toEqual(expect.arrayContaining([expect.objectContaining({
      path:["data","whiteLabelFacility","id"],
    })]));
    expect(result.courtSurfaces).toEqual(["GOLF","SIMULATOR"]);
    expect(result.resourceNames).toEqual(["OTHER","SIMULATOR_NUMBERED"]);
    expect(JSON.stringify(result)).not.toMatch(/PRIVATE|4642|Golf Sim|2026-11-19|America/u);
    expect(playbyPointOptionsDiagnostic({data:{whiteLabelFacility:{bookingOptions:{location:{courts:{mode:"PRIVATE_MODE",options:[{surface:"PRIVATE_SURFACE"}]}}}}}}).courtMode).toBe("OTHER");
  });
  it("diagnoses a recognized Golf input without admitting it to the fixed reader", () => {
    const request = body({ sport: "GOLF" });
    expect(playbyPointReadDiagnostic(request, { authorization: "copied-private-value" }, expected.date)).toEqual({
      parsed: true, fixedQuery: true, publicHeaders: false, operation: "PUBLIC_OPTIONS", sport: "GOLF",
      inputShape: "DATED", envelopeMatches: true, dateMatches: true, dateRangeMatches: true,
    });
    expect(playbyPointReadInput(request)).toBeNull();
    const scope = { root: "https://book.example.org/", widget: "https://greenfield.playbypoint.com/booking/select?whiteLabelHost=true&whiteLabelFacilityUuid=" + facilityUuid,
      date: expected.date };
    expect(playbyPointRouteAllowed({ url: `https://app.playbypoint.com/v1/${facilityUuid}/graphql`, method: "POST",
      type: "fetch", body: request, headers: { authorization: "copied-private-value" } }, scope)).toBe(false);
    expect(playbyPointRouteAllowed({ url: `https://app.playbypoint.com/v1/${facilityUuid}/graphql`, method: "POST",
      type: "fetch", body: request, headers: { authorization: "copied-private-value" } }, {...scope,golfControlBound:true})).toBe(false);
  });
  it.each(["mutation", "extra-input", "wrong-date", "invalid-json", "oversized"])("returns only closed diagnostics for %s", scenario => {
    const secret = "PRIVATE_STRING_DO_NOT_RETURN";
    const value = scenario === "mutation" ? body({}, `mutation ${secret} { privateData }`)
      : scenario === "extra-input" ? body({ userEmail: secret })
      : scenario === "wrong-date" ? body({ date: "2026-11-20", sport: secret })
      : scenario === "invalid-json" ? "{" + secret : secret.repeat(1000);
    const detail = playbyPointReadDiagnostic(value, { cookie: secret }, expected.date);
    expect(JSON.stringify(detail)).not.toContain(secret);
    expect(Object.values(detail).every(value => typeof value === "boolean" ||
      ["PUBLIC_OPTIONS", "PUBLIC_FACILITY", "OTHER", "UNKNOWN", "SIMULATOR", "GOLF", "ABSENT", "EMPTY", "DATED", "INTERVAL"].includes(value as string))).toBe(true);
    if (scenario === "mutation") expect(detail.fixedQuery).toBe(false);
    if (scenario === "extra-input") expect(detail.inputShape).toBe("OTHER");
    if (scenario === "wrong-date") expect(detail).toMatchObject({ sport: "OTHER", dateMatches: false });
  });
  it("permits only the public booking landing, venue entry and verified widget navigation", () => {
    const root = "https://book.example.org/";
    const widget = "https://greenfield.playbypoint.com/booking/select?whiteLabelHost=true&whiteLabelFacilityUuid=" + facilityUuid;
    const scope = { root, widget, date: expected.date };
    const allowed = (url: string) => playbyPointRouteAllowed({ url, method: "GET", type: "document", body: null, headers: {} }, scope);
    for (const url of [root, root + "book/example-venue", root + "book", widget]) expect(allowed(url)).toBe(true);
    for (const url of [root + "book/checkout", root + "book/session", root + "book/account", root + "book/confirm",
      root + "book/example-venue?customer=123", root + "book/example-venue#token", root + "users/sign_in",
      "https://user:private@book.example.org/book/example-venue", widget + "&session=private",
      "https://other.example.org/book/example-venue"]) expect(allowed(url)).toBe(false);
  });

  it("reads the exact public query and rejects mutations, added operations and unrelated inputs", () => {
    expect(playbyPointReadInput(body({ hourStart: 36000, hourEnd: 39600 }))).toMatchObject({ sport: "SIMULATOR", hourStart: 36000, hourEnd: 39600 });
    expect(playbyPointReadInput(body({}, PLAYBYPOINT_QUERY.replace("query ", "mutation ")))).toBeNull();
    expect(playbyPointReadInput(body({}, PLAYBYPOINT_QUERY + " query Another { users { id } }"))).toBeNull();
    expect(playbyPointReadInput(body({ courtId: "4642" }))).toBeNull();
    expect(playbyPointReadInput(body({ sport: "PADEL" }))).toBeNull();
    expect(playbyPointReadInput(body({ hourStart: 36000 }))).toBeNull();
  });
  it("admits only the exact GOLF alternative after a Golf control binding",()=>{
    expect(playbyPointReadInput(body({sport:"GOLF"}),true)?.sport).toBe("GOLF");
    expect(playbyPointReadInput(body({sport:"GOLF"}),false)).toBeNull();
    for(const bad of [body({sport:"PADEL"}),body({sport:"GOLF",courtId:"4642"}),
      body({sport:"GOLF"},PLAYBYPOINT_QUERY.replace("query ","mutation ")),
      body({sport:"GOLF"},PLAYBYPOINT_QUERY+" query Other { users { id } }"),body({sport:"GOLF",hourStart:36000})])
      expect(playbyPointReadInput(bad,true)).toBeNull();
  });
  it("requires simulator surfaces and bays under the exact selected GOLF sport",()=>{
    const value=options();value.bookingOptions.location.sports[0].value="GOLF";
    value.bookingOptions.location.surfaces[0].sport="GOLF";value.bookingOptions.location.surfaces[0].value="golf";
    value.bookingOptions.location.courts.options.forEach((resource,index)=>{resource.surface="golf";resource.name=`Golf Bay ${index+1}`;});
    expect(()=>playbyPointResourceSelection(value,expected)).toThrow("PLAYBYPOINT_SCOPE_UNVERIFIED");
    expect(()=>playbyPointResourceSelection(value,{...expected,sport:"GOLF"})).toThrow("PLAYBYPOINT_SIMULATOR_BAYS_UNVERIFIED");
    expect(playbyPointResourceSelection(value,{...expected,sport:"GOLF",simulatorBayCount:2})).toHaveLength(2);
    value.bookingOptions.location.courts.options[0].surface="tennis" as "simulator";
    expect(()=>playbyPointResourceSelection(value,{...expected,sport:"GOLF"})).toThrow("PLAYBYPOINT_SCOPE_UNVERIFIED");
    value.bookingOptions.location.courts.options[0].surface="golf";
    value.bookingOptions.location.surfaces[0].value="simulator";
    expect(()=>playbyPointResourceSelection(value,{...expected,sport:"GOLF"})).toThrow("PLAYBYPOINT_SCOPE_UNVERIFIED");
  });
  it("uses exact whole-hour labels across noon and rejects half-hour guesses",()=>{
    expect(playbyPointHourLabel(36000,39600)).toBe("10-11 AM");
    expect(playbyPointHourLabel(39600,43200)).toBe("11-12 PM");
    expect(()=>playbyPointHourLabel(37800,41400)).toThrow("PLAYBYPOINT_TIME_LABEL_UNVERIFIED");
  });
  it("binds every numbered Golf Bay to the official count and rejects mixed resources or changed identities",()=>{
    const value=options();value.bookingOptions.location.sports=[{value:"GOLF",text:"Golf",available:true}];
    value.bookingOptions.location.surfaces=[{value:"golf",text:"Golf",sport:"GOLF",available:true}];
    value.bookingOptions.location.courts.options.forEach((resource,index)=>{resource.surface="golf";resource.name=`Golf Bay ${index+1}`;});
    const context={...expected,sport:"GOLF" as const,simulatorBayCount:2};
    const boundResources=playbyPointResourceSelection(value,context);
    const interval=structuredClone(value);interval.bookingOptions.location.courts.options.pop();
    expect(playbyPointResourceSelection(interval,{...context,boundResources})).toHaveLength(1);
    interval.bookingOptions.location.courts.options=[];
    expect(playbyPointResourceSelection(interval,{...context,boundResources})).toEqual([]);
    for(const scenario of ["count","generic","mixed","duplicate-name","renumbered","new-id"]){
      const current=structuredClone(value);
      if(scenario==="generic")current.bookingOptions.location.courts.options[0].name="Golf Course";
      if(scenario==="mixed")current.bookingOptions.location.courts.options[0].surface="simulator";
      if(scenario==="duplicate-name")current.bookingOptions.location.courts.options[0].name="Golf Bay 2";
      if(scenario==="renumbered")current.bookingOptions.location.courts.options[0].name="Golf Bay 3";
      if(scenario==="new-id")current.bookingOptions.location.courts.options[0].id="999";
      expect(()=>playbyPointResourceSelection(current,{...context,simulatorBayCount:scenario==="count"?3:2,
        ...(scenario==="new-id"?{boundResources}:{})})).toThrow();
    }
  });
  it("keeps every available bay for the exact one-hour interval", () => {
    expect(playbyPointResourceSelection(options(), expected).map(resource => resource.id)).toEqual(["4642", "4643"]);
    const oneBay = options();
    oneBay.bookingOptions.location.courts.options.pop();
    expect(playbyPointResourceSelection(oneBay, expected).map(resource => resource.id)).toEqual(["4642"]);
  });
  it("never combines separate half-hour openings into a full-hour match", () => {
    const result = options();
    result.bookingOptions.schedule.startOptions = [{ hourStart: 36000, hourEnds: [37800] }, { hourStart: 37800, hourEnds: [39600] }];
    expect(() => playbyPointResourceSelection(result, expected)).toThrow("PLAYBYPOINT_DURATION_UNVERIFIED");
  });
  it.each(["facility", "date", "timeZone", "sport", "conflict", "duplicate"] as const)("rejects a changed %s before extracting any bay", field => {
    const value = options();
    if (field === "facility") value.id = "999";
    if (field === "date") value.bookingOptions.schedule.date = "2026-11-20";
    if (field === "timeZone") value.bookingOptions.timeZone = "America/Chicago";
    if (field === "sport") value.bookingOptions.location.surfaces[0].sport = "PADEL";
    if (field === "conflict") value.bookingOptions.selection.conflictingFields = ["hourEnd"];
    if (field === "duplicate") value.bookingOptions.location.courts.options.push(value.bookingOptions.location.courts.options[0]);
    expect(() => playbyPointResourceSelection(value, expected)).toThrow("PLAYBYPOINT_SCOPE_UNVERIFIED");
  });
  it("binds the widget to its one public facility and rejects additional query parameters", () => {
    const widget = "https://greenfield.playbypoint.com/booking/select?whiteLabelHost=true&whiteLabelFacilityUuid=" + facilityUuid;
    expect(parsePlaybyPointWidget(widget)?.facilityUuid).toBe(facilityUuid);
    expect(parsePlaybyPointWidget(widget + "&token=private")).toBeNull();
    expect(parsePlaybyPointWidget(widget.replace("greenfield.playbypoint.com", "other.example.org"))).toBeNull();
  });
  it("denies account calls, reservations, unrelated GraphQL and copied credentials", () => {
    const scope = { root: "https://book.sports.haus/", widget: "https://greenfield.playbypoint.com/booking/select?whiteLabelHost=true&whiteLabelFacilityUuid=" + facilityUuid,
      date: expected.date };
    const request = { url: "https://app.playbypoint.com/v1/" + facilityUuid + "/graphql", method: "POST", type: "fetch",
      body: body(), headers: { authorization: "Basic copied-credential", fooly: "cooly" } };
    expect(playbyPointRouteAllowed(request, scope)).toBe(false);
    expect(playbyPointRouteAllowed({ ...request, body: body({}, "mutation Reserve { reserveCourt { id } }") }, scope)).toBe(false);
    expect(playbyPointRouteAllowed({ ...request, url: "https://book.sports.haus/users/sign_in", method: "GET", type: "document", body: null, headers: {} }, scope)).toBe(false);
  });
});
