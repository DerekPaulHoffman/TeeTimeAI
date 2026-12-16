import { describe, expect, it, vi } from "vitest";

import { fetchWebTracTeeSheet, isWebTracMetadata } from "./webtrac";

const bookingBaseUrl =
  "https://myffr.navyaims.com/navyeast/webtrac/web/search.html?module=GR&secondarycode=25&interfaceparameter=webtrac_se";
const metadata = {
  provider: "WEBTRAC" as const,
  bookingBaseUrl,
  courseCode: "25",
  bookingWindowDaysAhead: 7,
  bookingWindowEvidenceUrl: "https://www.navymwrjacksonville.com/programs/casa-linda"
};
const singleCourseMetadata = {
  provider: "WEBTRAC" as const,
  bookingBaseUrl:
    "https://ctguilfordweb.myvscloud.com/webtrac/web/search.html?module=GR"
};

describe("WebTrac adapter", () => {
  it("requires a complete, matching public golf form before accepting an explicit empty result", async () => {
    const html = '<html><input id="module" name="module" value="GR"><input id="begindate" name="begindate" value="07/18/2026">' +
      '<select id="secondarycode" name="secondarycode"><option selected value="25">Casa Linda</option></select>' +
      '<select id="numberofplayers" name="numberofplayers"><option selected value="2">2</option></select>' +
      '<div id="grwebsearch_noresultsmessage"><p>Your search did not return any matching results. Please try changing some of your filter settings and search again.</p></div></html>';
    const run = async (text: string) => (await fetchWebTracTeeSheet({ courseId: "sample", metadata,
      date: new Date("2026-07-18"), players: 2 }, async () => new Response(text))).targetDateStatus;
    expect(await run(html)).toBe("OPEN");
    for (const change of ["07/18", '"25"', '"2"', "matching", "</html>", "GR"]) {
      expect(await run(html.replace(change, "wrong"))).toBe("UNKNOWN");
    }
  });
  it("accepts only exact Navy WebTrac golf-search metadata", () => {
    expect(isWebTracMetadata(metadata)).toBe(true);
    expect(isWebTracMetadata({ ...metadata, courseCode: "26" })).toBe(false);
    expect(isWebTracMetadata({ ...metadata, bookingBaseUrl: "https://example.com/webtrac/web/search.html?module=GR&secondarycode=25" })).toBe(false);
    expect(isWebTracMetadata({ ...metadata, bookingBaseUrl: bookingBaseUrl.replace("module=GR", "module=AR") })).toBe(false);
  });

  it("accepts a trusted single-course MyVSCloud golf search without widening arbitrary hosts", () => {
    expect(isWebTracMetadata(singleCourseMetadata)).toBe(true);
    expect(isWebTracMetadata({
      ...singleCourseMetadata,
      bookingBaseUrl:
        "https://ctguilfordweb.myvscloud.com/webtrac/web/search.html?module=GR&secondarycode=25"
    })).toBe(false);
    expect(isWebTracMetadata({
      ...singleCourseMetadata,
      bookingBaseUrl:
        "https://example.com/webtrac/web/search.html?module=GR"
    })).toBe(false);
    expect(isWebTracMetadata({
      ...singleCourseMetadata,
      bookingBaseUrl:
        "https://ctguilfordweb.myvscloud.com/webtrac/web/cart.html?module=GR"
    })).toBe(false);
    expect(isWebTracMetadata({
      ...singleCourseMetadata,
      bookingBaseUrl:
        "https://ctguilfordweb.myvscloud.com/webtrac/web/search.html?module=GR&action=checkout"
    })).toBe(false);
  });

  it("reads public result rows without following cart links", async () => {
    const html = `
      <caption class="sr-only">Tee Time Search Results</caption>
      <tr>
        <td data-title="Item Action"><a href="/addtocart.html?GRFMIDList=1313965726">Add To Cart</a></td>
        <td data-title="Time">9:08 am</td><td data-title="Date">07/18/2026</td>
        <td data-title="Holes">18 (Front)</td><td data-title="Course">Casa Linda Oaks</td>
        <td data-title="Open Slots">4</td>
      </tr>
      <tr>
        <td data-title="Item Action"><a href="/addtocart.html?GRFMIDList=1313965727">Add To Cart</a></td>
        <td data-title="Time">9:16 am</td><td data-title="Date">07/18/2026</td>
        <td data-title="Holes">9</td><td data-title="Open Slots">1</td>
      </tr>`;
    const fetchImpl = vi.fn().mockResolvedValue(new Response(html, { status: 200 }));

    await expect(fetchWebTracTeeSheet({
      courseId: "casa-linda",
      date: new Date("2026-07-18T00:00:00.000Z"),
      players: 2,
      metadata,
      discoverBookingWindow: true
    }, fetchImpl as typeof fetch)).resolves.toMatchObject({
      targetDateStatus: "OPEN",
      slots: [{
        sourceId: "webtrac-25-1313965726",
        startsAt: "2026-07-18T09:08",
        availableSpots: 4,
        holes: 18,
        bookingUrl: bookingBaseUrl
      }],
      bookingWindowEvidence: { daysAhead: 7, source: "OFFICIAL_BOOKING_PAGE" }
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl.mock.calls[0][0]).toContain("begindate=07%2F18%2F2026");
    expect(fetchImpl.mock.calls[0][0]).not.toContain("addtocart");
    expect(fetchImpl.mock.calls[0][1]).toMatchObject({ redirect: "error" });
  });

  it("reads a single-course MyVSCloud result without adding a synthetic secondary code", async () => {
    const html = `
      <caption class="sr-only">Tee Time Search Results</caption>
      <tr>
        <td data-title="Item Action"><a href="/addtocart.html?GRFMIDList=2607271600">Add To Cart</a></td>
        <td data-title="Time">4:00 pm</td><td data-title="Date">07/27/2026</td>
        <td data-title="Holes">9 (Front)</td><td data-title="Course">Guilford Lakes Golf Course</td>
        <td data-title="Open Slots">4</td>
      </tr>`;
    const fetchImpl = vi.fn().mockResolvedValue(new Response(html, { status: 200 }));

    await expect(fetchWebTracTeeSheet({
      courseId: "single-course",
      date: new Date("2026-07-27T00:00:00.000Z"),
      players: 1,
      metadata: singleCourseMetadata
    }, fetchImpl as typeof fetch)).resolves.toMatchObject({
      targetDateStatus: "OPEN",
      slots: [{
        sourceId: "webtrac-default-2607271600",
        startsAt: "2026-07-27T16:00",
        availableSpots: 4,
        holes: 9,
        bookingUrl: singleCourseMetadata.bookingBaseUrl
      }]
    });
    expect(fetchImpl.mock.calls[0][0]).not.toContain("secondarycode");
    expect(fetchImpl.mock.calls[0][0]).not.toContain("addtocart");
  });

  it("surfaces provider failures without entering another flow", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response("busy", { status: 503 }));
    await expect(fetchWebTracTeeSheet({
      courseId: "casa-linda",
      date: new Date("2026-07-18T00:00:00.000Z"),
      players: 2,
      metadata
    }, fetchImpl as typeof fetch)).rejects.toThrow("WebTrac tee times returned 503");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  const input = { courseId: "casa-linda", date: new Date("2026-07-18T00:00:00Z"), players: 2, metadata };
  const caption = '<caption class="sr-only">Tee Time Search Results</caption>';
  const row = (date: string, openSlots: string) => `<tr>
    <td data-title="Item Action"><a href="/addtocart.html?GRFMIDList=1313965726">Add To Cart</a></td>
    <td data-title="Time">9:08 am</td><td data-title="Date">${date}</td><td data-title="Open Slots">${openSlots}</td>
  </tr>`;

  it("cannot verify tee-time availability from the search caption", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response(caption));
    await expect(fetchWebTracTeeSheet(input, fetchImpl)).resolves.toMatchObject({ slots: [], targetDateStatus: "UNKNOWN" });
  });

  it.each([row("07/19/2026", "4"), row("07/18/2026", "Loading")])("rejects a foreign date or incomplete result row %#", async invalidRow => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response(`${caption}${invalidRow}`));
    await expect(fetchWebTracTeeSheet(input, fetchImpl)).rejects.toThrow("unverified tee-time row");
  });

  it("recognizes valid exact-date rows with too few open slots", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response(`${caption}${row("07/18/2026", "1")}`));
    await expect(fetchWebTracTeeSheet(input, fetchImpl)).resolves.toMatchObject({ slots: [], targetDateStatus: "OPEN" });
  });
});
