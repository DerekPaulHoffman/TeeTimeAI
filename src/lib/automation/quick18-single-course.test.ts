// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { fetchQuick18TeeSheet, isQuick18Metadata } from "@/lib/adapters/quick18";
import { buildBrowserDiscovery, enrichQuick18Discovery } from "./browser-discovery";

const root = "https://rollinggreens.quick18.com/";
const matrix = root + "teetimes/searchmatrix";
const url = "https://www.ctrollinggreens.com/bookteetimes";
const courseName = "Rolling Greens Golf Club";
const date = new Date("2026-12-21T00:00:00Z");
const link = "/teetimes/searchmatrix?teedate=20261221";
const html = `<!doctype html><html><body>
  <div id="be_coursename">Rolling Greens Golf Club</div>
  <input id="SearchForm_CourseId" type="hidden" value="0">
  <input id="SearchForm_Date" value="12/21/2026">
  <div id="searchMatrix"><ul><li class="matrixToday"><a href="${link}">21</a></li></ul>
  <table class="matrixTable"><thead><tr><th>Tee Time</th><th>Players</th>
  <th>Public 9 Holes Walking</th><th>Public 9 Holes Riding</th></tr></thead>
  <tbody></tbody></table></div></body></html>`;
const metadata = { provider: "QUICK18" as const, courseName, bookingBaseUrl: matrix, singleCourseMatrix: true as const };
function inspect(observedUrls = [url, root, matrix], officialLink = root) {
  return buildBrowserDiscovery({ courseId: "rg", courseName, sourceUrl: url, officialCourseWebsite: "http://www.ctrollinggreens.com/",
    officialPage: { url, courseName, linkCandidates: [{ url: officialLink, label: "Tee Times" }] },
    finalUrl: matrix, observedUrls, visibleText: "Tee Time Search: Tee Time Players Public 9 Holes Walking Public 9 Holes Riding" });
}
const reply = (body: string) => vi.fn<typeof fetch>().mockResolvedValue(new Response(body, { headers: { "content-type": "text/html" } }));
describe("public single-course calendars reached from an official tenant link", () => {
  it("learns the exact dated public sheet with no inventory and never treats the filter as an ID", async () => {
    const fetchImpl = reply(html);
    const result = await enrichQuick18Discovery(inspect(), courseName, fetchImpl, date);
    expect(result.status).toBe("LEARNED");
    expect(result.apiMetadata).toEqual(metadata);
    expect(fetchImpl).toHaveBeenCalledWith(matrix + "?teedate=20261221", expect.objectContaining({ method: "GET" }));
    expect(isQuick18Metadata(metadata)).toBe(true);
    expect(isQuick18Metadata({ ...metadata, providerCourseId: "9" })).toBe(false);
    expect(isQuick18Metadata({ ...metadata, courseName: undefined })).toBe(false);
  });
  it("keeps incomplete or uncorroborated chains pending", async () => {
    for (const candidate of [inspect([url, matrix]), inspect([url, root]), inspect(undefined, "https://other.quick18.com/")]) {
      const read = reply(html);
      expect(await enrichQuick18Discovery(candidate, courseName, read, date)).toEqual(candidate);
      expect(read).not.toHaveBeenCalled();
    }
  });
  it("requires the same identity and public day on subsequent checks, even with no rows", async () => {
    for (const body of [html.replace(courseName, "Rolling Meadows Country Club"), html.replace("matrixToday","matrixDay"),
      html.replace("20261221","20261222"), html.replace("12/21","12/20"), html.replaceAll("Public", "Member"),
      html.replace("value=\"0\"", "value=\"2\""), html.replace("<ul>", '<select name="Course"></select><ul>'),
      html.replace("</body>", "Loading tee times</body>"), html.replace("</html>", "")]) {
      const pending = inspect();
      expect(await enrichQuick18Discovery(pending, courseName, reply(body), date)).toEqual(pending);
      await expect(fetchQuick18TeeSheet({ metadata, date, courseId: "rg", players: 2 }, reply(body))).rejects.toThrow();
    }
  });
  it("returns public openings only when a date-bound selection fits the party", async () => {
    const row = '<tr><td>9:00 AM</td><td>1 to 2 Players</td><td><a href="/teetimes/course/45/teetime/202612210900?psid=567&amp;p=0">$30.00</a></td><td></td></tr>';
    const fetchSlots = async (players: number) => (await fetchQuick18TeeSheet({ metadata, date, courseId: "rg", players },
      reply(html.replace("<tbody>", "<tbody>" + row)))).slots;
    expect(await fetchSlots(2)).toMatchObject([{ startsAt: "2026-12-21T09:00", availableSpots: 2 }]);
    expect(await fetchSlots(3)).toEqual([]);
  });
});
