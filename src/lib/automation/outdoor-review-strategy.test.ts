import {expect,it} from "vitest";
import {chooseOutdoorWork,openingCheckFingerprint,outdoorRetryDelay,recordOutdoorAttempt,type Attempt} from "./outdoor-recovery";
import {calendarBuild,calendarVersion,outdoorReviewStrategy} from "./outdoor-review-strategy";
import {sourceWatchPlan} from "./outdoor-watch";

const now=Date.parse("2026-12-31T09:00Z");
const venue={id:"course",cycle:2,name:"Municipal Course",address:"1 Park Dr, Example, CT 06066",
  googlePlaceId:"ChIJabcdefghijkl",latitude:41.2,longitude:-73.1,updatedAt:new Date(now-1000),
  website:null,detectedBookingUrl:null,family:"SOURCE_MISSING",identityReview:true,club:null,outdoor:null};
const report={id:venue.id,cycle:venue.cycle,reason:"NO_SITE",version:4,urls:[],checked:new Date(now).toISOString()};
function pick(course:typeof venue,prior?:Attempt) {
  const strategyVersion=outdoorReviewStrategy(course,prior,false);
  return chooseOutdoorWork([{...course,strategyVersion}],[report],prior?{course:prior}:{},calendarBuild,now+600000);
}

it("reopens just the corrected place lookup at the next tick, without claiming a watch or proof",()=>{
  const first=pick(venue)[0];
  expect(first.fingerprint).not.toContain(venue.googlePlaceId);
  expect(first.fingerprint).not.toContain(venue.address);
  for(const outcome of ["NO_CORROBORATED_VENUE","PLACE_IDENTITY_CHANGED"]) {
    const prior={...recordOutdoorAttempt(undefined,first.fingerprint,outcome,now),unchangedAttempts:4};
    expect(outdoorRetryDelay(prior)).toBe((outcome==="NO_CORROBORATED_VENUE"?7:1)*86400000);
    expect(pick(venue,prior)).toEqual([]);
    expect(pick({...venue,updatedAt:new Date(now+1),googlePlaceId:"places/"+venue.googlePlaceId},prior)).toEqual([]);
    for(const change of [{googlePlaceId:"ChIJotherplaceid"},{address:"2 Park Dr, Example, CT 06066"},
      {name:"Meadow Municipal Course"},{latitude:41.25},{longitude:-73.2}]) {
      const corrected={...venue,...change,updatedAt:new Date(now+1)};
      const [retry]=pick(corrected,prior);
      expect(retry.fingerprint).not.toEqual(first.fingerprint);
      const result=recordOutdoorAttempt(prior,retry.fingerprint,outcome,now+600000);
      expect(result.unchangedAttempts).toBe(1);
      expect(sourceWatchPlan({courseId:venue.id,incidentId:"incident",cycle:venue.cycle,revision:1,
        reason:outcome,checked:result.checked,next:result.checked+outdoorRetryDelay(result)},result.checked)).toBeNull();
      expect(pick(corrected,result)).toEqual([]);
    }
  }
});

it("preserves unchanged pre-upgrade deadlines and cannot reuse a legacy failure after an edit",()=>{
  const [legacy]=chooseOutdoorWork([{...venue,strategyVersion:"1.13.48-identity-v1"}],[report],{},calendarBuild,now);
  const prior={...recordOutdoorAttempt(undefined,legacy.fingerprint,"PLACE_WITHOUT_WEBSITE",now),
    sourceReview:1 as const,unchangedAttempts:2};
  expect(pick(venue,prior)).toEqual([]);
  expect(pick({...venue,updatedAt:new Date(now+1),address:"12 Main St, Example, CT 06066"},prior)).toHaveLength(1);
  expect(pick(venue,{...prior,fingerprint:"corrupt"})).toHaveLength(1);
  expect(pick({...venue,identityReview:false})[0].strategyVersion).toBeUndefined();
});

it("reviews a skipped public rates tab once and then resumes the normal sign-in delay",()=>{
  const c={...venue,website:"https://course.example/",identityReview:false};
  const saved={...report,reason:"SIGN_IN_LINK"};
  const before=chooseOutdoorWork([{...c,strategyVersion:calendarVersion+"-public-details-rates-v5"}],
    [saved],{},calendarBuild,now)[0];
  const first=recordOutdoorAttempt(undefined,before.fingerprint,"SIGN_IN_LINK",now);
  const read=(prior:Attempt)=>chooseOutdoorWork([{...c,strategyVersion:outdoorReviewStrategy(c,prior,false)}],
    [saved],{course:prior},calendarBuild,now+600000);
  const [next]=read(first);
  expect(next.fingerprint).not.toBe(first.fingerprint);
  expect(read(recordOutdoorAttempt(first,next.fingerprint,"SIGN_IN_LINK",now+1000))).toEqual([]);
});

it("rechecks missed CPS booking links once while preserving unrelated signed barriers",()=>{
  const course={...venue,family:"CPS",website:"https://course.example/",identityReview:false,
    detectedBookingUrl:"https://town.cps.golf/"};
  const [first]=chooseOutdoorWork([{...course,strategyVersion:"1.13.50-calendar-v5"}],[report],{},calendarBuild,now);
  const attempt=(outcome:string)=>recordOutdoorAttempt(undefined,first.fingerprint,outcome,now);
  const retry=(old:Attempt)=>chooseOutdoorWork([{...course,strategyVersion:outdoorReviewStrategy(course,old,false)}],
    [report],{course:old},calendarBuild,now+600000);
  const [fresh]=retry(attempt("CHECK_NEW_BOOKING_LINK"));
  expect(fresh).toBeDefined();
  for(const outcome of ["CHECK_NEW_BOOKING_LINK","READER_UNCONFIRMED","READER_ACCESS_CHALLENGE","EMAIL_VERIFICATION_REQUIRED"])
    expect(retry(recordOutdoorAttempt(undefined,fresh.fingerprint,outcome,now))).toEqual([]);
  expect(retry(attempt("READER_ACCESS_CHALLENGE"))).toEqual([]);
  expect(retry(attempt("EMAIL_VERIFICATION_REQUIRED"))).toEqual([]);
});

it("preserves independent calendar, directory and access delays across reader upgrades",()=>{
  const c={...venue,website:"https://course.example/",identityReview:false};
  const old={checked:now,fingerprint:"prior",outcome:"SIGN_IN_LINK"};
  expect(calendarBuild).toBe("1.13.48-calendar-v3");
  expect(outdoorReviewStrategy(c,old,false)).toBe("1.13.48-public-details-rates-v6");
  expect(outdoorReviewStrategy(c,{...old,outcome:"PHONE"},false)).toBe("1.13.48-tee-instructions-v2");
  const lead={...old,outcome:"CHECK_NEW_BOOKING_LINK"};
  expect(outdoorReviewStrategy({...c,detectedBookingUrl:"https://www.driverpos.io/abc/sign-in"},lead,false))
    .toBe("1.13.48-retired-login-v1");
  expect(outdoorReviewStrategy(c,lead,false)).toBeUndefined();
  expect(outdoorReviewStrategy({...c,family:"CPS"},undefined,false)).toBe("1.13.50-calendar-v5");
  expect(outdoorReviewStrategy({...c,address:"1 Park Dr, Albuquerque, NM 87110, USA"},undefined,false))
    .toBe("1.13.49-calendar-v3");
  expect(outdoorReviewStrategy(c,old,true)).toBe("noteefy-public-header-v2");
  const sheet={url:"https://calendar.example/",cycle:3,incidentStatus:"RESOLVED"};
  expect(JSON.parse(openingCheckFingerprint(sheet,calendarVersion))).toEqual(["openings",3,sheet.url,"1.13.48"]);
})
