import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OfficialIdentityPage } from "@/lib/course-discovery/teeitup-official-identity";
import { registerFreshNativeOfficialIdentityPage, noteNativeOfficialIdentityPageCleanup } from "@/lib/course-discovery/native-official-page-attestation";
const mocks = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock("@/lib/course-discovery/native-official-page-reader", () => ({ readNativeOfficialIdentityPage: mocks.read }));
import { isXGolfSource, verifyXGolfSource } from "./xgolf-source";

const officialUrl = "https://playxgolf.com/locations/burlington/", entryUrl = "https://indoorgolfburlington.as.me/";
const offering = () => ({ bookingUrl: "http://www.xgolfburlington.com/", course: { name: "X-Golf Burlington",
  address: "10 Wall St C, Burlington, MA 01803, USA", phone: "(781) 555-0123",
  website: "http://www.xgolfburlington.com/", timeZone: "America/New_York" } });
function page(): OfficialIdentityPage {
  const address = "10 Wall Street, Suite C, Burlington, Massachusetts 01803, Map & Directions";
  return { url: officialUrl, browserTransport: "NATIVE_CHROME",
    html: `<h1>X-Golf Burlington</h1><p>${address}</p><a href="tel:+17815550123">(781) 555-0123</a><iframe src="${entryUrl}"></iframe>`,
    visibleEvidence: { title: "X-Golf Burlington", headings: ["X-Golf Burlington"], linkUrls: [], addressTexts: [address, address],
      phoneTexts: ["(781) 555-0123"], phoneTextsOmitted: false,
      delegatedFrameSources: { omitted: false, rows: [{ src: entryUrl, visible: true, srcdoc: false, inForm: false }] } } };
}
function capture(value: OfficialIdentityPage, options: { cleanup?: boolean; clone?: boolean; stale?: boolean } = {}) {
  mocks.read.mockImplementation(async (_source, url, deadline) => {
    registerFreshNativeOfficialIdentityPage(value, url, deadline);
    noteNativeOfficialIdentityPageCleanup(value, url, "BEFORE");
    noteNativeOfficialIdentityPageCleanup(value, url, "AFTER", options.cleanup !== false);
    if (options.stale) vi.advanceTimersByTime(31_000);
    return options.clone ? structuredClone(value) : value;
  });
}
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date("2030-01-01T00:00:00Z")); mocks.read.mockReset(); });
afterEach(() => vi.useRealTimers());

describe("restricted X-Golf native identity source", () => {
  it("accepts the exact li/div address and one provider iframe beside unrelated public media", async () => {
    const p = page();
    p.html = p.html.replace(/<p>(.*?)<\/p>/u, '<li><div>10 Wall Street , Suite C , Burlington, Massachusetts 01803 , Map &amp; Directions</div></li>');
    for (const src of ["https://www.youtube.com/embed/Hpl79EYFDWA?si=example", "about:blank", "about:blank"]) {
      p.html += `<iframe src="${src}"></iframe>`;
      p.visibleEvidence!.delegatedFrameSources!.rows.push({ src, visible: true, srcdoc: false, inForm: false });
    }
    capture(p);
    expect(await verifyXGolfSource(offering())).toMatchObject({ officialUrl, entryUrl });
  });
  it.each([false,true])("only ignores a hidden contact badge, never a visible challenge (%s)",async visible=>{
    const p=page(),src="https://www.google.com/recaptcha/api2/anchor?size=invisible";
    p.visibleEvidence!.delegatedFrameSources!.rows.push({src,visible,srcdoc:false,inForm:false});
    p.html+='<iframe src="'+src+'"></iframe>';capture(p);
    if(visible) await expect(verifyXGolfSource(offering())).rejects.toThrow();
    else expect(await verifyXGolfSource(offering())).toMatchObject({officialUrl,entryUrl});
  });
  it.each(["srcdoc", "form", "query"])("retains the inert blank-frame boundary for %s", async scenario => {
    const p = page(), src = scenario === "query" ? "about:blank?session=private" : "about:blank";
    p.visibleEvidence!.delegatedFrameSources!.rows.push({ src, visible: true, srcdoc: scenario === "srcdoc", inForm: scenario === "form" });
    p.html += `<iframe src="${src}"></iframe>`;
    capture(p);
    await expect(verifyXGolfSource(offering())).rejects.toThrow("XGOLF_OFFICIAL_SOURCE_UNVERIFIED");
  });
  it.each(["duplicate", "other-tenant", "root-domain"])("does not ignore ambiguous Acuity frames among unrelated media: %s", async scenario => {
    const p = page();
    const src = scenario === "duplicate" ? entryUrl : scenario === "other-tenant" ? "https://indoorgolfother.as.me/" : "https://as.me/";
    p.visibleEvidence!.delegatedFrameSources!.rows.push({ src, visible: true, srcdoc: false, inForm: false });
    p.html += `<iframe src="${src}"></iframe><iframe src="https://www.youtube.com/embed/public-video"></iframe>`;
    capture(p);
    await expect(verifyXGolfSource(offering())).rejects.toThrow("XGOLF_OFFICIAL_SOURCE_UNVERIFIED");
  });
  it.each(["https://other.example.org/book", "https://www.youtube.com/account", "https://www.google.com/recaptcha/api2/anchor",
    "https://www.youtube.com/embed/public-video?session=private"])("does not classify arbitrary frames as media: %s", async src => {
    const p = page();
    p.visibleEvidence!.delegatedFrameSources!.rows.push({ src, visible: true, srcdoc: false, inForm: false });
    p.html += `<iframe src="${src}"></iframe>`;
    capture(p);
    await expect(verifyXGolfSource(offering())).rejects.toThrow("XGOLF_OFFICIAL_SOURCE_UNVERIFIED");
  });
  it("derives the exact first-party location and provider root from the original dormant source", async () => {
    capture(page());
    const o = offering();
    expect(isXGolfSource(o)).toBe(true);
    expect(await verifyXGolfSource(o)).toEqual({ officialUrl, entryUrl, observedAt: "2030-01-01T00:00:00.000Z",
      witness: expect.stringMatching(/^[a-f0-9]{64}$/) });
    expect(mocks.read).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ officialUrl, bookingUrl: entryUrl,
      providerFamily: "ACUITY", venueName: o.course.name }), officialUrl, expect.any(Date),
    expect.objectContaining({ requestLease: expect.any(Function), trustedContext: { canonicalCoursePhone: "+17815550123" } }));
  });
  it.each(["foreign-site", "caller-booking", "credential", "path", "query", "fragment", "name", "phone", "timezone"])
    ("rejects a mismatched or unsafe retained source before reading: %s", async scenario => {
      const o = offering();
      if (scenario === "foreign-site") o.course.website = o.bookingUrl = "https://xgolfburlington.com.evil.example/";
      if (scenario === "caller-booking") o.bookingUrl = entryUrl;
      if (scenario === "credential") o.course.website = o.bookingUrl = "https://user:password@www.xgolfburlington.com/";
      if (scenario === "path") o.course.website = o.bookingUrl = "https://www.xgolfburlington.com/checkout";
      if (scenario === "query") o.course.website = o.bookingUrl = "https://www.xgolfburlington.com/?token=private";
      if (scenario === "fragment") o.course.website = o.bookingUrl = "https://www.xgolfburlington.com/#private";
      if (scenario === "name") o.course.name = "X-Golf Other";
      if (scenario === "phone") o.course.phone = "unknown";
      if (scenario === "timezone") o.course.timeZone = "unknown";
      expect(isXGolfSource(o)).toBe(false);
      await expect(verifyXGolfSource(o)).rejects.toThrow("XGOLF_OFFICIAL_SOURCE_UNVERIFIED");
      expect(mocks.read).not.toHaveBeenCalled();
    });
  it.each(["suffix", "number", "street", "city", "state", "zip", "unit", "missing-unit"])
    ("retains every raw and rendered address component: %s", async scenario => {
      const p = page();
      const changes = { suffix: ["Suite C", "Suite D"], number: ["10 Wall", "11 Wall"], street: ["Wall Street", "Other Street"],
        city: ["Burlington,", "Other,"], state: ["Massachusetts", "Connecticut"], zip: ["01803", "01804"],
        unit: ["Suite C", "Suite CC"], "missing-unit": [", Suite C", ""] }[scenario]!;
      p.visibleEvidence!.addressTexts = p.visibleEvidence!.addressTexts.map(value => value.replace(changes[0], changes[1]));
      capture(p);
      await expect(verifyXGolfSource(offering())).rejects.toThrow("XGOLF_OFFICIAL_SOURCE_UNVERIFIED");
    });
  it.each(["raw-address", "raw-phone", "visible-phone", "raw-name", "other-name", "raw-frame", "extra-frame", "hidden-frame", "form-frame", "srcdoc", "omitted-frame", "wrong-root"])
    ("requires matching independent native and raw identity/provider evidence: %s", async scenario => {
      const p = page(), visible = p.visibleEvidence!, frame = visible.delegatedFrameSources!.rows[0];
      if (scenario === "raw-address") p.html = p.html.replace("Suite C", "Suite D");
      if (scenario === "raw-phone") p.html = p.html.replaceAll("555", "556");
      if (scenario === "visible-phone") visible.phoneTexts = ["(781) 556-0123"];
      if (scenario === "raw-name") p.html = p.html.replace("X-Golf Burlington", "X-Golf Other");
      if (scenario === "other-name") visible.headings.push("X-Golf Other");
      if (scenario === "raw-frame") p.html = p.html.replace(entryUrl, entryUrl + "?session=private");
      if (scenario === "extra-frame") p.html += `<iframe src="https://indoorgolfother.as.me/"></iframe>`;
      if (scenario === "hidden-frame") frame.visible = false;
      if (scenario === "form-frame") frame.inForm = true;
      if (scenario === "srcdoc") frame.srcdoc = true;
      if (scenario === "omitted-frame") visible.delegatedFrameSources!.omitted = true;
      if (scenario === "wrong-root") p.url = "https://playxgolf.com/locations/other/";
      capture(p);
      await expect(verifyXGolfSource(offering())).rejects.toThrow("XGOLF_OFFICIAL_SOURCE_UNVERIFIED");
    });
  it.each(["unattested", "clone", "stale", "cleanup", "transport"])("requires fresh original native attestation: %s", async scenario => {
    const p = page();
    if (scenario === "transport") p.browserTransport = "PINNED_HTTP";
    if (scenario === "unattested") mocks.read.mockResolvedValue(p);
    else capture(p, { clone: scenario === "clone", stale: scenario === "stale", cleanup: scenario !== "cleanup" });
    await expect(verifyXGolfSource(offering())).rejects.toThrow("XGOLF_OFFICIAL_SOURCE_UNVERIFIED");
  });
});
