// @vitest-environment node
import {expect,it} from "vitest";
import {currentOutdoorReviews,sourceReviewKey} from "./outdoor-current-reviews";

const website="https://course.example/tee-times";
const checked="2026-12-20T12:00:00.000Z",now=Date.parse(checked);
const course={id:"course",cycle:4,website};
const link="https://booking.noteefy.app/e/4319acff-db94-42b0-98ca-82f058fc5526";
const report={id:course.id,cycle:course.cycle,version:4,checked,reason:"CHECK_COURSE_IDENTITY",urls:[link],sourceWebsite:website};

it("does not advance the deadline or suppress discovery with a lead from a replaced official website",()=>{
  const current=currentOutdoorReviews([report],now);
  const key=sourceReviewKey(course);
  expect(current.leads.get(key)).toBe(link);
  expect(current.sheets.get(key)).toEqual([link]);
  for(const change of [{website:"https://new.example/"},{website:website+"/other"},{website:null},{cycle:5},{id:"another"}]) {
    const other=sourceReviewKey({...course,...change});
    for(const entries of [current.reviews,current.leads,current.sheets])expect(entries.has(other)).toBe(false);
  }
});
it("keeps mixed provider evidence for fresh discovery without picking one cached shortcut",()=>{
  const key=sourceReviewKey(course);
  for(const urls of [[link,"https://town.cps.golf/"],
    ["https://golfwithaccess.com/course/sample/reserve-tee-time?filterFacilities=sample","https://course.example/guests"]]) {
    const current=currentOutdoorReviews([{...report,urls}],now);
    expect(current.leads.has(key)).toBe(false);
    expect(current.sheets.get(key)).toEqual(urls);
    expect(current.reviews.get(key)?.urls).toEqual(urls);
  }
});
it("drops stale, conflicting and unbound reports but permits a fresh new source",()=>{
  for(const change of [{sourceWebsite:null},{sourceWebsite:undefined},{sourceWebsite:"https://user@course.example/"},
    {version:3},{checked:new Date(now+1).toISOString()},{checked:new Date(now-86400000).toISOString()}]) {
    expect(currentOutdoorReviews([{...report,...change}],now).leads.size).toBe(0);
  }
  expect(currentOutdoorReviews([report,{...report,urls:[]}],now).reviews.size).toBe(0);
  const newer={...report,sourceWebsite:"https://new.example/",reason:"CHECK_WALK_IN",urls:[]};
  expect(currentOutdoorReviews([report,newer],now).reviews.get(sourceReviewKey({...course,website:newer.sourceWebsite}))).toEqual(newer);
});
