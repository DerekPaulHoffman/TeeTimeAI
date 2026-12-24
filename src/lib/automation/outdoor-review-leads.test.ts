import { expect, it } from "vitest";
import { outdoorReviewLeads } from "./outdoor-review-leads";

it("only hands fresh public calendar leads to the next review", () => {
  const row = { version:4, id:"c"+"a".repeat(24), name:"Town", cycle:3,
    reason:"CHECK_COURSE_IDENTITY", checked:new Date().toISOString(), urls:["https://town.cps.golf/"] };
  expect(outdoorReviewLeads([row,row])).toEqual([{id:row.id, name:"Town", cycle:3, url:row.urls[0]}]);
  expect(outdoorReviewLeads([{...row,urls:[...row.urls,"https://other.cps.golf/"]}])).toEqual([]);
  const url = "https://town.myvscloud.com/webtrac/web/search.html?module=GR&secondarycode=21&numberofholes=18";
  expect(outdoorReviewLeads([{...row, urls:[url]}])).toEqual([expect.objectContaining({url})]);
  for (const change of [{checked:"invalid"},{checked:"2020-01-01"},{version:3},
    {reason:"ACCESS_LIMIT"},{urls:["https://town.cps.golf/?token=value"]},{urls:["https://town.cps.golf.evil/"]}])
    expect(outdoorReviewLeads([{...row,...change}])).toEqual([]);
});
