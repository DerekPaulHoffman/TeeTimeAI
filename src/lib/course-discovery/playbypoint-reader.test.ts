import type { Browser } from "@playwright/test";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/automation/address-pinned-public-fetch", () => ({
  createAddressPinnedPublicFetchTransport: () => async () => new Response('<p>7 championship pickleball courts and 2 TrackMan simulator bays.</p><a href="https://book.example.org/">Book a simulator</a>',
    { headers: { "content-type": "text/html" } }),
  resolvePinnedPublicAddress: vi.fn(async () => {}),
}));
vi.mock("./native-public-browser", () => ({ createNativePublicBrowserProxy: async () => ({
  server: "mock-proxy", allowHostConnections: vi.fn(), close: vi.fn(async () => {}),
}) }));
vi.mock("./playbypoint-public", async importOriginal => {
  const actual = await importOriginal<typeof import("./playbypoint-public")>();
  const { createHash } = await import("node:crypto");
  return { ...actual, playbyPointClientHash: (url: string) => url === actual.PLAYBYPOINT_CLIENT_URL
    ? createHash("sha256").update("fixture-client").digest("hex") : null,
    playbyPointPublicHeader:(headers:Record<string,string>)=>headers.authorization==="fixture-public" && headers.fooly==="cooly" || actual.playbyPointPublicHeader(headers) };
});
import { isPlaybyPointCandidate,playbyPointOfficialSimulatorBayCount,playbyPointStreetAddress, readPlaybyPoint } from "./playbypoint-reader";
import { PLAYBYPOINT_CLIENT_URL, PLAYBYPOINT_QUERY } from "./playbypoint-public";

function fixture(label: string, hourly = false, identity?: {
  headings: { level: number; text: string; hidden?: boolean }[]; paragraphAddress?: string;
  blockedQuery?: string;
}, behavior:{sport?:"SIMULATOR"|"GOLF"; availableBays?:boolean; hiddenSport?:boolean; disabledSport?:boolean; multipleSports?:boolean; requestSport?:"GOLF";
  requestChange?:"date"|"range"|"endpoint"|"query"|"input"; courtSurface?:string; changedClient?:boolean}={}) {
  const root = "https://book.example.org/", facilityUuid = "13bb78da-12d1-6280-3b0e-0234297bb93d";
  const widget = `https://greenfield.playbypoint.com/booking/select?whiteLabelHost=true&whiteLabelFacilityUuid=${facilityUuid}`;
  const source = { officialUrl: "https://example.org/golf-simulator", bookingUrl: root, venueName: "Example Golf",
    venueAddress: "10 Main St, Example, CT 06066, USA", timeZone: "America/New_York" };
  const input = { date: "2035-01-02", startTime: "10:00", endTime: "11:00", players: 1,
    durationMinutes: 60, timeZone: source.timeZone };
  const clicked: string[] = [], frame = {}, requests: string[] = [];
  let current = root, routeHandler: (route: unknown) => Promise<void>, responseNumber = 0;
  const options = (interval: boolean) => ({ data: { whiteLabelFacility: { id: "463", bookingOptions: {
    timeZone: source.timeZone, schedule: { dateFrom: input.date, dateTo: input.date, openDates: [input.date],
      date: input.date, suggestedDate: input.date, maximumDuration: 21600,
      startOptions: [{ hourStart: 36000, hourEnds: [39600] }] },
    location: { sports: [{ value: behavior.sport??"SIMULATOR", text: label, available: true }],
      surfaces: [{ value: behavior.sport==="GOLF"?"golf":"simulator", text: label, sport: behavior.sport??"SIMULATOR", available: true }],
      courts: { mode: "MANUAL", options: interval && !behavior.availableBays ? [] : behavior.sport==="GOLF"?
        [{id:"4642",name:"Golf Bay 1",surface:behavior.courtSurface??"golf"},...(!interval?[{id:"4643",name:"Golf Bay 2",surface:"golf"}]:[])]:
        [{ id: "4642", name: "Golf Bay", surface: behavior.courtSurface??"simulator" }], candidateCourtId: null } },
    selection: { status: "INCOMPLETE", conflictingFields: [] },
  } } } });
  const page = {
    mainFrame: () => frame, url: () => current,
    goto: vi.fn(async (url: string) => {
      current = url;
      if (url === root) {
        const response = { status: () => 200, body: async () => Buffer.from(behavior.changedClient?"different":"fixture-client"), finished: async () => {} };
        await routeHandler({ request: () => ({ url: () => PLAYBYPOINT_CLIENT_URL, method: () => "GET", resourceType: () => "script",
          allHeaders: async () => ({}), postData: () => null, response: async () => response }), continue: async () => {}, abort: async () => {} });
      }
      return { status: () => 200 };
    }),
    getByRole: (_role: string, selector: { name: string | RegExp }) => ({
      waitFor: async () => {if(selector.name instanceof RegExp && !selector.name.test(label))throw Error("unmatched public sport");},
      count:async()=>behavior.multipleSports?2:1,isVisible:async()=>!behavior.hiddenSport,isEnabled:async()=>!behavior.disabledSport,
      innerText: async () => selector.name instanceof RegExp?label:source.venueName,
      getAttribute: async () => "/book/example-venue",
      click: async () => {
        if (selector.name instanceof RegExp && !selector.name.test(label)) throw Error("unmatched public sport");
        clicked.push(selector.name instanceof RegExp ? label : selector.name);
        if (selector.name === "Book Now") current = root + "book";
      },
    }),
    locator: (selector: string) => ({ allTextContents: async () => [identity?.paragraphAddress ?? source.venueAddress], waitFor: async () => {},
      getAttribute: async () => selector.startsWith("iframe") ? widget : null,
      filter: ({ hasText }: { hasText: RegExp }) => {
        if (selector !== "h1:visible, h2:visible") throw Error("unexpected identity selector");
        const headings = identity?.headings ?? [{ level: 1, text: source.venueName }];
        const matches = headings.filter(heading => !heading.hidden && [1, 2].includes(heading.level) && hasText.test(heading.text));
        return { waitFor: async () => { if (matches.length !== 1) throw Object.assign(Error("unverified heading"), { name: "TimeoutError" }); },
          innerText: async () => matches[0].text };
      },
    }),
    waitForResponse: async (predicate: (response: unknown) => boolean) => {
      if (identity?.blockedQuery) {
        for (let attempt = 0; attempt < 3; attempt++) await routeHandler({ request: () => ({
          url: () => `https://app.playbypoint.com/v1/${facilityUuid}/graphql`, method: () => "POST", resourceType: () => "fetch",
          allHeaders: async () => ({ authorization: "PRIVATE_HEADER_DO_NOT_RETURN" }), postData: () => identity.blockedQuery,
        }), continue: async () => { throw Error("denied request must not run"); }, abort: async () => {} });
        throw Object.assign(Error("https://PRIVATE_URL_WITH_USER_DATA/?token=PRIVATE"), { name: "TimeoutError" });
      }
      const interval = hourly && responseNumber++ === 1;
      const body = JSON.stringify({ operationName: "GetPublicBookingOptions", query: behavior.requestChange==="query"?PLAYBYPOINT_QUERY.replace("query ","mutation "):PLAYBYPOINT_QUERY,
        variables: { input: { dateFrom: behavior.requestChange==="range"?"2035-01-03":input.date, dateTo: input.date,
          date: behavior.requestChange==="date"?"2035-01-03":input.date, sport: behavior.requestSport??behavior.sport??"SIMULATOR",
          ...(behavior.requestChange==="input"?{courtId:"4642"}:{}),
          ...(interval ? { hourStart: 36000, hourEnd: 39600 } : {}) } } });
      requests.push(body);
      const response = { url: () => `https://app.playbypoint.com/v1/${behavior.requestChange==="endpoint"?"00000000-0000-0000-0000-000000000000":facilityUuid}/graphql`, status: () => 200,
        request: () => ({ method: () => "POST", frame: () => frame, postData: () => body }),
        headers: () => ({ "content-type": "application/json" }), body: async () => Buffer.from(JSON.stringify(options(interval))),finished:async()=>{} };
      let admitted=false;
      await routeHandler({request:()=>({url:response.url,method:()=>"POST",resourceType:()=>"fetch",
        allHeaders:async()=>({authorization:"fixture-public",fooly:"cooly"}),postData:()=>body,response:async()=>response}),
        continue:async()=>{admitted=true;},abort:async()=>{}});
      if(!admitted)throw Error("unbound public request");
      if (!predicate(response)) throw Error("unexpected public response");
      return response;
    },
  };
  const close = vi.fn(async () => {});
  const browser = { close, newContext: async () => ({ routeWebSocket: async () => {}, newPage: async () => page,
    route: async (_pattern: string, handler: typeof routeHandler) => { routeHandler = handler; } }) };
  const deps = { localCapabilities: ["LOCAL_CHROME"] as const,
    launchBrowser: async () => browser as unknown as Browser,
    requestLease: async <T>(_family: string, work: () => Promise<T>) => ({ acquired: true as const, value: await work() }) };
  return { source, input, deps, clicked, close, requests };
}

describe("fixed PlayByPoint public reader", () => {
  it("reads the canonical same-origin dedicated simulator page and its complete bay-count witness",async()=>{
    const f=fixture("Golf",true,undefined,{sport:"GOLF",availableBays:true});
    f.source.officialUrl="https://example.org/";f.source.bookingUrl="https://example.org/golf-simulator";
    expect(isPlaybyPointCandidate(f.source)).toBe(true);
    const result=await readPlaybyPoint(f.source,f.input,{...f.deps,toInstant:value=>new Date(String(value)+"Z")});
    expect(result.metadata.resources).toHaveLength(2);expect(result.slots).toHaveLength(1);
    expect(f.clicked).toContain("10-11 AM");
    for(const bookingUrl of ["http://example.org/golf-simulator","https://other.org/golf-simulator",
      "https://example.org/golf-simulator?session=private","https://example.org/golf-simulator#private","https://example.org/golf"])
      expect(isPlaybyPointCandidate({...f.source,bookingUrl})).toBe(false);
  });
  it("requires an explicit public simulator count and directly labeled simulator link",()=>{
    const page="https://example.org/golf-simulator",root="https://book.example.org/";
    const text='<p>7 championship pickleball courts and 2 TrackMan simulator bays.</p>';
    const link=`<a href="${root}">Book a simulator</a>`;
    expect(playbyPointOfficialSimulatorBayCount(text+link,page,root)).toBe(2);
    for(const html of [text,link,text+link.replace("Book a simulator","Book golf"),
      text.replace("2 TrackMan simulator bays","2 golf bays")+link,
      '<div hidden>'+text+'</div>'+link,text+'<p>3 simulator bays</p>'+link,
      text+link.replace(root,"https://other.org/")])expect(playbyPointOfficialSimulatorBayCount(html,page,root)).toBeNull();
    expect(playbyPointOfficialSimulatorBayCount(text+link,"https://example.org/",root)).toBeNull();
  });
  it("reports a changed client separately and stops before requesting golf times",async()=>{
    const f=fixture("Golf",true,undefined,{sport:"GOLF",availableBays:true,changedClient:true});
    await expect(readPlaybyPoint(f.source,f.input,f.deps)).rejects.toThrow("PLAYBYPOINT_CLIENT_UNVERIFIED");
    expect(f.requests).toHaveLength(0);
    expect(f.close).toHaveBeenCalledOnce();
  });
  it("binds a visible Golf control to GOLF options and exact full-hour simulator bays",async()=>{
    const f=fixture("Golf",true,undefined,{sport:"GOLF",availableBays:true});
    const result=await readPlaybyPoint(f.source,f.input,{...f.deps,toInstant:value=>new Date(String(value)+"Z")});
    expect(result.slots).toHaveLength(1);expect(result.slots[0]).toMatchObject({resourceId:"4642",availableSpots:1});
    expect(f.requests.every(body=>JSON.parse(body).variables.input.sport==="GOLF")).toBe(true);
    expect(f.requests).toHaveLength(3);expect(f.close).toHaveBeenCalledOnce();
  });
  it.each(["hiddenSport","disabledSport","multipleSports"] as const)("does not bind GOLF through an unverified control: %s",async field=>{
    const f=fixture("Golf",false,undefined,{sport:"GOLF",[field]:true});
    await expect(readPlaybyPoint(f.source,f.input,f.deps)).rejects.toThrow("PLAYBYPOINT_SPORT_CONTROL_UNVERIFIED");
    expect(f.clicked).not.toContain("Golf");expect(f.close).toHaveBeenCalledOnce();
  });
  it("rejects GOLF requests when the observed control is Simulator",async()=>{
    const f=fixture("Simulator",false,undefined,{requestSport:"GOLF"});
    await expect(readPlaybyPoint(f.source,f.input,f.deps)).rejects.toThrow("PLAYBYPOINT_SIMULATOR_RESPONSE_FAILED");
    expect(f.close).toHaveBeenCalledOnce();
  });
  it.each(["date","range","endpoint","query","input"] as const)("keeps %s request guards after a Golf binding",async requestChange=>{
    const f=fixture("Golf",false,undefined,{sport:"GOLF",requestChange});
    await expect(readPlaybyPoint(f.source,f.input,f.deps)).rejects.toThrow("PLAYBYPOINT_SIMULATOR_RESPONSE_FAILED");
    expect(f.close).toHaveBeenCalledOnce();
  });
  it("returns only closed response mismatch facts and leaves non-simulator courts unverified",async()=>{
    const f=fixture("Golf",false,undefined,{sport:"GOLF",courtSurface:"PRIVATE_SURFACE"});
    const error=await readPlaybyPoint(f.source,f.input,f.deps).catch(error=>error);
    expect(error.message).toBe("PLAYBYPOINT_RESPONSE_SHAPE_UNVERIFIED");
    expect(error.details.response).toMatchObject({schemaMatches:false,courtMode:"MANUAL",sports:["GOLF"],courtSurfaces:["OTHER","GOLF"]});
    expect(JSON.stringify(error.details)).not.toMatch(/PRIVATE_SURFACE|Golf Bay|4642|2035-01-02|https/u);
    expect(f.close).toHaveBeenCalledOnce();
  });
  it("reports the bounded public request boundary without raw URLs, headers or private browser errors", async () => {
    const request = JSON.stringify({ operationName: "GetPublicBookingOptions", query: PLAYBYPOINT_QUERY,
      variables: { input: { dateFrom: "2035-01-02", dateTo: "2035-01-02", date: "2035-01-02", sport: "GOLF" } } });
    const f = fixture("Golf", false, { headings: [{ level: 1, text: "Example Golf" }], blockedQuery: request });
    const error = await readPlaybyPoint(f.source, f.input, f.deps).catch(error => error);
    expect(error.message).toBe("PLAYBYPOINT_SIMULATOR_RESPONSE_TIMEOUT");
    expect(error.details).toMatchObject({ verifiedClient: true, phase: "SIMULATOR_RESPONSE", errorKind: "TIMEOUT",
      denied: ["GRAPHQL", "GRAPHQL", "GRAPHQL"], graphql: Array(3).fill({ parsed: true, fixedQuery: true,
        publicHeaders: false, endpointMatches: true, operation: "PUBLIC_OPTIONS", sport: "GOLF", inputShape: "DATED",
        envelopeMatches: true, dateMatches: true, dateRangeMatches: true }) });
    const safe = JSON.stringify(error.details);
    for (const privateValue of ["https:", "PRIVATE_", "Example Golf", "2035-01-02", "13bb78da"])
      expect(safe).not.toContain(privateValue);
    expect(f.close).toHaveBeenCalledOnce();
  });
  it("preserves a single house-number suffix while verifying the complete public address", async () => {
    const canonical = "10a Pitkin Rd, Vernon, CT 06066, USA";
    expect(playbyPointStreetAddress(canonical)).toMatchObject({ number: "10", numberSuffix: "a", street: "pitkin",
      locality: "vernon", region: "CT", postalCode: "06066" });
    expect(playbyPointStreetAddress("10A Pitkin Road, Vernon, CT 06066, USA")).toEqual(playbyPointStreetAddress(canonical));
    const f = fixture("Golf", false, { headings: [{ level: 2, text: "Example Golf" }], paragraphAddress: canonical });
    f.source.venueAddress = canonical;
    expect((await readPlaybyPoint(f.source, f.input, f.deps)).slots).toEqual([]);
    expect(f.clicked).toContain("Book Now");
  });
  it.each(["10 Pitkin Rd, Vernon, CT 06066, USA", "10b Pitkin Rd, Vernon, CT 06066, USA",
    "11a Pitkin Rd, Vernon, CT 06066, USA", "10a Other Rd, Vernon, CT 06066, USA",
    "10a Pitkin Rd, Other, CT 06066, USA", "10a Pitkin Rd, Vernon, MA 06066, USA",
    "10a Pitkin Rd, Vernon, CT 06067, USA", "10a Pitkin Rd Unit 2, Vernon, CT 06066, USA"])
    ("does not discard a suffix or another full-address component: %s", async paragraphAddress => {
      const canonical = "10a Pitkin Rd, Vernon, CT 06066, USA";
      expect(playbyPointStreetAddress(paragraphAddress)).not.toEqual(playbyPointStreetAddress(canonical));
      const f = fixture("Golf", false, { headings: [{ level: 2, text: "Example Golf" }], paragraphAddress });
      f.source.venueAddress = canonical;
      await expect(readPlaybyPoint(f.source, f.input, f.deps)).rejects.toThrow("PLAYBYPOINT_IDENTITY_UNVERIFIED");
      expect(f.clicked).not.toContain("Book Now");
    });
  it.each(["10aa Pitkin Rd, Vernon, CT 06066, USA", "10-a Pitkin Rd, Vernon, CT 06066, USA",
    "10aPitkin Rd, Vernon, CT 06066, USA", "10a Pitkin Rd, Vernon, CT", "10a Pitkin Rd, Vernon, CT 06066, Canada",
    "10a Pitkin Rd, Vernon, CT 06066, USA\nprivate"])("rejects malformed or incomplete suffixed address %s", value => {
      expect(playbyPointStreetAddress(value)).toBeUndefined();
    });
  it("verifies an exact visible h2 when the public page-builder leaves h1 blank", async () => {
    const f = fixture("Golf", false, { headings: [{ level: 1, text: "" }, { level: 2, text: "Example Golf" }] });
    expect((await readPlaybyPoint(f.source, f.input, f.deps)).metadata.resources).toEqual([{ id: "4642", name: "Golf Bay" }]);
    expect(f.clicked).toContain("Book Now");
  });
  it.each(["partial-name", "hidden", "unrelated-level", "ambiguous", "wrong-address"])("retains independent venue identity checks for %s", async scenario => {
    const headings = [{ level: 1, text: "" }, { level: 2, text: "Example Golf", hidden: false }];
    if (scenario === "partial-name") headings[1].text = "Example Golf Lessons";
    if (scenario === "hidden") headings[1].hidden = true;
    if (scenario === "unrelated-level") headings[1].level = 3;
    if (scenario === "ambiguous") headings.push({ level: 1, text: "Example Golf", hidden: false });
    const f = fixture("Golf", false, { headings,
      ...(scenario === "wrong-address" ? { paragraphAddress: "99 Other St, Elsewhere, CT 06111, USA" } : {}) });
    await expect(readPlaybyPoint(f.source, f.input, f.deps)).rejects.toThrow(scenario === "wrong-address"
      ? "PLAYBYPOINT_IDENTITY_UNVERIFIED" : "PLAYBYPOINT_IDENTITY_TIMEOUT");
    expect(f.clicked).not.toContain("Book Now");
    expect(f.close).toHaveBeenCalledOnce();
  });
  it.each(["Simulator", "Golf"])("inspects the %s public control and returns no slots from reservation-time filters", async label => {
    const f = fixture(label);
    const result = await readPlaybyPoint(f.source, f.input, f.deps);
    expect(result.metadata.resources).toEqual([{ id: "4642", name: "Golf Bay" }]);
    expect(result.slots).toEqual([]);
    expect(f.clicked).toContain(label);
    expect(f.clicked).not.toContain("10-11 AM");
    expect(f.close).toHaveBeenCalledOnce();
  });
  it("does not emit a full-hour slot when interval-specific evidence has no eligible bay", async () => {
    const f = fixture("Golf", true);
    const result = await readPlaybyPoint(f.source, f.input, { ...f.deps,
      toInstant: (value: unknown) => new Date(String(value) + "Z") });
    expect(f.clicked).toEqual(expect.arrayContaining(["Golf", "10-11 AM"]));
    expect(f.requests.some(body => JSON.parse(body).variables.input.hourEnd === 39600)).toBe(true);
    expect(result.slots).toEqual([]);
    expect(f.close).toHaveBeenCalledOnce();
  });
  it.each(["Golf lessons", "Book Golf", "Pickleball"])("does not broaden the public sport selector to %s", async label => {
    const f = fixture(label);
    await expect(readPlaybyPoint(f.source, f.input, f.deps)).rejects.toThrow("PLAYBYPOINT_SIMULATOR_CONTROL_FAILED");
    expect(f.close).toHaveBeenCalledOnce();
  });
});
