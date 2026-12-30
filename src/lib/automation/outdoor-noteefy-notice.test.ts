import {expect,it,vi} from "vitest";
import type {Prisma} from "@prisma/client";
import {createLocalReaderCourseVerificationKey} from "../local-reader/course-verification-key";
import {getLocalReaderCourseKey,getLocalReaderJobUrl} from "../local-reader/course-key";
import {noteefyNotice,readerResultTime,validNoteefyRecheck} from "./outdoor-noteefy-recheck";
import {noteefyRecheckDelayMs,outdoorRetryDelay} from "./outdoor-recovery";
import {matchesObservation,observedWatchPlans,sourceObservation} from "./outdoor-source-evidence";
import {currentSourceWatch,sourceWatchPlan} from "./outdoor-watch";

const claimedAt=new Date("2026-12-30T09:00:12.699Z");
const at=(offset:number)=>new Date(+claimedAt+offset);
const url="https://booking.noteefy.app/e/00000000-0000-4000-a000-000000000002";
const day="2026-12-31",courseKey=getLocalReaderCourseKey(url)!;
const bookingUrl=getLocalReaderJobUrl(courseKey,day,2,url),readerVersion="noteefy-rendered-v1";
const c={id:"course",device:"reader",url,name:"Municipal Golf Course",cycle:8,revision:519,
  incident:"incident",search:"prior",changed:at(-60000),updated:at(-80000),failure:at(-90000),upgrade:false};
const job:Parameters<typeof noteefyNotice>[1]={
  id:"job",courseId:c.id,teeSearchId:null,deviceId:c.device,courseKey,bookingUrl,targetDate:day,players:2,readerVersion,
  requiredCapabilityKey:"NOTEEFY_RENDERED",requiredParserVersion:1,sourceContext:null,purpose:"COURSE_VERIFICATION",
  verificationKey:createLocalReaderCourseVerificationKey(c.id,day,2),createdAt:at(-1000),claimedAt,
  completedAt:at(3276),jobExpiresAt:at(180000),resultExpiresAt:at(180000),status:"COMPLETED",
  result:{courseKey,jobId:"job",observedAt:claimedAt.toISOString(),pageUrl:bookingUrl,pageTitle:c.name,
    evidenceAnchor:"SERVER_CLAIM",readerVersion,status:"ACCESS_CHALLENGE",slots:[]},
};
const incident={id:c.incident,status:"NEEDS_HUMAN",cycle:c.cycle,revision:c.revision,
  humanReviewReason:"AUTOMATION_STALLED",failureClass:"CHALLENGE",activeRealSearchCount:0,activeBatchId:null,
  decisionAt:null,resolvedAt:null,resolution:null,nextAttemptAt:null};
const course={id:c.id,isPublic:true,updatedAt:c.updated,monitoringStatus:{state:"ENGINEERING_VERIFICATION_NEEDED"},
  supportIncident:incident};

it("uses the database cutoff when the laptop trails a signed completion by 27 ms",async()=>{
  const db={$queryRaw:vi.fn().mockResolvedValue([{now:at(3300)}])} as unknown as Prisma.TransactionClient;
  expect(noteefyNotice(c,job,at(3249))).toBeUndefined();
  const now=await readerResultTime(db);
  const notice=noteefyNotice(c,job,now)!;
  expect(notice.watch.checked).toBe(+claimedAt);
  expect(notice.watch.next).toBe(+at(12*3600000));
  expect(outdoorRetryDelay({checked:+claimedAt,outcome:notice.watch.reason,fingerprint:"test"})).toBe(noteefyRecheckDelayMs);
  expect(validNoteefyRecheck(c,job,day,c.changed,now)).toBe(false);
  vi.mocked(db.$queryRaw).mockResolvedValue([]);
  await expect(readerResultTime(db)).rejects.toThrow("clock unavailable");
});

it("recovers an unrecorded late notice without extending its deadline or claiming monitoring",async()=>{
  const notice=noteefyNotice(c,job,at(1000000))!;
  const {watch:w,source}=notice;
  const venue={...c,incidentId:c.incident,updatedAt:c.updated};
  const record=sourceObservation(venue,source,w.checked,w.next,"a".repeat(40))!;
  expect(record.outcome).toBe("source_observed");
  expect(matchesObservation(record,w,c.updated)).toBe(true);
  expect(sourceObservation(venue,source,w.checked+1,w.next,"a".repeat(40))).toBeNull();
  expect(sourceObservation(venue,{...source,url:url+"?date="+day},w.checked,w.next,"a".repeat(40))).toBeNull();
  const db={automationRun:{findMany:vi.fn().mockResolvedValue([record])}} as unknown as Prisma.TransactionClient;
  const visible=await observedWatchPlans(db,new Map([[c.id,w]]),[course]);
  expect(currentSourceWatch(visible.get(c.id),course,0)).toMatchObject({checkedAt:claimedAt,nextAt:at(noteefyRecheckDelayMs)});
  expect(currentSourceWatch(w,course,1)).toBeUndefined();
  for(const change of [{revision:520},{activeBatchId:"new-owner"},{decisionAt:at(5000)},{activeRealSearchCount:1},
      {failureClass:"MISSING_SOURCE"},{humanReviewReason:"CAPTCHA_OR_QUEUE"}])
    expect(currentSourceWatch(w,{...course,supportIncident:{...incident,...change}},0)).toBeUndefined();
  expect(noteefyNotice(c,job,at(noteefyRecheckDelayMs-1))?.watch).toEqual(w);
  expect(noteefyNotice(c,job,at(noteefyRecheckDelayMs))).toBeUndefined();
  expect(sourceWatchPlan(w,w.next)).toBeNull();
});

it("never interprets a timeout, another tenant, another user or another course as the same access notice",()=>{
  const result=job.result as Prisma.JsonObject;
  for(const patch of [{result:null},{courseId:"other"},{sourceContext:{other:true}},{deviceId:"other"},
    {verificationKey:null},{teeSearchId:"real"},{targetDate:"2027-01-01"},{createdAt:c.updated},
    {completedAt:job.jobExpiresAt},{result:{...result,pageTitle:"Elsewhere"}},{result:{...result,status:"READER_ERROR"}},
    {result:{...result,pageUrl:bookingUrl.replace("0002?","0003?")}},{result:{...result,jobId:"other"}},
    {result:{...result,status:"NO_AVAILABILITY"}},{result:{...result,evidenceAnchor:"LOCAL"}}])
    expect(noteefyNotice(c,{...job,...patch},at(300000))).toBeUndefined();
});
