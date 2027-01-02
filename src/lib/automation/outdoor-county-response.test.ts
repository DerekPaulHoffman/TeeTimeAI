import { beforeEach, expect, it, vi } from "vitest";
import { checkOutdoorSource, countyCoursePage, countyPortalSweep } from "./outdoor-followup";
import { countySites } from "./outdoor-county-sites";
import { sourceObservation } from "./outdoor-source-evidence";

// Keep the real source reader and error handling. Only replace the transport.
const { request } = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("./address-pinned-public-fetch", async (original) => ({
  ...await original<typeof import("./address-pinned-public-fetch")>(),
  createAddressPinnedPublicFetchTransport: () => request,
}));

const course = {
  name: "Liberty Lake Golf Course",
  address: "24403 E Sprague Ave, Liberty Lake, WA 99019, USA",
  website: "http://www.spokanecounty.org/1210/Liberty-Lake",
};
const page = countyCoursePage(course)!;
const portal = "https://spokanecounty.szenconnect.com/";
const observe = vi.fn();
const unavailable = vi.fn();
const check = () => checkOutdoorSource(course, async () => false, { observe, unavailable });
beforeEach(() => { request.mockReset(); observe.mockClear(); unavailable.mockClear(); });

it("reads the shared portal once, retaining only the refusal for each named course", async()=>{
  let now=Date.now();
  const countyRead=countyPortalSweep(undefined,()=>now);
  for(const [i,site] of countySites.entries()) {
    request.mockResolvedValueOnce(new Response(null,{status:403}));
    if(!i)request.mockResolvedValueOnce(new Response(null,{status:404}));
    const c={...site,website:site.page};
    expect(countyCoursePage({...c,website:site.former})).toBe(site.page);
    expect(countyCoursePage({...c,address:countySites[(i+1)%3].address})).toBeNull();
    expect(await checkOutdoorSource(c,async()=>false,{countyRead,observe})).toBe("COUNTY_PAGE_DENIED");
    const evidence=observe.mock.calls[i][0];
    expect(evidence.page).toBe(site.page);
    const entry={id:"course",name:c.name,updatedAt:new Date(now-5000),incidentId:"case",cycle:2,revision:1};
    expect(sourceObservation(entry,evidence,now,now+3600000,"a".repeat(40))).not.toBeNull();
    expect(sourceObservation({...entry,name:countySites[(i+1)%3].name},evidence,now,now+3600000,"a".repeat(40))).toBeNull();
  }
  expect(request.mock.calls.map(([url])=>url)).toEqual([countySites[0].page,portal,countySites[1].page,countySites[2].page]);
  now+=30000;
  request.mockResolvedValueOnce(new Response(null,{status:403}));
  expect(await countyRead()).toBe(403);
  expect(request).toHaveBeenCalledTimes(5);
});

it.each([false, true])("preserves an exact county 403 without using its body (challenge %s)", async challenge => {
  const headers = new Headers({ "content-type": "text/html" });
  if (challenge) headers.set("cf-mitigated", "challenge");
  request.mockResolvedValueOnce(new Response(
    '<h1>Liberty Lake Golf Course</h1><a href="https://unverified.example/tee-times">Book Tee Times</a>',
    { status: 403, headers },
  )).mockResolvedValueOnce(new Response(null, { status: 404 }));
  expect(await check()).toBe("COUNTY_PAGE_DENIED");
  expect(request.mock.calls.map(([url]) => url)).toEqual([page, portal]);
  expect(observe).toHaveBeenCalledExactlyOnceWith({
    kind: "countyProbe", page, pageStatus: 403, url: portal, httpStatus: 404, reason: "COUNTY_PAGE_DENIED",
  });
});

it("does not attribute a redirected challenge to the course page", async () => {
  request.mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: "/other" } }))
    .mockResolvedValueOnce(new Response(null, { status: 403, headers: { "cf-mitigated": "challenge" } }));
  expect(await check()).toBe("SOURCE_UNAVAILABLE");
  expect(request).toHaveBeenCalledTimes(2);
  expect(unavailable).toHaveBeenCalledExactlyOnceWith("county-destination");
  expect(observe).not.toHaveBeenCalled();
});

it("keeps page failures and portal timeouts separate without recording an access denial", async () => {
  request.mockRejectedValueOnce(new Error("network"));
  expect(await check()).toBe("SOURCE_UNAVAILABLE");
  expect(unavailable).toHaveBeenCalledExactlyOnceWith("county-page");
  unavailable.mockClear();
  request.mockResolvedValueOnce(new Response(null, { status: 403 }))
    .mockRejectedValueOnce(new DOMException("timeout", "TimeoutError"));
  expect(await check()).toBe("COUNTY_PORTAL_UNAVAILABLE");
  expect(unavailable).toHaveBeenCalledExactlyOnceWith("county-portal");
  expect(observe).not.toHaveBeenCalled();
});

const named = '<h1>Liberty Lake Golf Course</h1><a href="' + portal + '">Book Tee Times</a>';

it.each([
  ["header challenge", "<h1>Spokane County Golf</h1>", { "cf-mitigated": "challenge" }],
  ["security check", "<title>Just a moment...</title><p>Checking your browser</p>", {}],
  ["verification", "<h1>Verify that you are human</h1>", {}],
  ["soft 404", "<title>Spokane County Golf</title><h1>404 - Page not found</h1>", {}],
  ["access notice", "<p>Access denied</p>", {}],
  ["service error", "<h1>Service temporarily unavailable</h1>", {}],
  ["empty page", "", {}],
  ["unsupported type", '{"error":"failed"}', { "content-type": "application/json" }],
] as const)("never treats a 200 %s as a reopened portal or a fresh 404", async (_, body, headers) => {
  for (const denied of [true, false]) {
    request.mockResolvedValueOnce(denied ? new Response(null, { status: 403 }) : new Response(named))
      .mockResolvedValueOnce(new Response(body, { headers }));
    expect(await check()).toBe(denied ? "COUNTY_PAGE_DENIED" : "COUNTY_PORTAL_UNAVAILABLE");
  }
  expect(request.mock.calls.map(([url]) => url)).toEqual([page, portal, page, portal]);
  expect(observe).not.toHaveBeenCalled();
});

it("skips marked challenges and oversized responses without consuming their bodies", async () => {
  const rejected: HeadersInit[] = [{ "cf-mitigated": "challenge" }, { "content-length": "1500001" }];
  for (const headers of rejected) {
    const reply = new Response("Spokane County Golf", { headers });
    const read = vi.spyOn(reply.body!, "getReader");
    const cancel = vi.spyOn(reply.body!, "cancel");
    request.mockResolvedValueOnce(new Response(null, { status: 403 })).mockResolvedValueOnce(reply);
    expect(await check()).toBe("COUNTY_PAGE_DENIED");
    expect(read).not.toHaveBeenCalled();
    expect(cancel).toHaveBeenCalledOnce();
  }
  expect(observe).not.toHaveBeenCalled();
});

it("checks new controls on a reachable portal only after the venue still links there",async()=>{
  const countyRead=countyPortalSweep();
  const html='<h1>Liberty Lake</h1><a href="https://bookateetime.teequest.com/course/42">Book a Tee Time</a>';
  request.mockResolvedValueOnce(new Response(null,{status:403}))
    .mockResolvedValueOnce(new Response(html,{headers:{"content-type":"text/html"}}))
    .mockResolvedValueOnce(new Response(named));
  expect(await checkOutdoorSource(course,async()=>false,{countyRead,observe})).toBe("COUNTY_PAGE_DENIED");
  expect(await checkOutdoorSource(course,async()=>false,{countyRead,observe})).toBe("CHECK_NEW_BOOKING_LINK");
  expect(request.mock.calls.map(([url])=>url)).toEqual([page,portal,page]);
  expect(observe).not.toHaveBeenCalled();
});

it("keeps a genuine portal response actionable without granting either course a calendar", async () => {
  request.mockResolvedValueOnce(new Response(named)).mockResolvedValueOnce(new Response(
    "<title>Spokane County Golf</title><h1>Book a tee time</h1><p>No tee times available today.</p>",
  ));
  expect(await check()).toBe("VERIFY_REOPENED_COUNTY_PORTAL");
  expect(observe).toHaveBeenCalledExactlyOnceWith({
    kind: "reachablePortal", reason: "VERIFY_REOPENED_COUNTY_PORTAL", url: portal, httpStatus: 200,
  });
  expect(request.mock.calls.map(([url]) => url)).toEqual([page, portal]);
});
