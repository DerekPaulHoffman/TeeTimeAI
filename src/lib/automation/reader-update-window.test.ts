import { expect, it } from "vitest";
import { browserFamily, calendars } from "@/lib/simulators/browser-calendar";
import { calendarPreflightDelay, calendarRetryBeyondWait, calendarWindow, freshMaintenanceHeartbeat, managedCalendarLease, ownsReaderWindow, readerCalendarQueries, readerWindowStep } from "./reader-update-window";
import { HISTORY_LEASE_MS } from "./course-history-lease";
import manifest from "../../../tools/local-chrome-reader/manifest.json";
import { completedDispatch } from "./responder-dispatch-evidence";

const target="a".repeat(40), old="b".repeat(40), now=Date.parse("2026-12-24T08:00:00Z");
it("keeps the latest matching Chrome heartbeat when the desktop clock trails production",()=>{
  const desktop=new Date("2026-12-28T16:06:54.610Z");
  const heartbeat={lastSeenAt:new Date("2026-12-28T16:06:55.683Z")};
  const db=new Date("2026-12-28T16:06:55.968Z");
  expect(readerCalendarQueries(desktop).chrome).toEqual({
    where:{readerVersion:manifest.version,buildId:"chrome-extension-"+manifest.version},
    orderBy:{lastSeenAt:"desc"}, select:{lastSeenAt:true,deviceId:true},
  });
  expect(freshMaintenanceHeartbeat(heartbeat,db)).toBe(true);
  expect(freshMaintenanceHeartbeat(heartbeat,desktop)).toBe(false);
});

it("requires a signed heartbeat within the last two minutes of database time",()=>{
  const db=new Date(now);
  expect(freshMaintenanceHeartbeat({lastSeenAt:new Date(now-120000)},db)).toBe(true);
  for(const lastSeenAt of [new Date(now-120001),new Date(now+1),new Date(NaN)]){
    expect(freshMaintenanceHeartbeat({lastSeenAt},db)).toBe(false);
  }
  expect(freshMaintenanceHeartbeat(null,db)).toBe(false);
  expect(freshMaintenanceHeartbeat({lastSeenAt:db},undefined)).toBe(false);
});

const at=new Date(now-30000);
const worker={desiredState:"ACTIVE" as const,lastStartedAt:new Date(+at-2000),lastCompletedAt:at,
  runnerVersion:target,lastOutcome:completedDispatch};
const receipt={id:"responder-dispatch-completed-v1-"+(+at),startedAt:at,completedAt:at,
  ownerThreadId:"parent",runtimeVersion:target,outcome:completedDispatch,status:"COMPLETED" as const};

it("requires the latest successful all-course tick and the same native parent",()=>{
  expect(ownsReaderWindow(worker,receipt,"parent",target,now)).toBe(true);
  expect(ownsReaderWindow(null,receipt,"parent",target,now)).toBe(false);
  expect(ownsReaderWindow(worker,null,"parent",target,now)).toBe(false);
  expect(ownsReaderWindow(worker,receipt,"sibling",target,now)).toBe(false);
  expect(ownsReaderWindow(worker,receipt,"parent",old,now)).toBe(false);
  expect(ownsReaderWindow(worker,receipt,"parent",target,now+420000)).toBe(false);
  for(const patch of [{runnerVersion:old},{desiredState:"PAUSED" as const},{lastOutcome:"failed"},
    {lastStartedAt:new Date(now)},{lastCompletedAt:null}]){
    expect(ownsReaderWindow({...worker,...patch},receipt,"parent",target,now)).toBe(false);
  }
  for(const patch of [{runtimeVersion:old},{ownerThreadId:null},{id:"earlier"},{completedAt:null},
    {startedAt:new Date(now)},{outcome:"other"},{status:"RUNNING" as const}]){
    expect(ownsReaderWindow(worker,{...receipt,...patch},"parent",target,now)).toBe(false);
  }
});

const rows=[2,60,95,115,150].map(age=>({monitoringState:"HEALTHY",publicCalendar:{
  readerVersion:old,observedAt:new Date(now-age*1000),failure:null,leaseExpiresAt:null}}));

it("scopes freshness to managed offerings without filtering out missing or failed calendars",()=>{
  const {offerings,lease}=readerCalendarQueries(new Date(now));
  expect(offerings.where).toEqual({
    kind:"SIMULATOR",active:true,publicAccessStatus:"PUBLIC",monitoringMode:"AUTOMATIC",
    providerFamilyKey:browserFamily,bookingUrl:{in:Object.values(calendars).map(c=>c.booking)},
  });
  expect(lease.where).toEqual({leaseExpiresAt:{gt:new Date(now)}});
  expect(offerings.take).toBe(9);
  for(const drained of [false,true]){
    expect(calendarWindow(rows,old,now,drained,{offeringId:"archived"})).toBe(false);
    expect(calendarWindow([...rows,{monitoringState:"HEALTHY",publicCalendar:null}],old,now,drained,null)).toBe(false);
    expect(calendarWindow([...rows,{...rows[0],monitoringState:"FAILED"}],old,now,drained,null)).toBe(false);
    expect(calendarWindow(Array(offerings.take).fill(rows[0]),old,now,drained,null)).toBe(false);
  }
});

it("defers maintenance early only for a failed calendar whose next read cannot start during the wait",()=>{
  const retry=new Date(now+180000),clock=new Date(now);
  const failed={...rows[0].publicCalendar,failure:"CALENDAR",nextCheckAt:retry};
  expect(readerCalendarQueries(clock).offerings.select.publicCalendar.select.nextCheckAt).toBe(true);
  expect(calendarRetryBeyondWait([{publicCalendar:null},{publicCalendar:failed}],clock,120000)).toBe(true);
  expect(calendarRetryBeyondWait([{publicCalendar:failed}],clock,180000)).toBe(false);
  expect(calendarRetryBeyondWait([{publicCalendar:{...failed,failure:null}}],clock,120000)).toBe(false);
  expect(calendarRetryBeyondWait([{publicCalendar:{...failed,leaseExpiresAt:retry}}],clock,120000)).toBe(false);
  expect(calendarWindow([{monitoringState:"HEALTHY",publicCalendar:failed}],old,now,false,null)).toBe(false);
});

it("can observe a complete healthy cycle without extending dispatch ownership",()=>{
  const ready=(ms:number)=>rows.map((row,i)=>({...row,publicCalendar:{...row.publicCalendar,
    observedAt:new Date(now+ms-i*10000),nextCheckAt:new Date(now+ms+180000-i*10000)}}));
  const older=ready(-90000);
  const checkAt=now+135000;
  expect(calendarWindow(older,old,checkAt,false,null)).toBe(false);
  expect(calendarPreflightDelay(older,now,at,checkAt,new Date(checkAt),true)).toBe(4000);
  const refreshed=ready(140000);
  expect(calendarWindow(refreshed,old,now+150000,false,{offeringId:"leased"})).toBe(false);
  expect(calendarWindow(refreshed,old,now+150000,false,null)).toBe(true);
  expect(calendarWindow(refreshed,old,now+175000,true,null)).toBe(true);
  expect(calendarWindow(refreshed,old,now+330000,true,null)).toBe(false);
  expect(calendarPreflightDelay(older,now,at,now+225000,new Date(now+225000),true)).toBe(0);
  expect(calendarPreflightDelay(older,now,new Date(now-320000),now+9000,new Date(now+9000),true)).toBe(1000);
  expect(calendarPreflightDelay(older,now,new Date(now-320000),now+10000,new Date(now+10000),true)).toBe(0);
  expect(ownsReaderWindow({...worker,lastStartedAt:new Date(checkAt)},receipt,"parent",target,checkAt)).toBe(false);
});

it("reduces idle queries and stops waiting if a failed read cannot recover before the deadline",()=>{
  const upcoming=(ms:number,failure:string|null=null)=>({publicCalendar:{
    nextCheckAt:new Date(now+ms),failure,leaseExpiresAt:null}});
  const poll=(list:ReturnType<typeof upcoming>[])=>calendarPreflightDelay(list,now,at,now,new Date(now),false);
  expect(poll([upcoming(60000),upcoming(28000)])).toBe(15000);
  expect(poll([upcoming(10000),upcoming(12000)])).toBe(10000);
  expect(poll([upcoming(1000)])).toBe(4000);
  expect(poll([upcoming(250000,"TIMEOUT")])).toBe(0);
  expect(poll([])).toBe(0);
  expect(poll(Array(9).fill(upcoming(30000)))).toBe(0);
});

it("waits on a single identified calendar without granting idle authority",()=>{
  const clock=new Date(now), lease={offeringId:"berlin"};
  const busy={id:"berlin",publicCalendar:{leaseExpiresAt:new Date(now+10000)}};
  const idle={id:"other",publicCalendar:{leaseExpiresAt:null}};
  expect(readerCalendarQueries(clock).offerings.select.id).toBe(true);
  expect(managedCalendarLease([busy,idle],lease,clock)).toBe(true);
  expect(calendarWindow(rows,old,now,false,lease)).toBe(false);
  expect(managedCalendarLease([busy,idle],null,clock)).toBe(false);
  expect(managedCalendarLease([busy,idle],{offeringId:"archived"},clock)).toBe(false);
  expect(managedCalendarLease([busy,{...busy,id:"other"}],lease,clock)).toBe(false);
  expect(managedCalendarLease([{...busy,publicCalendar:null}],lease,clock)).toBe(false);
  expect(managedCalendarLease([busy],lease,new Date(now+10000))).toBe(false);
  expect(managedCalendarLease([busy],lease,new Date(NaN))).toBe(false);
  expect(managedCalendarLease([busy,...Array(8).fill(idle)],lease,clock)).toBe(false);
});

it("allows two slow acknowledgments and all calendar slots without relaxing the post-drain deadline",()=>{
  const earlier=rows.map(row=>({...row,publicCalendar:{...row.publicCalendar,
    observedAt:new Date(Math.min(now,+row.publicCalendar.observedAt+15000))}}));
  expect(calendarWindow(earlier,old,now,false,null,true)).toBe(true);
  expect(calendarWindow(earlier,old,now+1,false,null,true)).toBe(false);
  expect(calendarWindow(earlier,old,now+45000,true,null)).toBe(true);
  expect(calendarWindow(earlier,old,now+45001,true,null)).toBe(false);
  expect(calendarWindow(rows,old,now,false,null)).toBe(true);
  expect(calendarWindow(rows,old,now,false,null,true)).toBe(false);
  expect(calendarWindow(rows,old,now+6000,false,null)).toBe(false);
  expect(calendarWindow(rows,old,now+25000,true,null)).toBe(true);
  expect(calendarWindow(rows,old,now+40000,true,null)).toBe(false);
  expect(calendarWindow([],old,now,false,null)).toBe(false);
  expect(calendarWindow(Array(5).fill(rows[4]),old,now,false,null)).toBe(false);
  for(const patch of [{leaseExpiresAt:new Date(now+10000)},{readerVersion:target},{observedAt:null},
    {observedAt:new Date(now+1000)},{failure:"timed out"}]){
    const row={...rows[0],publicCalendar:{...rows[0].publicCalendar,...patch}};
    expect(calendarWindow([...rows.slice(1),row],old,now,true,null)).toBe(false);
    expect(calendarWindow([...earlier.slice(1),row],old,now,false,null)).toBe(false);
  }
});

const deviceId="current-browser";
const job = {
  id:"background",deviceId,purpose:"COURSE_HISTORY" as const,status:"LEASED" as const,
  players:2,teeSearchId:null,scheduleVersion:null,verificationKey:null,resumeFromScheduleVersion:null,
  resumeScheduleVersion:null,claimedAt:new Date(now-1000),leaseExpiresAt:new Date(now-1000+HISTORY_LEASE_MS),
  jobExpiresAt:new Date(now+300000),completedAt:null,
};
const ready:Parameters<typeof readerWindowStep>[0]={
  worker,receipt,owner:"parent",target,installed:old,started:now,now,databaseTime:new Date(now),
  chrome:{deviceId,lastSeenAt:new Date(now-500)},drained:false,requireCalendar:false,workActive:false,
  jobs:[],calendarLease:null,offerings:rows.slice(0,3).map((row,i)=>({
    ...row,id:String(i),publicCalendar:{...row.publicCalendar,nextCheckAt:new Date(now+30000)},
  })),
};
const done = { ...job,status:"COMPLETED" as const,completedAt:new Date(now+3000),leaseExpiresAt:null };

it("prefers a fresh slot without permanently excluding staggered calendars",()=>{
  const staggered={...ready,offerings:rows.map((r,i)=>({ ...r,id:String(i),
    publicCalendar:{...r.publicCalendar,nextCheckAt:new Date(now+30000)} }))};
  expect(readerWindowStep(staggered)).toEqual({wait:15000});
  expect(readerWindowStep({...staggered,started:now-60000})).toBe("IDLE");
  expect(readerWindowStep({...staggered,started:now-60000,now:now+6000})).not.toBe("IDLE");
});

it("rechecks one detached history lease and all permissions before an update",()=>{
  expect(readerWindowStep(ready)).toBe("IDLE");
  const waiting=readerWindowStep({...ready,jobs:[job]});
  if(typeof waiting==="string")throw Error("Expected a bounded read-only wait");
  expect(waiting.wait).toBe(4000);
  expect(waiting.history?.id).toBe(job.id);
  const after={...ready,history:waiting.history,now:now+4000,databaseTime:new Date(now+4000),jobs:[done]};
  expect(readerWindowStep(after)).toBe("IDLE");
  expect(readerWindowStep({...after,jobs:[job]})).toEqual(waiting);
  expect(readerWindowStep({...after,workActive:true})).toBe("WORK_ACTIVE");
  expect(readerWindowStep({...after,chrome:null})).toBe("CHROME_REQUIRED");
  expect(readerWindowStep({...after,chrome:{...ready.chrome!,deviceId:"changed"}})).toBe("WORK_ACTIVE");
  expect(readerWindowStep({...after,worker:{...worker,lastStartedAt:new Date(now)}})).toBe("DISPATCH_REQUIRED");
  expect(readerWindowStep({...after,receipt:{...receipt,ownerThreadId:"sibling"}})).toBe("DISPATCH_REQUIRED");
  expect(readerWindowStep({...after,started:now-225000})).toBe("WAIT_FOR_CALENDARS");
  expect(readerWindowStep({...after,calendarLease:{offeringId:"0"}})).toEqual(waiting);
  expect(readerWindowStep({...after,drained:true,calendarLease:{offeringId:"0"}})).toBe("WAIT_FOR_CALENDARS");
  expect(readerWindowStep({...after,requireCalendar:true})).toBe("WORK_ACTIVE");
  for(const jobs of [[],[done,job],[{...job,id:"next"}],[{...done,completedAt:new Date(now+5000)}],
    [{...done,id:"replaced"}],[{...done,completedAt:new Date(now-2000)}],
    [{...done,claimedAt:new Date(now-2000)}],[{...done,status:"EXPIRED" as const}]])
    expect(readerWindowStep({...after,jobs})).toBe("WORK_ACTIVE");
});

it("never waits on mixed, unknown, verification, alert or post-drain work",()=>{
  expect(readerWindowStep({...ready,drained:true,jobs:[job]})).toBe("WORK_ACTIVE");
  expect(readerWindowStep({...ready,requireCalendar:true,jobs:[job]})).toBe("WORK_ACTIVE");
  expect(readerWindowStep({...ready,workActive:true,jobs:[job]})).toBe("WORK_ACTIVE");
  for(const change of [
    {purpose:"COURSE_VERIFICATION" as const},{purpose:"ALERT_CHECK" as const},{teeSearchId:"search"},
    {deviceId:null},{scheduleVersion:1},{verificationKey:"verify"},{players:3},{resumeScheduleVersion:1},
    {resumeFromScheduleVersion:1},{claimedAt:new Date(now+1)},{claimedAt:null},{completedAt:new Date(now)},
    {leaseExpiresAt:null},{leaseExpiresAt:new Date(now+999999)},{jobExpiresAt:job.leaseExpiresAt},
    {claimedAt:new Date(now-HISTORY_LEASE_MS),leaseExpiresAt:new Date(now)},
  ])expect(readerWindowStep({...ready,jobs:[{...job,...change}]})).toBe("WORK_ACTIVE");
  expect(readerWindowStep({...ready,jobs:[job,{...job,id:"second"}]})).toBe("WORK_ACTIVE");
});
