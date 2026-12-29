import { describe, expect, it } from "vitest";
import { exactPublicSheet, findNamedReader, linkedClubPage } from "./outdoor-calendar-verification";

it("rediscovers an explicitly public, named calendar on the exact membership overview",async()=>{
  const site="https://town.example/",name="Town Golf Course",url="https://town.cps.golf/";
  const home='<h1>Town Golf Course</h1><a href="/membership">Membership</a>';
  const html='<h1>Town Golf Course</h1>Public play <a href="'+url+'">Book Tee Times</a>';
  const check=(body:string,landing=site+"membership")=>findNamedReader(home,site,name,async target=>{
    expect(target).toBe(site+"membership");
    return {html:body,finalUrl:landing};
  });
  expect(await check(html)).toEqual({family:"CPS",url});
  expect(await check(html,site+"member-login")).toBeNull();
  for(const bad of [html.replace("Public play","Members only"),html.replace("Town","Other"),
      html+" Private club",html+'<a href="/other">Tee Times</a>'])
    expect(await check(bad)).toBeNull();
});

describe("municipal club calendars", () => {
  const venue = { id: "test", name: "North Golf Course", address: "123 Main St, Town, CO 80001, USA", website: "https://town.example/" };
  const page = venue.website + "north/";
  const html = `<h2>North Golf Course</h2><p>123 Main St<br>Town, CO 80001</p>
    <a href="https://app.membersports.com/custom/12/34/19">Book a Tee Time</a>
    <a href="http://app.membersports.com/book-linked-clubs-tee-time/12/34/1">Book A Tee Time</a>`;
  it("corroborates both published group identifiers and the physical facility", () => {
    expect(linkedClubPage(html, page, venue)?.bookingUrl).toBe("https://app.membersports.com/tee-times/12/34/0/1/0");
  });
  it.each([html.replace("North", "South"), html.replace("123", "9123"),
    html.replace("12/34", "12/55"), html.replace("https:", "http:"),
    html + '<a href="https://other.example/">Book A Tee Time</a>'])("rejects conflicting evidence %#", input => {
    expect(linkedClubPage(input, page, venue)).toBeUndefined();
  });
});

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
