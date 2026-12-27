import { expect, it } from "vitest";
import { outdoorReviewLeads, outdoorEvidenceObservation } from "./outdoor-review-leads";

it("does not advance the change time when only the numbered sheet tab spelling changes",()=>{
  const url="https://foreupsoftware.com/index.php/booking/12345/789#teetimes",other=url.replace("#teetimes","#/teetimes");
  const checked="2030-01-02T00:00:00Z",changedAt="2030-01-01T00:00:00Z";
  const row={reason:"CHECK_COURSE_IDENTITY",urls:[other]};
  for(const urls of [[url],[url,other],[other,url,url]]){
    const prior={...row,urls,changedAt};
    expect(outdoorEvidenceObservation(row,prior,checked)).toEqual({
      evidenceKey:JSON.stringify([row.reason,[other]]),changedAt});
    expect(outdoorEvidenceObservation({...row,urls:[url.replace("/789","/790")]},prior,checked).changedAt).toBe(checked);
    expect(outdoorEvidenceObservation({...row,reason:"RESERVATIONS_PAUSED"},prior,checked).changedAt).toBe(checked);
  }
});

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

it("preserves a stable observation through daily refreshes and incident cycles, but dates same-URL reopening", () => {
  const urls=["https://town.cps.golf/"];
  const open={reason:"CHECK_COURSE_IDENTITY",urls};
  const paused={reason:"RESERVATIONS_PAUSED",urls};
  const first=outdoorEvidenceObservation(open,undefined,"2026-12-01T00:00:00Z");
  expect(first.changedAt).toBeNull();
  const closed=outdoorEvidenceObservation(paused,{...open,...first},"2026-12-02T00:00:00Z");
  const reopened=outdoorEvidenceObservation(open,{...paused,...closed},"2026-12-03T00:00:00Z");
  expect(reopened.evidenceKey).toBe(first.evidenceKey);
  expect(reopened.changedAt).toBe("2026-12-03T00:00:00Z");
  expect(outdoorEvidenceObservation(open,{...open,...reopened},"2026-12-04T00:00:00Z")).toEqual(reopened);
  const row={version:4,id:"c"+"a".repeat(24),name:"Town",cycle:7,...open,...reopened,
    checked:"2026-12-04T00:00:00Z"};
  expect(outdoorReviewLeads([row],Date.parse(row.checked))).toEqual([
    {id:row.id,name:row.name,cycle:7,url:urls[0],...reopened},
  ]);
  expect(outdoorReviewLeads([{...row,...paused}],Date.parse(row.checked))).toEqual([]);
  expect(outdoorReviewLeads([{...row,urls:[...urls,"https://unverified.example/tee-times"]}],Date.parse(row.checked))).toEqual([]);
});

it("hands a new public provider to generic investigation only with current source evidence",()=>{
  const hints={reason:"CHECK_COURSE_IDENTITY",urls:["https://public-booking.example/"]};
  const row={version:4,navigationVersion:2,id:"c"+"a".repeat(24),name:"Town",cycle:2,
    sourceWebsite:"https://town.example/",...hints,
    ...outdoorEvidenceObservation(hints,undefined,new Date().toISOString()),checked:new Date().toISOString()};
  expect(outdoorReviewLeads([row])).toEqual([expect.objectContaining({url:hints.urls[0],sourceWebsite:row.sourceWebsite})]);
  expect(outdoorReviewLeads([{...row,navigationVersion:1}])).toEqual([]);
  for(const url of ["https://public-booking.example/sign-in","https://user:pass@public-booking.example/",
    "https://public-booking.example/tee-times?token=secret","http://public-booking.example/"]) {
    const changed={reason:hints.reason,urls:[url]};
    expect(outdoorReviewLeads([{...row,...changed,...outdoorEvidenceObservation(changed,undefined,row.checked)}])).toEqual([]);
  }
});
