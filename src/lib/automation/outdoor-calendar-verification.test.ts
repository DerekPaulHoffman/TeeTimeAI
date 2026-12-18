import { describe, expect, it } from "vitest";
import { exactPublicSheet } from "./outdoor-calendar-verification";

describe("shared golf calendars", () => {
  const page = new URL(
    "https://golfwithaccess.com/course/example-golf/reserve-tee-time?filterFacilities=north&filterFacilities=north-back",
  );
  const row =
    '{id:"11111111-1111-4111-8111-111111111111",name:"North",facilityName:"Example Golf",slug:"north",holeCount:18,isBookable:!0,';
  const back = row
    .replace('"North"', '"North - Back 9"')
    .replace('"north"', '"north-back"')
    .replace("18", "9");
  it("binds only the full course and retains no session data", () => {
    expect(exactPublicSheet(back + row, "North Golf Course", page)).toEqual({
      provider: "GOLF_WITH_ACCESS",
      bookingBaseUrl: page.origin + page.pathname,
      courseIds: ["11111111-1111-4111-8111-111111111111"],
    });
  });
  it.each([
    row + row,
    back,
    row.replace("Example Golf", "Other Club"),
    row.replace('"north"', '"south"'),
    row.replace("!0", "!1"),
  ])("rejects ambiguous, disabled or mismatched selections %#", (html) => {
    expect(exactPublicSheet(html, "North Golf Course", page)).toBeNull();
  });
});
