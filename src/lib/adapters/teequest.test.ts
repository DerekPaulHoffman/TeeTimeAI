import { expect, it } from "vitest";
import {
  fetchTeeQuest,
  identifyTeeQuest,
  isTeeQuestMetadata,
} from "./teequest";
const url = "https://bookateetime.teequest.com/course/48";
const html = `<input type="radio" name="selectedCourse" checked id="course_48_1" value="48-1"><label for="course_48_1">Swope Memorial</label>
<input checked name="selectedHoles" value="18"><input id="teeDate" value="12/19/2026"><div id="search" data-initial-players="2">Booking as Public</div>
<div id="teeTimes"><div class="tee-time" data-date-time="202612191030" data-available="3"></div></div>123 Main Road, Kansas City, MO 64132`;
const metadata = {
  provider: "TEEQUEST",
  bookingBaseUrl: url,
  label: "Swope Memorial",
  holes: 18,
  sheet: "48-1",
} as const;
const input = {
  metadata,
  courseId: "test",
  players: 2,
  date: new Date("2026-12-19"),
};
const read = (body: string) => async () => new Response(body);
it("requires matching public course and street address", async () => {
  const name = "Swope Memorial Golf Course";
  expect(
    await identifyTeeQuest(
      url,
      name,
      "123 Main Rd, Kansas City, MO 64132",
      read(html),
    ),
  ).toEqual(metadata);
  expect(
    await identifyTeeQuest(
      url,
      name,
      "124 Main Rd, Kansas City, MO 64132",
      read(html),
    ),
  ).toBeUndefined();
  expect(isTeeQuestMetadata({ ...metadata, label: "Indoor Simulator" })).toBe(
    false,
  );
  expect(isTeeQuestMetadata({ ...metadata, sheet: "49-1" })).toBe(false);
});

const street = "123 Main Road, Kansas City, MO 64132";
function identify(address: string, body: string) {
  return identifyTeeQuest(url, "Swope Memorial Golf Course", address, read(body));
}
it.each([
  ["123 Main Rd, Kansas City, MO 64132, USA", "<address>123 Main Road<br>Kansas City, MO 64132</address>"],
  ["123 Main Drive, Kansas City, MO 64132", "123 Main Dr., Kansas City, MO 64132-1234"],
  ["123 Main St, Kansas City, MO 64132", "<span>123 Main Street</span>, Kansas City, MO&nbsp;64132"],
  ["24403 E Sprague Ave, Liberty Lake, WA 99019, USA", "<p>24403 E. Sprague Avenue, Liberty Lake, WA 99019</p>"],
  ["24403 E Sprague Ave, Liberty Lake, WA 99019, USA", "<p>24403 East Sprague Avenue, Liberty Lake, WA 99019</p>"],
  ["2210 E Hangman Valley Rd, Spokane, WA 99223, USA", "2210 East Hangman Valley Road, Spokane, WA 99223, USA"],
  ["2210 E Hangman Valley Rd, Spokane, WA 99223, USA", "2210 E Hangman Valley Road, Spokane, WA 99223, USA"],
])("accepts a complete visible postal address for %s", async (target, shown) => {
  expect(await identify(target, html.replace(street, shown))).toEqual(metadata);
});

it.each(["West ","","Northeast ","East East "])("retains the direction of the numbered street against %s",async dir=>{
  const target="24403 E Sprague Ave, Liberty Lake, WA 99019, USA";
  const shown="24403 "+dir+"Sprague Avenue, Liberty Lake, WA 99019";
  expect(await identify(target,html.replace(street,shown))).toBeUndefined();
});

it.each([
  "1" + street, "A" + street, "<span>1</span><span>123</span> Main Road, Kansas City, MO 64132",
  "1<script>old location</script>" + street, "1<span hidden>0</span>" + street,
  street.replace("123", "123A"), street.replace("Road", "Drive"), street.replace("City", "State"),
  street.replace("MO", "KS"), street.replace("64132", "64133"), street + "1", street + "-123",
  street + "X", street.replace("123", "12<span hidden>3</span>"),
  street.replace("City", '<span style="display: none">City</span>'),
  street.replace("64132", '64<span aria-hidden="true">132</span>'),
  '<span hidden>' + street + "</span>", '<section inert><p>' + street + "</p></section>",
  '<div class="other d-none">' + street + "</div>", '<address style="opacity:0!important">' + street + "</address>",
  '<address style="visibility: hidden">' + street + "</address>", "<!--" + street + "-->",
  "<script>" + street + "</script>", "<style>" + street + "</style>", "<noscript>" + street + "</noscript>",
  "<template>" + street + "</template>", '<input value="' + street + '">',
  "<address>124 Main Road, Kansas City, MO 64132</address><footer>" + street + "</footer>",
  street + "<p>200 Other St, Seattle, WA 98101</p>",
])("rejects a partial, hidden or competing address %#", async shown => {
  expect(await identify(street, html.replace(street, shown))).toBeUndefined();
});

it.each([
  html.replace("<label ", "<label hidden "),
  html.replace("</label>", '<span> - Other course</span></label>'),
  html + '<label for="course_48_1">A different course</label>',
  html + '<input type="radio" name="selectedCourse" id="course_48_2" value="48-2"><label for="course_48_2">Other</label>',
])("does not borrow an address for a hidden or ambiguous course selection %#", async body => {
  expect(await identify(street, body)).toBeUndefined();
});
it("does not accept public access only present in page code", async () => {
  const gated = html.replace("Booking as Public","Please log in<script>Booking as Public</script>");
  await expect(fetchTeeQuest(input, read(gated))).rejects.toThrow("different public search");
});
it("returns only available public slots with the official landing link", async () => {
  const r = await fetchTeeQuest(input, read(html));
  expect(r.slots).toMatchObject([
    {
      startsAt: "2026-12-19T10:30",
      availableSpots: 3,
      bookingUrl: url,
      holes: 18,
    },
  ]);
  expect(
    (
      await fetchTeeQuest(
        input,
        read(html.replace('available="3"', 'available="1"')),
      )
    ).slots,
  ).toEqual([]);
});
it.each([
  "12/19/2026",
  "data-initial-players",
  "selectedHoles",
  "Swope Memorial",
  "Booking as Public",
  "checked",
  "20261219",
])("rejects a changed %s", async (key) => {
  await expect(
    fetchTeeQuest(input, read(html.replace(key, "invalid"))),
  ).rejects.toThrow();
});
