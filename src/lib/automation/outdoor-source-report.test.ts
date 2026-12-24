import { describe, expect, it } from "vitest";
import { buildBrowserDiscovery } from "./browser-discovery";
import { collectOfficialSiteEvidence } from "./search-monitoring-discovery";
import { outdoorSourceHints, followOutdoorSourceHints } from "./outdoor-source-report";

const base = "https://city.myvscloud.com/webtrac/web/search.html?module=gr";
it("keeps explicit public booking calendars without stale dates, waitlists or extra parameters", () => {
  const url = "https://booking.noteefy.app/e/9fbb9fe9-28e1-45f1-9a13-3b4df8bf6326";
  const get = (label:string, suffix:string) => outdoorSourceHints({observedUrls:[],
    linkCandidates:[{label,url:url+suffix}]}).urls;
  expect(get("Book a Tee Time","?date=2026-08-07")).toEqual([url]);
  expect(get("Join Waitlist","")).toEqual([]);
  expect(get("Book a Tee Time","?token=value")).toEqual([]);
  const round=base+"&NumberOfPlayers=4&secondarycode=45040&numberofholes=9";
  expect(outdoorSourceHints({observedUrls:[round,round+"0"]}).urls).toEqual([round]);
});

describe("bounded official booking navigation", () => {
  const home = "https://town.example/";
  const calendar = "https://town.cps.golf/";
  const initial = (urls = [home + "tee-times/"]) => ({ finalUrl: home, observedUrls: [],
    linkCandidates: urls.map(url => ({ url, label: "Book Tee Times" })) });

  it("observes a pause separately from a still-advertised link and notices reopening at the same URL", async () => {
    const linked={...initial([calendar]),visibleText:"Online reservations will be paused for the next several months."};
    expect(outdoorSourceHints(linked)).toEqual({reason:"RESERVATIONS_PAUSED",urls:[calendar]});
    expect(outdoorSourceHints({...linked,visibleText:"Book online tee times."}))
      .toEqual({reason:"CHECK_COURSE_IDENTITY",urls:[calendar]});
    expect(outdoorSourceHints({...linked,visibleText:"Tee times are not currently available for the selected date."}))
      .toEqual({reason:"CHECK_COURSE_IDENTITY",urls:[calendar]});
    await followOutdoorSourceHints(home,"Town Golf Course",{...initial(),visibleText:linked.visibleText},async()=>{
      throw Error("Paused sources should not trigger additional navigation");
    });
  });

  it.each(["Gift Card", "Gift Cards", "Join Waitlist"])("keeps account evidence when %s shares the official booking URL", label => {
    const url = "https://www.driverpos.io/ixUNO1vB/sign-in";
    expect(outdoorSourceHints({ observedUrls: [url], linkCandidates: [
      { url, label }, { url, label: "Special Events Registration" },
      { url, label: "Book Tee Time" },
    ] })).toEqual({ reason: "SIGN_IN_LINK", urls: [] });
    expect(outdoorSourceHints({ observedUrls: [calendar], linkCandidates: [
      { url: calendar, label: "Gift Cards" }, { url: calendar, label: "Book Tee Times" },
    ] }).urls).toEqual([calendar]);
  });

  it("returns a public calendar through two linked official pages without fetching the provider", async () => {
    const reads: string[] = [];
    const result = await followOutdoorSourceHints(home, "Town Golf Course", initial(), async url => {
      reads.push(url);
      return { finalUrl: url, html: reads.length === 1
        ? '<a href="/online-tee-times/">Online Tee Times</a>'
        : `<a href="${calendar}">Book Tee Times</a>` };
    });
    expect(reads).toEqual([home + "tee-times/", home + "online-tee-times/"]);
    expect(result).toEqual({ reason: "CHECK_COURSE_IDENTITY", urls: [calendar] });
  });

  it("keeps embedded recognized calendars as passive evidence without reading the frame", async () => {
    const reads: string[] = [];
    const result = await followOutdoorSourceHints(home, "Town Golf Course", initial(), async url => {
      reads.push(url);
      return { finalUrl: url, html: `<iframe src="${calendar}"></iframe><iframe src="https://assets.example/tee-times/script"></iframe>` };
    });
    expect(reads).toEqual([home + "tee-times/"]);
    expect(result).toEqual({ reason: "CHECK_COURSE_IDENTITY", urls: [calendar] });
  });

  it.each(["https://other.example/tee-times/", home + "account/tee-times/",
    home + "tee-times/?token=secret", home + "tee-times/#login", "https://user:pass@town.example/tee-times/"])(
    "does not follow unsafe or off-site navigation %s", async url => {
      let reads = 0;
      await followOutdoorSourceHints(home, "Town Golf Course", initial([url]), async () => {
        reads++; throw Error("must not read");
      });
      expect(reads).toBe(0);
    });

  it("rejects competing links and ambiguous provider calendars", async () => {
    const read = async (url: string) => ({ finalUrl: url,
      html: `<a href="${calendar}">Book Tee Times</a><a href="https://other.cps.golf/">Book Tee Times</a>` });
    expect(await followOutdoorSourceHints(home, "Town Golf Course", initial(), read))
      .toEqual({ reason: "NEEDS_RENDERED_REVIEW", urls: [] });
    expect(await followOutdoorSourceHints(home, "Town Golf Course", initial([home + "one/", home + "two/"]),
      async () => { throw Error("must not read"); }))
      .toEqual({ reason: "NEEDS_RENDERED_REVIEW", urls: [] });
  });

  it("bounds cycles and failed reads, and rejects redirected evidence", async () => {
    let reads = 0;
    await followOutdoorSourceHints(home, "Town Golf Course", initial(), async url => {
      reads++; return { finalUrl: url, html: '<a href="/tee-times/">Book Tee Times</a>' };
    });
    expect(reads).toBe(1);
    expect(await followOutdoorSourceHints(home, "Town Golf Course", initial(), async () => {
      throw Error("unavailable");
    })).toEqual(outdoorSourceHints(initial()));
    expect(await followOutdoorSourceHints(home, "Town Golf Course", initial(), async () => ({
      finalUrl: "https://other.example/tee-times/", html: `<a href="${calendar}">Book Tee Times</a>`,
    }))).toEqual(outdoorSourceHints(initial()));
  });
});
it("retains an official WebTimes facility code without accepting arbitrary query strings", () => {
  const url = "https://book.cgsteetimes.com/asp/default.asp?abc";
  const linkCandidates = [url, url + "&session=foo", url.replace("abc", "key=secret")]
    .map(url => ({ url, label: "Book a Tee Time" }));
  expect(outdoorSourceHints({ observedUrls: [], linkCandidates }).urls).toEqual([url]);
});
function discover(url: string) {
  return buildBrowserDiscovery({
    courseId: "test",
    courseName: "Town Golf Course",
    sourceUrl: "https://town.example/",
    finalUrl: "https://town.example/",
    observedUrls: [url],
    linkCandidates: [{ label: "Book Tee Times", url }],
  });
}
describe("outdoor source recovery", () => {
  it("excludes calendar assets and unlabeled requests from course leads", () => {
    const asset = "https://assets.example.com/public-teetime/manifest.json";
    expect(outdoorSourceHints({
      observedUrls: [asset, "https://assets.example.com/tee-times/script"],
      linkCandidates: [{url:asset,label:"Book tee times"}],
    }).urls).toEqual([]);
  });
  it("preserves the WebTrac facility selector while ignoring detail view", () => {
    expect(
      discover(base + "&display=detail&secondarycode=2").apiMetadata,
    ).toMatchObject({
      provider: "WEBTRAC",
      courseCode: "2",
      bookingBaseUrl: base + "&secondarycode=2",
    });
  });
  it.each([
    "&display=detail",
    "&display=detail&secondarycode=1&action=checkout",
    "&secondarycode=1&display=detail&display=detail",
    "&display=other&secondarycode=2",
  ])("does not broaden authorization for %s", (query) => {
    expect(discover(base + query).apiMetadata).toBeUndefined();
  });
  it("finds an embedded course calendar without issuing requests to the frame", async () => {
    const fetched: string[] = [];
    const url = "https://bookateetime.teequest.com/course/48";
    const page = await collectOfficialSiteEvidence(
      "https://town.example/",
      async (input) => {
        fetched.push(String(input));
        return new Response(
          '<h1>Town Golf Course</h1><iframe src="' +
            url +
            '"></iframe><a href="/yardage-book/">Yardage Book</a><a href="/reserve-a-shelter/">Reserve a shelter</a>',
          { headers: { "Content-Type": "text/html" } },
        );
      },
      "Town Golf Course",
    );
    expect(outdoorSourceHints(page).urls).toEqual([url]);
    expect(fetched).toHaveLength(1);
  });
  it("rejects private links and unrelated products even when repeated without a label", () => {
    const linkCandidates = [
      "/members/tee-times",
      "/tee-times?token=abc",
      "/reserve-a-shelter",
      "/outing",
      "/tee-times",
    ].map((path) => ({
      url: "https://example.com" + path,
      label: "Members Only Tee Times",
    }));
    expect(
      outdoorSourceHints({
        linkCandidates,
        observedUrls: linkCandidates.map((x) => x.url),
      }).urls,
    ).toEqual([]);
  });
  it("keeps phone and walk-in clues separate from calendar proof", () => {
    expect(
      outdoorSourceHints({
        observedUrls: [],
        visibleText: "Call today for tee times!",
      }).reason,
    ).toBe("CHECK_PHONE");
    expect(
      outdoorSourceHints({
        observedUrls: [],
        visibleText: "We don't take tee times",
      }).reason,
    ).toBe("CHECK_WALK_IN");
  });
});
