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
