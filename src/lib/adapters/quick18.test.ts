import { describe, expect, it, vi } from "vitest";

import {
  fetchQuick18TeeSheet,
  isQuick18Metadata,
  isQuick18PublicSearchUrl,
  parseQuick18Slots
} from "./quick18";

const bookingBaseUrl = "https://mountsnow.quick18.com/teetimes/searchmatrix";
const evidenceUrl = `${bookingBaseUrl}?teedate=20260929`;
const metadata = { provider: "QUICK18" as const, bookingBaseUrl };
const targetDate = "2026-09-29";

function page(rows: string, displayedDate = "9/29/2026", headers = ["Tee Time", "Players", "Daily Rate", "Member Rate"]) {
  return `<!doctype html><html><body>
    <form action="/teetimes/searchmatrix?teedate=20260929" method="post">
      <input id="SearchForm_Date" value="${displayedDate}">
    </form>
    <div id="searchMatrix"><a href="/teetimes/searchmatrix?teedate=20260929">Sep 29</a>
    <table class="matrixTable"><thead><tr>
      ${headers.map((header) => `<th>${header}</th>`).join("")}
    </tr></thead><tbody>${rows}</tbody></table></div>
  </body></html>`;
}

const solitudeHeaders = [
  "Tee Time", "Course", "Players", "18 Holes", "9 Holes", "Back 9 Holes",
  "Group Golfer", "Friday Couples Special", "Locals Twilight"
];

function solitudeRow(options: {
  time?: string;
  course?: string;
  players?: string;
  providerCourseId?: string;
  eighteen?: string;
  nine?: string;
  reverseRates?: boolean;
}) {
  const time = options.time ?? "11:03AM";
  const stamp = `20260929${time === "11:03AM" ? "1103" : "1200"}`;
  const courseId = options.providerCourseId ?? "1367";
  const link = (price: string, psid: string) =>
    `<div class="mtrxPrice">${price}</div><a href="/teetimes/course/${courseId}/teetime/${stamp}?psid=${psid}&amp;p=0">Select</a>`;
  const eighteen = options.eighteen ?? link("$55.00", "6786");
  const nine = options.nine ?? link("$35.00", "6787");
  return `<tr>
    <td>${time}</td><td>${options.course ?? "Solitude Links"}</td>
    <td>${options.players ?? "1 to 4 players"}</td>
    <td>${options.reverseRates ? nine : eighteen}</td>
    <td>${options.reverseRates ? eighteen : nine}</td>
    <td>N/A Rate not available for date selected</td>
    <td>${link("$0.00", "6788")}</td><td>N/A</td><td>N/A</td>
  </tr>`;
}

function row(time: string, players: string, stamp: string, publicHref?: string) {
  const publicLink = publicHref ??
    `/teetimes/course/1202/teetime/${stamp}?psid=6786&amp;p=0`;
  return `<tr>
    <td class="mtrxTeeTimes">${time}</td><td class="matrixPlayers">${players}</td>
    <td class="matrixsched"><div class="mtrxPrice">$84.00</div>
      <a href="${publicLink}">Select</a></td>
    <td class="matrixsched"><div class="mtrxPrice">$0.00</div>
      <a href="/teetimes/course/1202/teetime/${stamp}?psid=6860&amp;p=0">Select</a></td>
  </tr>`;
}

function parse(html: string, players = 2) {
  return parseQuick18Slots({
    html,
    courseId: "mount-snow",
    targetDate,
    players,
    evidenceUrl
  });
}

function parseSolitude(html: string, players = 2) {
  return parseQuick18Slots({
    html, courseId: "solitude", targetDate, players, evidenceUrl,
    courseName: "Solitude Links Golf Course & Banquet Center"
  });
}

describe("Quick18 public read-only tee sheet", () => {
  it("requires a named and dated single-course selector before accepting a sold-out replacement page", async () => {
    const html = '<html><body><input id="search-date" name="teedate" value="20260929">' +
      '<select id="search-course" name="courseid"><option value="0">Any</option>' +
      '<option value="1367">Solitude Links</option></select>' +
      '<h2>Tee Times Are Sold Out</h2><p>There are no tee times currently available this day.</p>' +
      "<script>\nteedate: '20260929',\nwindow.teeTimeRows = [];\n</script></body></html>";
    const run = (body: string) => fetchQuick18TeeSheet({
      courseId: "solitude", players: 2, date: new Date(targetDate),
      metadata: { provider: "QUICK18", bookingBaseUrl: "https://solitudelinks.quick18.com/teetimes/searchmatrix",
        courseName: "Solitude Links Golf Course & Banquet Center", providerCourseId: "1367" },
    }, vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(null, {
      status: 302, headers: { location: "/book?teedate=20260929" },
    })).mockResolvedValueOnce(new Response(body, { headers: { "content-type": "text/html" } })));
    await expect(run(html)).resolves.toMatchObject({ slots: [], targetDateStatus: "OPEN" });
    const seasonal=html.replace("<h2>", "Solitude Links Golf Course &amp; Banquet Center IS CLOSED FOR THE SEASON!!<h2>");
    await expect(run(seasonal)).resolves.toMatchObject({slots:[]});
    await expect(run(seasonal.replace("Sold Out","Loading"))).rejects.toThrow();
    await expect(run(seasonal.replace("1367","1369"))).rejects.toThrow();
    for (const changed of [html.replace("1367", "1368"), html.replace("Solitude Links", "Other Club"),
      html.replace("20260929", "20260928"), html.replace("Sold Out", "Loading"),
      html.replace("</select>", '<option value="7">Other</option></select>'),
      html.replace("<h2>", "Closed for the season<h2>")]) await expect(run(changed)).rejects.toThrow();
  });
  it("only reads a dated replacement matrix for a matching sheet and unambiguous public group size", async () => {
    const target = "/book?teedate=20260929";
    const rate = { priceColumnName: "Daily Fee", effectivePrice: 100, groupSize: "1 to 4 players" };
    const option = { teeDateTime: "2026-09-29T08:30:00", courseName: "Desert Canyon Course", courseId: 18435,
      teeTimeId: "20260929083001", holes: 18, allowedGroupSizes: [1,2,3,4], validPrices: [rate] };
    const run = async (changes = {}, location = target) => {
      const rows = [{ key: "18435:20260929083001", teeDateTime: option.teeDateTime, courseName: option.courseName,
        options: [{ ...option, ...changes }] }];
      const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(null, { status: 302, headers: { location } }))
        .mockResolvedValueOnce(new Response("<html><script>\nteedate: '20260929',\nwindow.teeTimeRows = " +
          JSON.stringify(rows) + ";\n</script></html>", { headers: { "content-type": "text/html" } }));
      try {
        return await fetchQuick18TeeSheet({ courseId: "desert", historyCourseName: "Desert Canyon Golf Club",
          date: new Date("2026-09-29"), players: 2, metadata: { ...metadata, providerCourseId: "18435" } }, fetchImpl);
      } finally {
        expect(fetchImpl).toHaveBeenCalledTimes(location === target ? 2 : 1);
      }
    };
    await expect(run()).resolves.toMatchObject({ slots: [{ startsAt: "2026-09-29T08:30", availableSpots: 4 }] });
    for (const location of ["https://example.com" + target, "/book?teedate=20260928", target + "&reserve=1"]) {
      await expect(run({}, location)).rejects.toThrow("302");
    }
    for (const changes of [{ courseId: 2 }, { allowedGroupSizes: [1,3] }, { teeDateTime: "2026-09-30T08:30:00" },
      { validPrices: [{ ...rate, priceColumnName: "Members" }] }]) await expect(run(changes)).rejects.toThrow();
  });
  it("scopes a named course without borrowing another course's inventory", () => {
    const html = page(solitudeRow({ course: "The Roadrunner (18 Holes)", providerCourseId: "1770" }) +
      solitudeRow({ time: "12:00PM", course: "The Snake (12 Holes)", providerCourseId: "1771" }), "9/29/2026", solitudeHeaders);
    const slots = parseQuick18Slots({ html, courseId: "snake", targetDate, players: 3, evidenceUrl,
      providerCourseId: "1771", courseName: "The Snake (12 Holes)" });
    expect(slots).toHaveLength(1);
    expect(slots[0].bookingUrl).toContain("/course/1771/");
  });

  it("combines only explicitly verified provider courses at one club", () => {
    const html = page(solitudeRow({ course: "Raptor", providerCourseId: "23" }) +
      solitudeRow({ time: "12:00PM", course: "Talon", providerCourseId: "24" }), "9/29/2026", solitudeHeaders);
    const providerCourses = [{ providerCourseId: "23", courseName: "Raptor" }, { providerCourseId: "24", courseName: "Talon" }];
    const slots = parseQuick18Slots({ html, courseId: "grayhawk", targetDate, players: 2, evidenceUrl, providerCourses });
    expect(slots).toHaveLength(2);
    expect(new Set(slots.map((slot) => slot.sourceId)).size).toBe(2);
    expect(() => parseQuick18Slots({ html, courseId: "grayhawk", targetDate, players: 2, evidenceUrl,
      providerCourses: [{ providerCourseId: "23", courseName: "Talon" }] })).toThrow(/verified name/u);
  });

  it("rejects absent scoped courses and conflicting row rate identities", () => {
    const input = { courseId: "snake", targetDate, players: 2, evidenceUrl,
      providerCourseId: "1771", courseName: "The Snake (12 Holes)" };
    expect(() => parseQuick18Slots({ ...input, html: page(solitudeRow({ course: "Roadrunner", providerCourseId: "1770" }),
      "9/29/2026", solitudeHeaders) })).toThrow(/did not corroborate/u);
    const mixed = solitudeRow({ course: "The Snake (12 Holes)", providerCourseId: "1771" }).replace("/course/1771/", "/course/1770/");
    expect(() => parseQuick18Slots({ ...input, html: page(mixed, "9/29/2026", solitudeHeaders) })).toThrow(/within one row/u);
  });

  it("validates bounded unique provider course mappings", () => {
    const providerCourses = [{ providerCourseId: "23", courseName: "Raptor" }, { providerCourseId: "24", courseName: "Talon" }];
    expect(isQuick18Metadata({ ...metadata, providerCourses })).toBe(true);
    for (const courses of [[], [...providerCourses, providerCourses[0]], [{ providerCourseId: "23", courseName: "" }]]) {
      expect(isQuick18Metadata({ ...metadata, providerCourses: courses })).toBe(false);
    }
    expect(isQuick18Metadata({ ...metadata, providerCourses, courseName: "Grayhawk" })).toBe(false);
    expect(isQuick18Metadata({ ...metadata, providerCourses, providerCourseId: "23" })).toBe(false);
  });
  it.each(["Best Rate Available", "Best Available Rate", "Best Rate Guarantee", "Out of State (0-12)"])(
    "reads the observed public %s column without taking card or resident rates", (caption) => {
      const html = page(row("8:00AM", "1 to 4 players", "202609290800"), "9/29/2026",
        ["Tee Time", "Players", caption, "Arizona Residents (0-12)"]);
      expect(parse(html)).toMatchObject([{ priceCents: 8400, availableSpots: 4 }]);
      expect(parse(html)[0].bookingUrl).toContain("psid=6786");
    }
  );

  it.each(["Best Rate Available Members", "Swing First Rate", "Arizona Residents (0-12)",
    "18 Hole Rate Members", "27 Hole Rate", "36 Hole Rate"])(
    "does not classify %s as an ordinary public round", (caption) => {
      const html = page(row("8:00AM", "1 to 4 players", "202609290800"), "9/29/2026",
        ["Tee Time", "Players", caption, "Member Rate"]);
      expect(() => parse(html)).toThrow(/public rate column is missing/u);
    }
  );

  it("preserves round length and rejects free or member offers under an 18 Hole Rate caption", () => {
    const html = page(row("8:00AM", "1 to 4 players", "202609290800"), "9/29/2026",
      ["Tee Time", "Players", "18 Hole Rate", "27 Hole Rate"]);
    expect(parse(html)).toMatchObject([{ holes: 18, priceOptions: [{ holes: 18, priceCents: 8400 }] }]);
    expect(() => parse(html.replace("$84.00", "$0.00"))).toThrow(/public rate is ambiguous/u);
    expect(() => parse(html.replace("$84.00", "$84.00 Member Special"))).toThrow(/public rate is ambiguous/u);
  });

  it("accepts only a tenant public search page and bounded date query", () => {
    expect(isQuick18Metadata(metadata)).toBe(true);
    expect(isQuick18PublicSearchUrl(`${bookingBaseUrl}?teedate=20260929`)).toBe(true);
    for (const unsafe of [
      "https://quick18.com/teetimes/searchmatrix",
      "https://www.quick18.com/teetimes/searchmatrix",
      "https://mountsnow.quick18.com/account",
      "https://mountsnow.quick18.com/teetimes/course/1202/teetime/202609290800",
      `${bookingBaseUrl}?teedate=20260230`,
      `${bookingBaseUrl}?teedate=20260929&token=secret`,
      "https://mountsnow.quick18.com.evil.example/teetimes/searchmatrix",
      "https://user:pass@mountsnow.quick18.com/teetimes/searchmatrix"
    ]) {
      expect(isQuick18PublicSearchUrl(unsafe)).toBe(false);
    }
  });

  it("reads course-local times, player capacity and only the public rate link", async () => {
    const html = page(
      row("8:00<div>AM</div>", "1 to 3 players", "202609290800") +
      row("12:00<div>PM</div>", "1 to 4 players", "202609291200")
    );
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(html, { status: 200, headers: { "content-type": "text/html" } })
    );

    const result = await fetchQuick18TeeSheet(
      { courseId: "mount-snow", date: new Date("2026-09-29T00:00:00.000Z"), players: 2, metadata },
      fetchImpl
    );

    expect(fetchImpl).toHaveBeenCalledWith(evidenceUrl, expect.objectContaining({
      method: "GET",
      redirect: "manual"
    }));
    expect(fetchImpl.mock.calls[0][1]).not.toHaveProperty("body");
    expect(result).toMatchObject({
      targetDateStatus: "OPEN",
      bookingWindowEvidence: null,
      slots: [
        {
          sourceId: "quick18-mountsnow-1202-202609290800",
          startsAt: "2026-09-29T08:00",
          availableSpots: 3,
          priceCents: 8400,
          bookingUrl: "https://mountsnow.quick18.com/teetimes/course/1202/teetime/202609290800?psid=6786&p=0",
          evidenceUrl
        },
        { startsAt: "2026-09-29T12:00", availableSpots: 4 }
      ]
    });
    expect(result.slots.every((slot) => !slot.bookingUrl.includes("psid=6860"))).toBe(true);
    expect(parse(html, 4).map((slot) => slot.startsAt)).toEqual(["2026-09-29T12:00"]);
  });

  it("reads the optional Course column and positive 18/9-hole rates without using group specials", () => {
    const html = page(
      solitudeRow({}) + solitudeRow({
        time: "12:00PM",
        players: "1 or 2 players",
        eighteen: "N/A Rate not available for date selected"
      }),
      "9/29/2026",
      solitudeHeaders
    );
    expect(parseSolitude(html)).toMatchObject([
      {
        startsAt: "2026-09-29T11:03",
        priceCents: 5500,
        holes: 18,
        bookableHoleCounts: [18, 9],
        priceOptions: [{ holes: 18, priceCents: 5500 }, { holes: 9, priceCents: 3500 }],
        bookingUrl: "https://mountsnow.quick18.com/teetimes/course/1367/teetime/202609291103?psid=6786&p=0"
      },
      {
        startsAt: "2026-09-29T12:00",
        priceCents: 3500,
        bookingUrl: "https://mountsnow.quick18.com/teetimes/course/1367/teetime/202609291200?psid=6787&p=0"
      }
    ]);
    expect(parseSolitude(html, 4)).toHaveLength(1);
    expect(parseSolitude(html).every((slot) => !slot.bookingUrl.includes("psid=6788"))).toBe(true);
    expect(parseQuick18Slots({
      html, courseId: "solitude", targetDate, players: 2, evidenceUrl,
      providerCourseId: "1367", courseName: "Solitude Links Golf Course"
    })).toHaveLength(2);
    const reversedHeaders = [...solitudeHeaders];
    [reversedHeaders[3], reversedHeaders[4]] = [reversedHeaders[4], reversedHeaders[3]];
    expect(parseSolitude(page(solitudeRow({ reverseRates: true }), "9/29/2026", reversedHeaders))[0]).toMatchObject({
      holes: 18,
      priceCents: 5500,
      priceOptions: [{ holes: 18, priceCents: 5500 }, { holes: 9, priceCents: 3500 }]
    });
  });

  it("rejects ambiguous round rates and mixed or mismatched course identities", () => {
    const sheet = (rows: string) => page(rows, "9/29/2026", solitudeHeaders);
    expect(() => parseSolitude(sheet(solitudeRow({
      eighteen: `<div>$0.00</div><a href="/teetimes/course/1367/teetime/202609291103?psid=6786&amp;p=0">Select</a>`,
      nine: "N/A"
    })))).toThrow(/public rate is ambiguous/u);
    expect(() => parseSolitude(sheet(solitudeRow({
      eighteen: `<div>$55.00 Member Special</div><a href="/teetimes/course/1367/teetime/202609291103?psid=6786&amp;p=0">Select</a>`,
      nine: "N/A"
    })))).toThrow(/public rate is ambiguous/u);
    expect(() => parseSolitude(sheet(solitudeRow({
      eighteen: `<div>$0.00</div><a href="/teetimes/course/1367/teetime/202609291103?psid=6786&amp;p=0">Select</a>`
    })))).toThrow(/public rate is ambiguous/u);
    expect(() => parseSolitude(sheet(solitudeRow({}) + solitudeRow({
      time: "12:00PM", course: "Other Course"
    })))).toThrow(/mixes courses/u);
    expect(() => parseSolitude(sheet(solitudeRow({}) + solitudeRow({
      time: "12:00PM", providerCourseId: "9999"
    })))).toThrow(/mixes provider courses/u);
    expect(() => parse(sheet(solitudeRow({})))).toThrow(/course identity is unbound/u);
    expect(() => parseQuick18Slots({
      html: sheet(solitudeRow({})), courseId: "solitude", targetDate, players: 2,
      evidenceUrl, providerCourseId: "9999", courseName: "Solitude Links Golf Course"
    })).toThrow(/did not corroborate/u);
    expect(() => parseQuick18Slots({
      html: sheet(solitudeRow({})), courseId: "solitude", targetDate, players: 2,
      evidenceUrl, courseName: "Another Golf Club"
    })).toThrow(/does not match the official course/u);
    expect(() => parseQuick18Slots({
      html: sheet(solitudeRow({ course: "Solstice Links" })),
      courseId: "solitude", targetDate, players: 2,
      evidenceUrl, courseName: "Solitude Links Golf Course & Banquet Center"
    })).toThrow(/does not match the official course/u);
    expect(parseQuick18Slots({
      html: sheet(solitudeRow({})), courseId: "solitude", targetDate, players: 2,
      evidenceUrl, courseName: "Solitude Links Golf Course & Banquet Center"
    })).toHaveLength(1);
    expect(isQuick18Metadata({ ...metadata, providerCourseId: "1367" })).toBe(true);
    expect(isQuick18Metadata({ ...metadata, providerCourseId: "wrong" })).toBe(false);
    expect(isQuick18Metadata({ ...metadata, courseName: "" })).toBe(false);
  });

  it("ignores unavailable back-nine products without admitting another course's public inventory", () => {
    const unavailable = solitudeRow({ course: "Back 9", eighteen: "N/A Rate not available for date selected", nine: "N/A" });
    const html = page(unavailable + solitudeRow({}), "9/29/2026", solitudeHeaders);
    expect(parseSolitude(html)).toHaveLength(1);
    expect(() => parseSolitude(page(solitudeRow({ course: "Another Course" }) + solitudeRow({}),
      "9/29/2026", solitudeHeaders))).toThrow(/does not match the official course/u);
  });

  it("enforces persisted course identity during the public read", async () => {
    const html = page(solitudeRow({}), "9/29/2026", solitudeHeaders);
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(html, { status: 200, headers: { "content-type": "text/html" } })
    );
    await expect(fetchQuick18TeeSheet({
      courseId: "solitude",
      date: new Date("2026-09-29T00:00:00.000Z"),
      players: 2,
      metadata: {
        ...metadata,
        courseName: "Solitude Links Golf Course",
        providerCourseId: "9999"
      }
    }, fetchImpl)).rejects.toThrow(/did not corroborate/u);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("reports zero slots for a complete server-rendered empty matrix or explicit no-times row", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(page('<tr><td colspan="4">No tee times available</td></tr>'), { status: 200, headers: { "content-type": "text/html" } })
    );
    await expect(
      fetchQuick18TeeSheet(
        { courseId: "mount-snow", date: new Date("2026-09-29T00:00:00.000Z"), players: 2, metadata },
        fetchImpl
      )
    ).resolves.toEqual({ slots: [], targetDateStatus: "OPEN", bookingWindowEvidence: null });
    expect(parse(page(""))).toEqual([]);
    expect(parse(page(row("8:00<div>AM</div>", "1 to 3 players", "202609290800")), 4)).toEqual([]);
  });

  it("fails closed on a changed date, account page, and unsafe selection links", () => {
    expect(() => parse(page("", "9/30/2026"))).toThrow(/requested date/u);
    expect(() => parse("<html><h1>Sign in</h1></html>")).toThrow(/requested date/u);
    expect(() => parse(page("").replace("</body></html>", ""))).toThrow(/incomplete/u);
    expect(() => parse(page("").replace("</body>", "<div>Loading tee times, please wait</div></body>"))).toThrow(/still loading/u);
    expect(() => parse(page("").replace('id="searchMatrix"', 'id="loading"'))).toThrow(/matrix is missing/u);
    expect(() => parse(page('<tr><td colspan="4">No tee times available</td></tr>').replace("</body>", "<div>Error loading tee times</div></body>"))).toThrow(/still loading/u);
    expect(() => parse(page("").replace("Daily Rate", "Members Daily Rate"))).toThrow(/public rate/u);
    expect(() => parse(page(row(
      "8:00<div>AM</div>",
      "1 to 4 players",
      "202609290800",
      "https://evil.example/teetimes/course/1202/teetime/202609290800?psid=6786&p=0"
    )))).toThrow(/unsafe booking link/u);
    expect(() => parse(page(row(
      "8:00<div>AM</div>",
      "1 to 4 players",
      "202609290800",
      "/account?token=secret"
    )))).toThrow(/unsafe booking link/u);
  });

  it("propagates HTTP and malformed response failures instead of reporting no availability", async () => {
    const request = { courseId: "mount-snow", date: new Date("2026-09-29T00:00:00.000Z"), players: 2, metadata };
    await expect(fetchQuick18TeeSheet(
      request,
      vi.fn<typeof fetch>().mockResolvedValue(new Response("blocked", { status: 403 }))
    )).rejects.toMatchObject({ status: 403 });
    await expect(fetchQuick18TeeSheet(
      request,
      vi.fn<typeof fetch>().mockResolvedValue(new Response("{}", { status: 200, headers: { "content-type": "application/json" } }))
    )).rejects.toMatchObject({ failureClass: "SCHEMA" });
    await expect(fetchQuick18TeeSheet(
      request,
      vi.fn<typeof fetch>().mockResolvedValue(new Response("x".repeat(256_001), { status: 200, headers: { "content-type": "text/html" } }))
    )).rejects.toMatchObject({ failureClass: "SCHEMA" });
  });
});
