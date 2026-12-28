import { beforeEach, expect, it, vi } from "vitest";
import { checkOutdoorSource, countyCoursePage } from "./outdoor-followup";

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
