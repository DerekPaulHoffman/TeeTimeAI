import { expect, it } from "vitest";
import { reviewedRound } from "./reviewed-outdoor-round";

const old = "https://city.myvscloud.com/webtrac/web/search.html?module=GR&secondarycode=10";
const url = old + "&numberofholes=9";
const saved = { provider:"WEBTRAC", courseCode:"10", bookingBaseUrl:old };
it("keeps the reviewed course and round together", () => {
  expect(reviewedRound(url,old,saved)).toMatchObject({code:"10",holes:9});
  expect(reviewedRound(url,null,null)).toMatchObject({code:"10",holes:9});
});
it("rejects mixed tenants, courses, rounds and ambiguous query parameters", () => {
  for (const other of [url.replace("city.","park."),url.replace("=10","=11"),url+"&secondarycode=1",old])
    expect(reviewedRound(other,old,saved)).toBeNull();
  expect(reviewedRound(url,old,{...saved,roundHoles:18})).toBeNull();
});
