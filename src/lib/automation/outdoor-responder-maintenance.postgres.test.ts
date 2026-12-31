// @vitest-environment node
import { randomUUID } from "node:crypto";
import { type Prisma, PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { expect, it, vi } from "vitest";

let client: PrismaClient;
vi.mock("@/lib/prisma", () => ({ prisma: client }));
const url = process.env.OUTDOOR_TEST_DATABASE_URL;
it.skipIf(!url)("admits a signed city reopening once, even when the course reuses its previous booking link",async()=>{
  const parsed=new URL(url!);
  if(parsed.hostname!=="127.0.0.1" || parsed.pathname!=="/outdoor_preview")throw Error("Isolated outdoor database required");
  client=new PrismaClient({adapter:new PrismaPg({connectionString:url!})});
  try {
    const {scheduleOutdoorReviews}=await import("./outdoor-responder-maintenance");
    const {directories}=await import("../local-reader/outdoor-directory");
    const name="Knolls Golf Course",website="https://parks.cityofomaha.org/golf/test";
    const calendar="https://town.book.teeitup.com/?course=123";
    const hour=3600000, now=Date.now(), prior=new Date(now-4*hour);
    const venue=await client.course.create({data:{googlePlaceId:randomUUID(),name,website,
      address:"1 Main St, Omaha, NE 68101, USA",latitude:41,longitude:-96,stateCode:"NE",timeZone:"America/Chicago",
      isPublic:true,providerFamilyKey:"SOURCE_MISSING",updatedAt:prior,
      offerings:{create:{kind:"OUTDOOR",publicAccessStatus:"PUBLIC"}},
      monitoringStatus:{create:{reference:randomUUID(),state:"ENGINEERING_VERIFICATION_NEEDED",stateChangedAt:prior}},
      supportIncident:{create:{reference:randomUUID(),kind:"NEEDS_ADAPTER",courseNameSnapshot:name,platformSnapshot:"UNKNOWN",
        status:"NEEDS_HUMAN",humanReviewReason:"AUTOMATION_STALLED",nextAttemptAt:new Date(now+24*hour)}}},
      include:{supportIncident:true}});
    const incident=venue.supportIncident!, courseId=venue.id;
    const evidenceKey=JSON.stringify(["CHECK_COURSE_IDENTITY",[calendar]]);
    const hint={id:courseId,name,sourceWebsite:website,cycle:incident.cycle,url:calendar,evidenceKey,
      changedAt:new Date(now-3000).toISOString()};
    const selected=async()=> (await scheduleOutdoorReviews(false,[hint])).find(r=>r.courseId===courseId);
    const observe=async(time:number,paused:boolean,links:boolean)=>{
      const id=randomUUID(),createdAt=new Date(time-1000),expires=new Date(time+240000);
      return client.localReaderJob.create({data:{id,courseId,createdAt,status:"COMPLETED",purpose:"OFFICIAL_SOURCE_DISCOVERY",
        deviceId:"paired",courseKey:"directory:omaha",bookingUrl:directories.omaha,players:1,
        verificationKey:"directory:omaha:v2:"+Math.floor(+createdAt/hour),
        targetDate:createdAt.toISOString().slice(0,10),requiredCapabilityKey:"OFFICIAL_SOURCE_RENDERED",
        requiredParserVersion:3,readerVersion:"directory-v1",claimedAt:new Date(time),completedAt:new Date(time+1000),
        jobExpiresAt:expires,resultExpiresAt:expires,result:{jobId:id,directory:"omaha",purpose:"OUTDOOR_DIRECTORY",
          observedAt:new Date(time).toISOString(),paused,entries:[],readerVersion:"directory-v1",
          ...(links?{bookingLinks:[{name:"Knolls",url:calendar}]}:{})}}});
    };
    // The report alone, even with an apparent change, cannot bypass the cooldown.
    expect(await selected()).toBeUndefined();
    const current=await observe(now-10000,true,true);
    expect(await selected()).toBeUndefined();
    const result=current.result as Prisma.InputJsonObject;
    const change=async(patch:Prisma.InputJsonObject)=>client.localReaderJob.update({where:{id:current.id},
      data:{result:{...result,paused:false,...patch}}});
    await change({bookingLinks:[{name:"Other course",url:calendar}]});
    expect(await selected()).toBeUndefined();
    await change({});
    expect(await selected()).toMatchObject({lead:calendar,newSourceSignal:true,changedAt:current.claimedAt});
    const consumed=(at:number)=>client.courseMonitoringEvent.create({data:{courseId,incidentId:incident.id,
      eventType:"REVALIDATION_REQUESTED",source:"COURSE_SUPPORT_RESPONDER",evidenceUrl:calendar,
      occurredAt:new Date(at),message:"Prior investigation",audit:{action:"outdoor_scheduled_review_v1",
        sourceEvidenceKey:evidenceKey,cycle:incident.cycle}}});
    await consumed(now-3*hour);
    expect(await selected()).toBeUndefined();
    const pause=await observe(now-2*hour,true,false);
    expect(await selected()).toMatchObject({lead:calendar,newSourceSignal:true,changedAt:current.claimedAt});
    await client.localReaderJob.update({where:{id:pause.id},data:{deviceId:null}});
    expect(await selected()).toBeUndefined();
    await client.localReaderJob.update({where:{id:pause.id},data:{deviceId:"paired"}});
    await client.localReaderJob.update({where:{id:current.id},data:{status:"EXPIRED"}});
    expect(await selected()).toBeUndefined();
    await client.localReaderJob.update({where:{id:current.id},data:{status:"COMPLETED"}});
    const recent=await consumed(now-hour);
    expect(await selected()).toBeUndefined();
    await client.courseMonitoringEvent.delete({where:{id:recent.id}});
    expect(await scheduleOutdoorReviews(true,[hint])).toMatchObject([{courseId,lead:calendar,newSourceSignal:true}]);
    const key="outdoor-review-"+incident.id+"-"+(incident.cycle+1);
    expect(await client.courseMonitoringEvent.findUnique({where:{idempotencyKey:key}})).toMatchObject({
      evidenceUrl:calendar,audit:expect.objectContaining({sourceChangedAt:current.claimedAt!.toISOString()})});
    // The next test starts with a clean global admission window.
    await client.course.delete({where:{id:courseId}});
  } finally {await client.$disconnect();}
},30000);

it.skipIf(!url)("serializes scheduled reviews, honors dates, and keeps past evidence after a new cycle", async () => {
  const parsed = new URL(url!);
  if (parsed.hostname !== "127.0.0.1" || parsed.pathname !== "/outdoor_preview") throw Error("Isolated outdoor database required");
  client ??= new PrismaClient({ adapter: new PrismaPg({connectionString:url!}) });
  try {
    const { scheduleOutdoorReviews, findExpiredOutdoorAssignment, retireStaleOutdoorVerification } = await import("./outdoor-responder-maintenance");
    expect(await client.courseSupportIncident.count({where:{status:"NEEDS_HUMAN"}})).toBe(0);
    const ids: string[] = [];
    for (const name of ["NY","NJ","RI","CT","future","account","active","private"]) {
      const course = await client.course.create({data:{
        googlePlaceId:randomUUID(),name,latitude:41,longitude:-73,timeZone:"America/New_York",
        stateCode:name.length===2?name:"CT",isPublic:name!=="private",
        monitoringStatus:{create:{reference:randomUUID(),state:"ENGINEERING_VERIFICATION_NEEDED"}},
        supportIncident:{create:{reference:randomUUID(),kind:"NEEDS_ADAPTER",courseNameSnapshot:name,
          platformSnapshot:"UNKNOWN",status:"NEEDS_HUMAN",humanReviewReason:name==="account"?"ACCOUNT_REQUIRED":"AUTOMATION_STALLED",
          activeRealSearchCount:name==="active"?1:0,nextAttemptAt:name==="future"?new Date(Date.now()+86400000):null}},
      }});
      ids.push(course.id);
      await client.courseOffering.create({data:{courseId:course.id,kind:"OUTDOOR",publicAccessStatus:"PUBLIC"}});
    }
    const where = {courseId:{in:ids}};
    expect(await findExpiredOutdoorAssignment()).toBeUndefined();
    expect((await scheduleOutdoorReviews())[0].name).toBe("CT");
    expect(await client.courseMonitoringEvent.count({where})).toBe(0);
    const rows=(await Promise.all([scheduleOutdoorReviews(true),scheduleOutdoorReviews(true)])).flat();
    expect(rows).toHaveLength(3);
    expect(rows.map(x=>x.name)).toContain("CT");
    expect(rows.every(r=>["CT","NY","NJ","RI"].includes(r.name))).toBe(true);
    expect(await client.courseSupportIncident.count({where:{...where,cycle:2,status:"AUTO_INVESTIGATING"}})).toBe(3);
    expect(await scheduleOutdoorReviews(true)).toHaveLength(0);
    await client.courseMonitoringEvent.updateMany({where,data:{occurredAt:new Date(Date.now()-3600000)}});
    await client.courseSupportIncident.updateMany({where:{...where,cycle:2},data:{status:"NEEDS_HUMAN",humanReviewReason:"AUTOMATION_STALLED"}});
    await client.courseMonitoringStatus.updateMany({where,data:{state:"ENGINEERING_VERIFICATION_NEEDED"}});
    expect(await scheduleOutdoorReviews(true)).toHaveLength(1);
    expect(await client.courseMonitoringEvent.count({where})).toBe(4);
    const target = await client.courseSupportIncident.findUniqueOrThrow({where:{courseId:ids[3]}});
    const started = new Date(Date.now()-3600000);
    const ownerThreadId=randomUUID();
    const run=await client.automationRun.create({data:{
      promptVersion:"tee-time-spot-course-support-responder-v4",kind:"COURSE_SUPPORT",
      runtimeVersion:"a".repeat(40),ownerThreadId,startedAt:started,heartbeatAt:started,notes:"original evidence",
    }});
    const receipt={affectedSearchCount:0,affectedSearchRefs:[],queuedCount:0,directStartCount:0,
      detachedVerificationCreatedCount:0,detachedVerificationPendingCount:0};
    const batch = await client.courseSupportBatch.create({data:{
      ownerThreadId,ownerAutomationRunId:run.id,recheckDispatchStartedAt:started,
      reference:randomUUID(),providerFamilyKey:"WEBTRAC",failureFingerprint:"test",status:"VERIFYING",
      leaseToken:randomUUID(),leaseExpiresAt:started,heartbeatAt:started,baseSha:"a".repeat(40),
      releaseSha:"a".repeat(40),deployedAt:started,
      summary:{plannedPaths:[],dispatchSourceSearchRefs:[],dispatchAssignmentRef:"test",recheckDispatch:receipt,
        selectionLane:{lane:"BACKGROUND"},remediation:{allowUnchangedRuntime:true}}
    }});
    const incident = await client.courseSupportIncident.update({where:{id:target.id},data:{
      activeBatchId:batch.id,engineeringOnly:true,status:"AUTO_INVESTIGATING",humanReviewReason:null}});
    await client.courseMonitoringStatus.update({where:{courseId:target.courseId},data:{state:"AUTO_INVESTIGATING"}});
    await client.courseSupportBatchIncident.create({data:{batchId:batch.id,incidentId:target.id,cycle:target.cycle,
      courseId:target.courseId,result:"STALE_EVIDENCE",verifiedAt:new Date(),verifiedIncidentUpdatedAt:incident.updatedAt}});
    expect(await retireStaleOutdoorVerification()).toBe("CT");
    await client.courseSupportBatch.update({where:{id:batch.id},data:{leaseExpiresAt:new Date(Date.now()+60000)}});
    expect(await retireStaleOutdoorVerification(true)).toBeUndefined();
    const owner=()=>client.automationRun.findUniqueOrThrow({where:{id:run.id}});
    expect(await owner()).toMatchObject({status:"RUNNING",completedAt:null});
    await client.courseSupportBatch.update({where:{id:batch.id},data:{leaseExpiresAt:started}});
    expect(await retireStaleOutdoorVerification(true)).toBe("CT");
    const closed=await client.courseSupportBatch.findUniqueOrThrow({where:{id:batch.id}});
    const expected={status:"FAILED",completedAt:closed.completedAt,outcome:"expired_outdoor_verification",notes:"original evidence"};
    expect(await owner()).toMatchObject(expected);
    // Reproduce a previously closed batch whose owner was left running.
    // A later heartbeat, another owner or a pending read must prevent cleanup.
    const editRun=(data: Parameters<typeof client.automationRun.update>[0]["data"])=>
      client.automationRun.update({where:{id:run.id},data});
    await editRun({status:"RUNNING",completedAt:null,outcome:null,heartbeatAt:new Date()});
    await retireStaleOutdoorVerification(true);
    expect((await owner()).status).toBe("RUNNING");
    await editRun({heartbeatAt:started,ownerThreadId:randomUUID()});
    await retireStaleOutdoorVerification(true);
    expect((await owner()).status).toBe("RUNNING");
    await editRun({ownerThreadId});
    await client.courseSupportBatch.update({where:{id:batch.id},data:{
      summary:{...batch.summary as object,recheckDispatch:{...receipt,detachedVerificationPendingCount:1}},
    }});
    await retireStaleOutdoorVerification(true);
    expect((await owner()).status).toBe("RUNNING");
    await client.courseSupportBatch.update({where:{id:batch.id},data:{summary:batch.summary!}});
    const key={idempotencyKey:"retry-stale-outdoor-"+batch.id};
    const event=await client.courseMonitoringEvent.update({where:key,data:{occurredAt:started}});
    await retireStaleOutdoorVerification(true);
    expect((await owner()).status).toBe("RUNNING");
    await client.courseMonitoringEvent.update({where:{id:event.id},data:{occurredAt:closed.completedAt!}});
    await retireStaleOutdoorVerification(false);
    expect((await owner()).status).toBe("RUNNING");
    await Promise.all([retireStaleOutdoorVerification(true),retireStaleOutdoorVerification(true)]);
    expect(await owner()).toMatchObject(expected);
    expect(await client.courseSupportBatch.findUnique({where:{id:batch.id}})).toMatchObject({
      revision:closed.revision,completedAt:closed.completedAt,status:"RETRYABLE_FAILED",
    });
    expect(await client.courseMonitoringEvent.count({where:key})).toBe(1);
    expect(await retireStaleOutdoorVerification(true)).toBeUndefined();
    expect(await client.courseSupportIncident.findUnique({where:{id:target.id}})).toMatchObject({
      activeBatchId:null,status:"AUTO_INVESTIGATING",resolution:null});

    // Only this test's own fixtures are aged to leave the global burst gate
    // free. A new source signal must survive later notes and unrelated events.
    await client.courseMonitoringEvent.updateMany({where,data:{occurredAt:new Date(Date.now()-3600000)}});
    const fresh=await client.course.create({data:{googlePlaceId:randomUUID(),name:"Fresh official source",website:"https://fresh.example.org/",
      latitude:41,longitude:-73,timeZone:"America/New_York",stateCode:"CT",isPublic:true,
      monitoringStatus:{create:{reference:randomUUID(),state:"ENGINEERING_VERIFICATION_NEEDED"}},
      supportIncident:{create:{reference:randomUUID(),kind:"NEEDS_ADAPTER",courseNameSnapshot:"Fresh official source",platformSnapshot:"UNKNOWN",
        status:"NEEDS_HUMAN",humanReviewReason:"AUTOMATION_STALLED",nextAttemptAt:new Date(Date.now()+86400000)}}},
      include:{supportIncident:true}});
    await client.courseOffering.create({data:{courseId:fresh.id,kind:"OUTDOOR",publicAccessStatus:"PUBLIC"}});
    const {outdoorSemanticObservation,outdoorSourceFacts}=await import("./outdoor-source-report");
    const semantic=(paused:boolean)=>outdoorSemanticObservation([outdoorSourceFacts({observedUrls:[],
      visibleText:paused?"Online booking is paused":"Open to the public"})],undefined,new Date().toISOString()).semanticKey;
    const changedAt=new Date(Date.now()-120000).toISOString(), leadUrl="https://fresh.cps.golf/";
    const hint={id:fresh.id,name:fresh.name,cycle:fresh.supportIncident!.cycle,url:leadUrl,sourceWebsite:fresh.website!,
      evidenceKey:JSON.stringify(["CHECK_COURSE_IDENTITY",[leadUrl]]),semanticKey:semantic(false),changedAt};
    expect(+fresh.supportIncident!.updatedAt).toBeGreaterThan(Date.parse(changedAt));
    await client.courseMonitoringEvent.create({data:{courseId:fresh.id,incidentId:fresh.supportIncident!.id,eventType:"TOOLING_INCIDENT",
      source:"COURSE_SUPPORT_RESPONDER",occurredAt:new Date(Date.now()-60000),evidenceUrl:"https://other.cps.golf/",
      message:"Unrelated previous calendar",audit:{action:"reviewed_outdoor_calendar",cycle:hint.cycle}}});
    expect((await scheduleOutdoorReviews(false,[hint])).map(row=>row.courseId)).toEqual([fresh.id]);
    expect((await scheduleOutdoorReviews(true,[hint])).map(row=>row.courseId)).toEqual([fresh.id]);
    expect(await client.courseMonitoringEvent.findFirst({where:{courseId:fresh.id,eventType:"REVALIDATION_REQUESTED"}}))
      .toMatchObject({evidenceUrl:leadUrl,audit:expect.objectContaining({sourceEvidenceKey:hint.evidenceKey,
        sourceSemanticKey:hint.semanticKey,sourceChangedAt:changedAt,newSourceSignal:true})});
    await client.courseSupportIncident.update({where:{id:fresh.supportIncident!.id},data:{status:"NEEDS_HUMAN",
      humanReviewReason:"AUTOMATION_STALLED",nextAttemptAt:new Date(Date.now()+86400000)}});
    await client.courseMonitoringStatus.update({where:{courseId:fresh.id},data:{state:"ENGINEERING_VERIFICATION_NEEDED"}});
    await client.courseMonitoringEvent.updateMany({where:{courseId:fresh.id,eventType:"REVALIDATION_REQUESTED"},
      data:{occurredAt:new Date(Date.now()-3600000)}});
    const repeated={...hint,cycle:hint.cycle+1,changedAt:new Date(Date.now()-10000).toISOString()};
    expect(await scheduleOutdoorReviews(false,[repeated])).toEqual([]);
    const changed={...repeated,semanticKey:semantic(true)};
    expect((await scheduleOutdoorReviews(false,[changed])).map(row=>row.courseId)).toEqual([fresh.id]);
    await client.courseSupportIncident.update({where:{id:fresh.supportIncident!.id},data:{decisionAt:new Date()}});
    expect(await scheduleOutdoorReviews(false,[changed])).toEqual([]);
    const {saveCorroboratedWebsite,recentlyRestoredWebsite}=await import("./outdoor-source-repair");
    const newCourse=await client.course.create({data:{
      googlePlaceId:randomUUID(),name:"Public Links",address:"10 Golf Road, Test, CT 06000, USA",
      latitude:41,longitude:-73,timeZone:"America/New_York",
      monitoringStatus:{create:{reference:randomUUID(),state:"ENGINEERING_VERIFICATION_NEEDED"}},
      offerings:{create:{kind:"OUTDOOR",publicAccessStatus:"PUBLIC"}},
      supportIncident:{create:{reference:randomUUID(),kind:"NEEDS_ADAPTER",courseNameSnapshot:"Public Links",
        platformSnapshot:"UNKNOWN",status:"NEEDS_HUMAN",failureClass:"MISSING_METADATA",humanReviewReason:"AUTOMATION_STALLED"}},
    },include:{supportIncident:true}});
    const i=newCourse.supportIncident!;
    const candidate={...newCourse,incidentId:i.id,cycle:i.cycle,revision:i.revision};
    const site="https://official.example.org/";
    const save=()=>saveCorroboratedWebsite(client,candidate,site,()=>true);
    expect(await saveCorroboratedWebsite(client,{...candidate,revision:i.revision+1},site,()=>true)).toBe(false);
    expect(await saveCorroboratedWebsite(client,{...candidate,address:"Map Area, Test, CT 06000, USA"},site,()=>true)).toBe(false);
    expect(await saveCorroboratedWebsite(client,candidate,site+"login.php",()=>true)).toBe(false);
    let checks=0;
    expect(await saveCorroboratedWebsite(client,candidate,site,()=>++checks===1)).toBe(false);
    expect(checks).toBe(2);
    const prefixed="places/"+candidate.googlePlaceId;
    for(const link of [{googlePlaceId:prefixed},{googlePlaceId:randomUUID(),canonicalPlaceId:prefixed},
        {googlePlaceId:randomUUID(),canonicalPlaceId:candidate.googlePlaceId}]) {
      const review=await client.googlePlaceReview.create({data:{...link,name:"Reviewed course",
        classification:"fixture",evidenceUrl:site,reviewedAt:new Date()}});
      expect(await save()).toBe(false);
      await client.googlePlaceReview.delete({where:{id:review.id}});
    }
    const other=await client.course.create({data:{googlePlaceId:prefixed,name:"Existing listing",
      latitude:41,longitude:-73,timeZone:"America/New_York"}});
    expect(await save()).toBe(false);
    await client.course.update({where:{id:other.id},data:{googlePlaceId:randomUUID(),website:"http://www.official.example.org"}});
    expect(await save()).toBe(false);
    await client.course.delete({where:{id:other.id}});
    const job=await client.courseDiscoveryJob.create({data:{courseId:candidate.id,targetKey:randomUUID(),
      sourceFingerprint:"b".repeat(64),request:{}}});
    expect(await save()).toBe(false);
    await client.courseDiscoveryJob.delete({where:{id:job.id}});
    expect(await client.courseAutomationDiscovery.count({where:{courseId:candidate.id}})).toBe(0);
    expect(await client.courseMonitoringEvent.count({where:{courseId:candidate.id}})).toBe(0);
    for(const patch of [{decisionAt:new Date()},{activeRealSearchCount:1},{nextAttemptAt:new Date(Date.now()+60000)}]){
      await client.courseSupportIncident.update({where:{id:i.id},data:patch});
      expect(await save()).toBe(false);
      await client.courseSupportIncident.update({where:{id:i.id},data:{decisionAt:null,activeRealSearchCount:0,nextAttemptAt:null}});
    }
    const dispatch=await client.automationRun.create({data:{promptVersion:"course-support-course-dispatch-v1",
      status:"RUNNING",audit:{target:{courseId:candidate.id}}}});
    expect(await save()).toBe(false);
    await client.automationRun.update({where:{id:dispatch.id},data:{status:"COMPLETED"}});
    expect(await save()).toBe(true);
    expect(await save()).toBe(false);
    expect(await client.course.findUnique({where:{id:candidate.id},include:{supportIncident:true}}))
      .toMatchObject({website:site,detectedBookingUrl:null,supportIncident:{status:"NEEDS_HUMAN",resolution:null,
        revision:i.revision+1,latestMessage:expect.stringContaining("official website"),nextAction:expect.stringContaining("verify")}});
    expect(await client.courseAutomationDiscovery.count({where:{courseId:candidate.id,sourceUrl:site}})).toBe(1);
    expect(await client.courseMonitoringEvent.count({where:{courseId:candidate.id,eventType:"AUTOMATION_ATTEMPTED"}})).toBe(1);
    const identity={id:candidate.id,name:candidate.name,cycle:candidate.cycle,failure:"MISSING_METADATA"};
    const observed=new Date(Date.now()+100);
    expect(await recentlyRestoredWebsite(client,identity,site,observed)).toBe(true);
    expect(await recentlyRestoredWebsite(client,identity,"https://different.example/",observed)).toBe(false);
    expect(await recentlyRestoredWebsite(client,{...identity,cycle:identity.cycle+1},site,observed)).toBe(false);
    expect(await recentlyRestoredWebsite(client,identity,site,new Date(+observed-60000))).toBe(false);
    expect(await recentlyRestoredWebsite(client,identity,site,new Date(+observed+86400000))).toBe(false);
    await client.courseSupportIncident.update({where:{id:i.id},data:{revision:{increment:1}}});
    expect(await recentlyRestoredWebsite(client,identity,site,observed)).toBe(false);
    await client.courseSupportIncident.update({where:{id:i.id},data:{revision:i.revision+1}});
    expect(await recentlyRestoredWebsite(client,identity,site,observed)).toBe(true);
    await client.course.update({where:{id:identity.id},data:{updatedAt:new Date(+observed+1)}});
    expect(await recentlyRestoredWebsite(client,identity,site,new Date(+observed+500))).toBe(false);
    const {dueParkedSources,parkedSourceLeads,parkedSourceVersion}=await import("./outdoor-parked-source");
    const parkedAt=new Date(Date.now()-60000);
    const parked=await client.course.create({data:{googlePlaceId:randomUUID(),name:"Test Course",latitude:41,longitude:-73,
      timeZone:"America/New_York",stateCode:"CT",isPublic:true,website:"https://example.org/",updatedAt:new Date(+parkedAt-1000),
      detectedBookingUrl:"https://foreupsoftware.com/index.php/booking/12345/789#teetimes",providerFamilyKey:"FOREUP",
      offerings:{create:{kind:"OUTDOOR",publicAccessStatus:"PUBLIC"}},
      monitoringStatus:{create:{reference:randomUUID(),state:"ENGINEERING_VERIFICATION_NEEDED",stateChangedAt:parkedAt}},
      supportIncident:{create:{reference:randomUUID(),kind:"NEEDS_ADAPTER",courseNameSnapshot:"Test Course",
        platformSnapshot:"UNKNOWN",status:"NEEDS_HUMAN",humanReviewReason:"AUTOMATION_STALLED",
        engineeringOnly:true,activeRealSearchCount:0}}},include:{supportIncident:true}});
    const parkedIncident=parked.supportIncident!;
    const marker=await client.courseMonitoringEvent.create({data:{courseId:parked.id,incidentId:parkedIncident.id,
      source:"COURSE_SUPPORT_RESPONDER",eventType:"HUMAN_REVIEW_REQUESTED",occurredAt:parkedAt,
      fromState:"AUTO_INVESTIGATING",toState:"ENGINEERING_VERIFICATION_NEEDED",message:"No provider work",
      audit:{stoppedBackgroundImplementation:true,reason:"ORCHESTRATION_RETRY_BUDGET_EXHAUSTED",cycle:parkedIncident.cycle}}});
    expect(await dueParkedSources(client)).toMatchObject([{id:parked.id}]);
    const updateListing=async(name:string,website=parked.website)=>client.course.update({
      where:{id:parked.id},data:{name,website,updatedAt:parked.updatedAt},
    });
    const footName="Memorial FOOTGOLF Course at City Park",footPage="https://example.org/footgolf-at-city-park/";
    await updateListing(footName,footPage);
    expect(await dueParkedSources(client)).toEqual([]);
    for(const [name,website] of [["City Park Golf Course",footPage],[footName,"https://example.org/golf/"],
      ["City Park Golf & FootGolf","https://example.org/"],["BarefootGolf Course",footPage]]) {
      await updateListing(name,website);
      expect(await dueParkedSources(client)).toMatchObject([{id:parked.id}]);
    }
    await updateListing(parked.name);
    const {sourceReviewKey,currentSourceKey}=await import("./outdoor-current-reviews");
    const savedKey=sourceReviewKey({id:parked.id,cycle:parkedIncident.cycle,website:parked.website});
    const matchesSource=()=>client.$queryRaw<{id:string}[]>`
      SELECT c.id FROM "Course" c JOIN "CourseSupportIncident" i ON i."courseId"=c.id
      WHERE ${currentSourceKey}=ANY(${[savedKey]}::text[])`;
    expect(await matchesSource()).toEqual([{id:parked.id}]);
    // Same incident and same schedule, different official website. The old
    // hint cannot advance the deadline. A fresh HTTPS check is still due.
    await client.course.update({where:{id:parked.id},data:{website:"http://new.example.org/",updatedAt:parked.updatedAt}});
    expect(await matchesSource()).toEqual([]);
    expect(await dueParkedSources(client)).toMatchObject([{id:parked.id,website:"http://new.example.org/"}]);
    await client.course.update({where:{id:parked.id},data:{website:"http://new.example.org/sign-in",updatedAt:parked.updatedAt}});
    expect(await dueParkedSources(client)).toEqual([]);
    await client.course.update({where:{id:parked.id},data:{website:parked.website,updatedAt:parked.updatedAt}});
    expect((await scheduleOutdoorReviews()).some(r=>r.courseId===parked.id)).toBe(false);
    const record={courseId:parked.id,incidentId:parkedIncident.id,event:marker.id,revision:parkedIncident.revision,
      cycle:parkedIncident.cycle,updated:parked.updatedAt.toISOString(),changedLink:true,url:"https://www.chronogolf.com/club/test-course"};
    // Keep both observations strictly after the review and before the query,
    // independent of millisecond differences between the two clocks.
    const observe=async(signal:string,elapsed=signal==="PROVIDER_BOOKING_PAUSED"?10000:20000)=>client.automationRun.create({data:{
      promptVersion:parkedSourceVersion,startedAt:new Date(+parkedAt+elapsed-1000),
      status:"COMPLETED",completedAt:new Date(+parkedAt+elapsed),outcome:signal,audit:{...record,signal}}});
    await observe("PROVIDER_BOOKING_PAUSED");
    expect(await dueParkedSources(client)).toEqual([]);
    await client.courseSupportIncident.update({where:{id:parkedIncident.id},data:{revision:{increment:1}}});
    expect(await dueParkedSources(client)).toMatchObject([{id:parked.id}]);
    expect(await dueParkedSources(client,[parked.id])).toEqual([]);
    await client.courseSupportIncident.update({where:{id:parkedIncident.id},data:{revision:record.revision}});
    expect(await parkedSourceLeads(client)).toEqual([]);
    await observe("PUBLIC_CALENDAR_FOR_REVIEW");
    const leads=await parkedSourceLeads(client);
    expect(leads).toMatchObject([{id:parked.id,url:record.url}]);
    expect((await scheduleOutdoorReviews(false,leads)).some(r=>r.courseId===parked.id)).toBe(true);
    // Even a fresh local link cannot authorize this handoff for a different
    // activity. Retain both the original receipt and the course's ownership.
    await updateListing(footName,footPage);
    expect(await parkedSourceLeads(client)).toEqual([]);
    const footLead={...leads[0],name:footName,sourceWebsite:footPage};
    expect((await scheduleOutdoorReviews(false,[footLead])).some(r=>r.courseId===parked.id)).toBe(false);
    await updateListing(parked.name);
    expect(await parkedSourceLeads(client)).toMatchObject([{id:parked.id,url:record.url}]);
    // A different provider's pause, an older revision or a URL hint from
    // disk must never reopen the existing sheet. A fresh matched pair can.
    record.url=parked.detectedBookingUrl!;
    record.changedLink=false;
    await observe("PUBLIC_CALENDAR_FOR_REVIEW",24000);
    expect(await parkedSourceLeads(client)).toEqual([]);
    record.revision++;
    await observe("PROVIDER_BOOKING_PAUSED",26000);
    record.revision--;
    await observe("PUBLIC_CALENDAR_FOR_REVIEW",28000);
    expect(await parkedSourceLeads(client)).toEqual([]);
    const previousUrl=record.url;
    const previousKey=JSON.stringify(["CHECK_COURSE_IDENTITY",[previousUrl]]);
    const priorReview=await client.courseMonitoringEvent.create({data:{courseId:parked.id,incidentId:parkedIncident.id,
      source:"COURSE_SUPPORT_RESPONDER",eventType:"TOOLING_INCIDENT",occurredAt:new Date(+parkedAt-60000),
      evidenceUrl:previousUrl,message:"Earlier review",audit:{action:"reviewed_outdoor_calendar",sourceEvidenceKey:previousKey}}});
    const report={id:parked.id,name:parked.name,cycle:parkedIncident.cycle,url:previousUrl,
      sourceWebsite:parked.website!,evidenceKey:previousKey,changedAt:null,pauseAt:new Date(+parkedAt+30000).toISOString()};
    const ready=async(extra:typeof report[]=[report])=>
      (await scheduleOutdoorReviews(false,extra,true)).some(r=>r.courseId===parked.id);
    expect(await ready()).toBe(false);
    const otherTab=previousUrl.replace("#teetimes","#/teetimes");
    const {parkedBookingPauses}=await import("./outdoor-parked-watch");
    const pauses=()=>parkedBookingPauses(client,[parked],new Date());
    // Neither another sheet nor the same sheet number at a different facility counts.
    record.url=otherTab.replace("/789#","/790#");
    await observe("PROVIDER_BOOKING_PAUSED",28100);
    expect((await pauses()).size).toBe(0);
    record.url=otherTab.replace("/12345/","/12346/");
    await observe("PROVIDER_BOOKING_PAUSED",28200);
    expect((await pauses()).size).toBe(0);
    record.url=previousUrl;
    await observe("PUBLIC_CALENDAR_FOR_REVIEW",29500);
    expect(await parkedSourceLeads(client)).toEqual([]);
    record.url=otherTab;
    await observe("PROVIDER_BOOKING_PAUSED",30000);
    expect((await pauses()).get(parked.id)).toMatchObject({
      providerPause:true,reason:"RESERVATIONS_PAUSED",next:+parkedAt+30000+86400000,
    });
    expect((await parkedBookingPauses(client,[{id:parked.id,updatedAt:new Date()}],new Date())).size).toBe(0);
    await updateListing(footName,footPage);
    expect((await pauses()).size).toBe(0);
    await updateListing(parked.name);
    record.url=previousUrl;
    await observe("PUBLIC_CALENDAR_FOR_REVIEW",35000);
    expect((await pauses()).size).toBe(0);
    expect(await parkedSourceLeads(client)).toMatchObject([{url:previousUrl,pauseAt:new Date(+parkedAt+30000).toISOString()}]);
    expect(await ready()).toBe(true);
    const alias={...report,url:otherTab,evidenceKey:JSON.stringify(["CHECK_COURSE_IDENTITY",[otherTab]])};
    expect(await ready([alias])).toBe(true);
    const full=Array.from({length:100},(_,idx)=>({...report,id:"c"+String(idx).padStart(23,"0")}));
    expect(await ready(full)).toBe(true);
    expect(await ready([...full.slice(1),{...report,url:"https://other.cps.golf/"}])).toBe(false);
    expect(await ready([{...report,url:"https://other.cps.golf/"}])).toBe(false);
    await client.courseMonitoringEvent.update({where:{id:priorReview.id},data:{occurredAt:new Date(+parkedAt+36000)}});
    expect(await ready()).toBe(false);
    record.url=otherTab;
    await observe("PUBLIC_CALENDAR_FOR_REVIEW",40000);
    expect(await ready([])).toBe(false);
    expect(await ready()).toBe(false);
    record.url=previousUrl;
    await observe("PROVIDER_BOOKING_PAUSED",43000);
    expect(await parkedSourceLeads(client)).toEqual([]);
    record.url=otherTab;
    await observe("PUBLIC_CALENDAR_FOR_REVIEW",45000);
    expect(await parkedSourceLeads(client)).toMatchObject([{url:otherTab,pauseAt:new Date(+parkedAt+43000).toISOString()}]);
    expect(await ready()).toBe(true);
    await client.courseSupportIncident.update({where:{id:parkedIncident.id},data:{activeRealSearchCount:1}});
    expect(await parkedSourceLeads(client)).toEqual([]);
    expect(await ready()).toBe(false);
    expect((await scheduleOutdoorReviews(false,leads)).some(r=>r.courseId===parked.id)).toBe(false);
    const {checkOutdoorSeasons,deferredOutdoorImplementations}=await import("./outdoor-season-review");
    const winter=await client.course.create({data:{
      googlePlaceId:randomUUID(),name:"Spring Golf Club",latitude:41,longitude:-73,timeZone:"America/New_York",
      address:"17 Main Road, Boston, MA 02108, USA",website:"https://spring.example/",
      providerFamilyKey:"CPS",detectedBookingUrl:"https://spring.cps.golf/",
      monitoringStatus:{create:{reference:randomUUID(),state:"AUTO_INVESTIGATING"}},
      supportIncident:{create:{reference:randomUUID(),kind:"NEEDS_ADAPTER",courseNameSnapshot:"Spring Golf Club",
        platformSnapshot:"UNKNOWN",providerFamilyKey:"CPS",status:"AUTO_INVESTIGATING",activeRealSearchCount:0}},
    },include:{supportIncident:true}});
    const inspect=vi.fn(async()=>({signal:"COURSE_CLOSED" as const,year:2026,url:"https://spring.example/"}));
    const check=()=>checkOutdoorSeasons(client,"a".repeat(40),()=>true,inspect);
    const withheld=(now=new Date())=>deferredOutdoorImplementations(client,[winter.id],now);
    const {loadLiveOperatorSourceWatches}=await import("../operator/source-watches");
    const {currentSourceWatch}=await import("./outdoor-watch");
    const displayed=async(now=new Date())=>{
      const notices=await loadLiveOperatorSourceWatches(client,now,[winter]);
      return currentSourceWatch(notices.get(winter.id),{...winter,monitoringStatus:{state:"AUTO_INVESTIGATING"}},0);
    };
    await check();
    expect(inspect).not.toHaveBeenCalled();
    await client.courseSupportBatch.create({data:{
      ownerThreadId:randomUUID(),reference:randomUUID(),providerFamilyKey:"CPS",failureFingerprint:"test-season",
      status:"RETRYABLE_FAILED",leaseToken:randomUUID(),leaseExpiresAt:started,heartbeatAt:started,
      baseSha:"a".repeat(40),completedAt:new Date(),
      incidents:{create:{incidentId:winter.supportIncident!.id,courseId:winter.id,
        cycle:winter.supportIncident!.cycle,result:"RETRY_SCHEDULED"}},
      summary:{selectionLane:{lane:"BACKGROUND"},dispatchSourceSearchRefs:[],
        remediation:{workMode:"IMPLEMENT_REUSABLE_SUPPORT",attempts:[{approach:{playbookStage:"OFFICIAL_IDENTITY"}}]}}
    }});
    await check();
    await check();
    expect(inspect).toHaveBeenCalledTimes(1);
    expect(await withheld()).toEqual(new Set([winter.id]));
    const closure=await displayed();
    expect(closure?.message).toContain("seasonal closure");
    expect(+closure!.nextAt - +closure!.checkedAt).toBe(86400000);
    expect(await displayed(closure!.nextAt)).toBeUndefined();
    expect(await withheld(new Date(Date.now()+86400001))).toEqual(new Set());
    expect(await client.courseSupportIncident.findUnique({where:{courseId:winter.id}})).toEqual(winter.supportIncident);
    const user=await client.user.create({data:{email:randomUUID()+"@example.test",clerkUserId:randomUUID()}});
    const preference=await client.teeSearch.create({data:{userId:user.id,mode:"OUTDOOR",status:"PAUSED",trafficClass:"TEST",
      date:new Date(Date.now()+86400000),startTime:"09:00",endTime:"12:00",players:2,userTimeZone:"America/New_York",
      preferences:{create:{courseId:winter.id,rank:1}}}});
    expect(await withheld()).toEqual(new Set());
    await client.teeSearch.update({where:{id:preference.id},data:{status:"ACTIVE"}});
    expect(await withheld()).toEqual(new Set());
    expect(await displayed()).toBeUndefined();
    await client.teeSearch.update({where:{id:preference.id},data:{status:"COMPLETED"}});
    expect(await withheld()).toEqual(new Set([winter.id]));
    await client.courseSupportIncident.update({where:{courseId:winter.id},data:{revision:{increment:1}}});
    expect(await withheld()).toEqual(new Set());
    expect(await displayed()).toBeUndefined();
    await client.courseSupportIncident.update({where:{courseId:winter.id},data:{revision:{decrement:1}}});
    await client.course.update({where:{id:winter.id},data:{website:"https://another.example/"}});
    expect(await withheld()).toEqual(new Set());
    await client.automationRun.deleteMany({where:{promptVersion:"outdoor-season-review-v1",audit:{path:["courseId"],equals:winter.id}}});
    const busy=vi.fn(async()=>{throw Error("busy");});
    await checkOutdoorSeasons(client,"a".repeat(40),()=>true,busy);
    await checkOutdoorSeasons(client,"a".repeat(40),()=>true,busy);
    expect(busy).toHaveBeenCalledTimes(1);
    expect(await withheld()).toEqual(new Set());

    // Use the real scheduling transaction and the Prisma predicates at both
    // ends of a public calendar read. No provider or customer calls.
    const {matchesScheduledCalendar,readCandidateCalendar}=await import("./outdoor-public-calendar");
    const sheetUrl="https://green-valley.book.teeitup.com/?course=41";
    const missing=await client.course.create({data:{name:"Green Valley Golf Club",googlePlaceId:randomUUID(),
      timeZone:"America/New_York",stateCode:"CT",address:"1 Main St, Hartford, CT 06103, USA",
      website:"https://valley.example/",isPublic:true,latitude:41,longitude:-73,
      providerFamilyKey:"SOURCE_MISSING",monitoringMode:"AUTOMATIC",bookingMethod:"UNKNOWN",
      automationEligibility:"UNKNOWN",automationReason:"NONE",
      offerings:{create:{kind:"OUTDOOR",publicAccessStatus:"PUBLIC"}},
      monitoringStatus:{create:{reference:randomUUID(),state:"ENGINEERING_VERIFICATION_NEEDED"}},
      supportIncident:{create:{reference:randomUUID(),kind:"NEEDS_ADAPTER",courseNameSnapshot:"Green Valley Golf Club",
        platformSnapshot:"UNKNOWN",failureClass:"MISSING_METADATA",status:"NEEDS_HUMAN",humanReviewReason:"AUTOMATION_STALLED",
        engineeringOnly:true,activeRealSearchCount:0}}},include:{supportIncident:true}});
    const scoped={id:missing.id,name:missing.name,cycle:missing.supportIncident!.cycle,url:sheetUrl,
      sourceWebsite:missing.website!,changedAt:new Date().toISOString(),evidenceKey:JSON.stringify(["CHECK_COURSE_IDENTITY",[sheetUrl]])};
    // A new official link can arrive before a technical review is due.
    // Neither the old link nor an access decision is a replacement calendar.
    const technical={humanReviewReason:"OTHER_TECHNICAL_LIMITATION" as const,nextAttemptAt:new Date(Date.now()+86400000)};
    const schedule=async (signal=scoped)=>(await scheduleOutdoorReviews(false,[signal])).find(r=>r.courseId===missing.id);
    for(const humanReviewReason of ["ACCOUNT_REQUIRED","CAPTCHA_OR_QUEUE"] as const) {
      await client.courseSupportIncident.update({where:{courseId:missing.id},data:{...technical,humanReviewReason}});
      expect(await schedule()).toBeUndefined();
    }
    await client.courseSupportIncident.update({where:{courseId:missing.id},data:technical});
    const movedAt=new Date(Date.parse(scoped.changedAt)+1);
    await client.courseMonitoringStatus.update({where:{courseId:missing.id},data:{stateChangedAt:movedAt}});
    expect(await schedule()).toBeUndefined();
    await client.courseMonitoringStatus.update({where:{courseId:missing.id},data:{stateChangedAt:missing.updatedAt}});
    for(const restricted of [{automationReason:"ACCOUNT_REQUIRED" as const},{bookingAccessMode:"CAPTCHA_OR_QUEUE" as const},
        {automationEligibility:"BLOCKED" as const}]) {
      await client.course.update({where:{id:missing.id},data:{...restricted,updatedAt:missing.updatedAt}});
      expect(await schedule()).toBeUndefined();
      await client.course.update({where:{id:missing.id},data:{automationReason:"NONE",bookingAccessMode:"UNKNOWN",
        automationEligibility:"UNKNOWN",updatedAt:missing.updatedAt}});
    }
    expect(await schedule({...scoped,changedAt:new Date(+missing.updatedAt-1).toISOString()})).toBeUndefined();
    expect(await schedule({...scoped,sourceWebsite:"https://another.example/"})).toBeUndefined();
    await client.course.update({where:{id:missing.id},data:{detectedBookingUrl:sheetUrl,updatedAt:missing.updatedAt}});
    expect(await schedule()).toBeUndefined();
    await client.course.update({where:{id:missing.id},data:{detectedBookingUrl:null,updatedAt:missing.updatedAt}});
    expect(await schedule()).toMatchObject({lead:sheetUrl,newSourceSignal:true});
    await client.courseSupportIncident.update({where:{courseId:missing.id},data:{nextAttemptAt:null}});
    expect(await schedule()).toMatchObject({lead:sheetUrl,newSourceSignal:true});
    const admission=await scheduleOutdoorReviews(true,[scoped]);
    expect(admission.find(r=>r.courseId===missing.id)).toMatchObject({lead:sheetUrl,newSourceSignal:true});
    expect(await client.courseMonitoringEvent.count({where:{courseId:missing.id,eventType:"REVALIDATION_REQUESTED"}})).toBe(1);
    const scheduledIncident=await client.courseSupportIncident.findUniqueOrThrow({where:{courseId:missing.id}});
    expect(scheduledIncident).toMatchObject({status:"AUTO_INVESTIGATING",failureClass:"MISSING_METADATA",cycle:scoped.cycle+1});
    const row={...missing,family:missing.providerFamilyKey,incidentId:scheduledIncident.id,revision:scheduledIncident.revision,
      cycle:scheduledIncident.cycle,incidentStatus:"AUTO_INVESTIGATING" as const};
    const stamp=(await client.courseMonitoringStatus.findUniqueOrThrow({where:{courseId:missing.id}})).stateChangedAt;
    const html='<h1>'+row.name+'</h1><a href="'+sheetUrl+'">Book Tee Times</a>';
    const read=vi.fn(async (finalUrl:string)=>({finalUrl,html}));
    const provider=vi.fn(async()=>Response.json([{id:41,name:row.name,address:row.address,timeZone:row.timeZone}]));
    expect((await readCandidateCalendar(client,row,new Date(),read,provider))?.sheet.metadata.bookingBaseUrl).toBe(sheetUrl);
    const eligible=()=>matchesScheduledCalendar(client,row,sheetUrl,stamp);
    expect(await eligible()).toBe(true);
    expect(await matchesScheduledCalendar(client,row,sheetUrl+"2",stamp)).toBe(false);
    expect(await matchesScheduledCalendar(client,{...row,revision:row.revision+1},sheetUrl,stamp)).toBe(false);
    for(const change of [{failureClass:"AUTH" as const},{humanReviewReason:"SOURCE_UNVERIFIED" as const},{activeRealSearchCount:1}]){
      await client.courseSupportIncident.update({where:{id:row.incidentId},data:change});
      expect(await eligible()).toBe(false);
      expect(await readCandidateCalendar(client,row,new Date(),read,provider)).toBeNull();
      await client.courseSupportIncident.update({where:{id:row.incidentId},data:{failureClass:"MISSING_SOURCE",humanReviewReason:null,activeRealSearchCount:0}});
      expect(await eligible()).toBe(true);
    }
    expect(provider).toHaveBeenCalledOnce();
    await client.course.update({where:{id:row.id},data:{providerFamilyKey:"FOREUP",updatedAt:row.updatedAt}});
    expect(await eligible()).toBe(false);
    await client.course.update({where:{id:row.id},data:{providerFamilyKey:"SOURCE_MISSING",detectedBookingUrl:sheetUrl,updatedAt:row.updatedAt}});
    expect(await eligible()).toBe(false);
    const { municipalCalendarReview }=await import("./outdoor-municipal-calendar");
    const booking="https://ctgreenwichweb.myvscloud.com/webtrac/web/search.html?module=GR&interfaceparameter=WebTrac_2&webscreendesign=webtrac%20golf%20design%202&";
    const town=await client.course.create({data:{
      googlePlaceId:randomUUID(),name:"Municipal Golf Course",latitude:41,longitude:-73,website:"https://example.org/",
      address:"1 Main St, Greenwich, CT 06831, USA",detectedBookingUrl:booking,providerFamilyKey:"WEBTRAC",
      automationEligibility:"NEEDS_REVIEW",automationReason:"OTHER",
      monitoringStatus:{create:{reference:randomUUID(),state:"ENGINEERING_VERIFICATION_NEEDED"}},
      supportIncident:{create:{reference:randomUUID(),kind:"NEEDS_ADAPTER",courseNameSnapshot:"Municipal Golf Course",
        engineeringOnly:true,providerFamilyKey:"WEBTRAC",bookingUrlSnapshot:booking,failureClass:"MISSING_SOURCE",
        platformSnapshot:"UNKNOWN",status:"NEEDS_HUMAN",humanReviewReason:"AUTOMATION_STALLED"}},
      offerings:{create:{kind:"OUTDOOR",publicAccessStatus:"PUBLIC",providerFamilyKey:"SOURCE_MISSING"}},
    }});
    const due=(scheduled=true)=>client.$queryRaw`SELECT c.id FROM "Course" c
      JOIN "CourseSupportIncident" i ON i."courseId"=c.id WHERE ${municipalCalendarReview(scheduled)}`;
    expect(await due(false)).toEqual([]);
    expect(await due()).toEqual([{id:town.id}]);
    const ticket={courseId:town.id};
    for(const changed of [{activeRealSearchCount:1},{bookingUrlSnapshot:booking+"extra=1"},{engineeringOnly:false},
      {decisionAt:new Date()},{nextAttemptAt:new Date(Date.now()+3600000)}]){
      await client.courseSupportIncident.update({where:ticket,data:changed});
      expect(await due()).toEqual([]);
      await client.courseSupportIncident.update({where:ticket,data:{activeRealSearchCount:0,
        bookingUrlSnapshot:booking,engineeringOnly:true,decisionAt:null,nextAttemptAt:null}});
    }
    expect(await due()).toEqual([{id:town.id}]);
    await client.courseMonitoringStatus.update({where:ticket,data:{revalidationRequestedAt:new Date()}});
    expect(await due()).toEqual([]);
    await client.courseMonitoringStatus.update({where:ticket,data:{revalidationRequestedAt:null}});
    const member=await client.courseSupportIncident.findUniqueOrThrow({where:ticket});
    const expiredOwner=await client.courseSupportBatch.create({data:{
      ownerThreadId:randomUUID(),reference:randomUUID(),providerFamilyKey:"WEBTRAC",failureFingerprint:"municipal",
      status:"IMPLEMENTING",leaseToken:randomUUID(),leaseExpiresAt:started,heartbeatAt:started,baseSha:"a".repeat(40),
      incidents:{create:{...ticket,incidentId:member.id,cycle:member.cycle}},
    }});
    expect(await due()).toEqual([]);
    await client.courseSupportBatch.update({where:{id:expiredOwner.id},data:{
      status:"RETRYABLE_FAILED",completedAt:new Date(),verificationRuntimeHold:{held:true}}});
    expect(await due()).toEqual([]);
  } finally {await client.$disconnect();}
},30000);

it.skipIf(!url)("stops only the original synthetic outdoor test without a stop-link event or delivery",async()=>{
  const parsed=new URL(url!);
  if(parsed.hostname!=="127.0.0.1" || parsed.pathname!=="/outdoor_preview")throw Error("Isolated outdoor database required");
  client??=new PrismaClient({adapter:new PrismaPg({connectionString:url!})});
  try {
    const {outdoorVerificationOwner, outdoorVerificationEmail}=await import("./outdoor-verification-owner");
    const {stopOutdoorVerification}=await import("../searches/email-actions");
    const owner=await client.user.create({data:{clerkUserId:outdoorVerificationOwner,email:outdoorVerificationEmail}});
    const values={userId:owner.id,status:"ACTIVE",checkStatus:"WAITING",date:new Date(),startTime:"08:00",endTime:"18:00",
      players:2,trafficClass:"TEST",mode:"OUTDOOR",syntheticMultiCycle:true,alertEmail:outdoorVerificationEmail,
      nextCheckAt:new Date(Date.now()+180000)} as const;
    const test=await client.teeSearch.create({data:{...values,additionalEmails:[]}});
    const other=await client.teeSearch.create({data:{...values,additionalEmails:["fixture@example.org"]}});
    const before=await client.websiteEvent.count();
    expect(await stopOutdoorVerification(other)).toBeNull();
    expect(await stopOutdoorVerification({...test,createdAt:new Date(+test.createdAt-1)})).toBeNull();
    expect(await stopOutdoorVerification(test)).toMatchObject({id:test.id,status:"CANCELLED",changed:true});
    expect(await stopOutdoorVerification(test)).toMatchObject({changed:false});
    expect(await client.teeSearch.findUnique({where:{id:test.id}})).toMatchObject({status:"CANCELLED",checkStatus:"STOPPED",
      nextCheckAt:null,lastCheckOutcome:"Outdoor verification stopped."});
    expect(await client.teeSearch.findUnique({where:{id:other.id}})).toMatchObject({status:"ACTIVE"});
    expect(await client.searchEmailDelivery.count({where:{teeSearchId:{in:[test.id,other.id]}}})).toBe(0);
    expect(await client.websiteEvent.count()).toBe(before);
  } finally {
    await client.$disconnect();
  }
},30000);
