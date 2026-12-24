// @vitest-environment node
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { expect, it, vi } from "vitest";

let client: PrismaClient;
vi.mock("@/lib/prisma", () => ({ prisma: client }));
const url = process.env.OUTDOOR_TEST_DATABASE_URL;
it.skipIf(!url)("serializes scheduled reviews, honors dates, and keeps past evidence after a new cycle", async () => {
  const parsed = new URL(url!);
  if (parsed.hostname !== "127.0.0.1" || parsed.pathname !== "/outdoor_preview") throw Error("Isolated outdoor database required");
  client = new PrismaClient({ adapter: new PrismaPg({connectionString:url!}) });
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
    const {saveCorroboratedWebsite}=await import("./outdoor-source-repair");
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
    const save=()=>saveCorroboratedWebsite(client,candidate,site);
    expect(await saveCorroboratedWebsite(client,{...candidate,revision:i.revision+1},site)).toBe(false);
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
      .toMatchObject({website:site,detectedBookingUrl:null,supportIncident:{status:"NEEDS_HUMAN",resolution:null}});
    expect(await client.courseAutomationDiscovery.count({where:{courseId:candidate.id,sourceUrl:site}})).toBe(1);
    expect(await client.courseMonitoringEvent.count({where:{courseId:candidate.id,eventType:"AUTOMATION_ATTEMPTED"}})).toBe(1);
    const {dueParkedSources,parkedSourceLeads,parkedSourceVersion}=await import("./outdoor-parked-source");
    const parkedAt=new Date(Date.now()-60000);
    const parked=await client.course.create({data:{googlePlaceId:randomUUID(),name:"Test Course",latitude:41,longitude:-73,
      timeZone:"America/New_York",stateCode:"CT",isPublic:true,website:"https://example.org/",
      detectedBookingUrl:"https://foreupsoftware.com/index.php/booking/12345/",providerFamilyKey:"FOREUP",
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
    expect((await scheduleOutdoorReviews()).some(r=>r.courseId===parked.id)).toBe(false);
    const record={courseId:parked.id,incidentId:parkedIncident.id,event:marker.id,revision:parkedIncident.revision,
      cycle:parkedIncident.cycle,updated:parked.updatedAt.toISOString(),changedLink:true,url:"https://www.chronogolf.com/club/test-course"};
    const observe=async(signal:string)=>client.automationRun.create({data:{promptVersion:parkedSourceVersion,
      status:"COMPLETED",completedAt:new Date(),outcome:signal,audit:{...record,signal}}});
    await observe("PROVIDER_BOOKING_PAUSED");
    expect(await dueParkedSources(client)).toEqual([]);
    expect(await parkedSourceLeads(client)).toEqual([]);
    await observe("PUBLIC_CALENDAR_FOR_REVIEW");
    const leads=await parkedSourceLeads(client);
    expect(leads).toMatchObject([{id:parked.id,url:record.url}]);
    expect((await scheduleOutdoorReviews(false,leads)).some(r=>r.courseId===parked.id)).toBe(true);
    await client.courseSupportIncident.update({where:{id:parkedIncident.id},data:{activeRealSearchCount:1}});
    expect(await parkedSourceLeads(client)).toEqual([]);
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
    expect(await withheld(new Date(Date.now()+86400001))).toEqual(new Set());
    expect(await client.courseSupportIncident.findUnique({where:{courseId:winter.id}})).toEqual(winter.supportIncident);
    const user=await client.user.create({data:{email:randomUUID()+"@example.test",clerkUserId:randomUUID()}});
    const preference=await client.teeSearch.create({data:{userId:user.id,mode:"OUTDOOR",status:"PAUSED",trafficClass:"TEST",
      date:new Date(Date.now()+86400000),startTime:"09:00",endTime:"12:00",players:2,userTimeZone:"America/New_York",
      preferences:{create:{courseId:winter.id,rank:1}}}});
    expect(await withheld()).toEqual(new Set());
    await client.teeSearch.update({where:{id:preference.id},data:{status:"ACTIVE"}});
    expect(await withheld()).toEqual(new Set());
    await client.teeSearch.update({where:{id:preference.id},data:{status:"COMPLETED"}});
    expect(await withheld()).toEqual(new Set([winter.id]));
    await client.courseSupportIncident.update({where:{courseId:winter.id},data:{revision:{increment:1}}});
    expect(await withheld()).toEqual(new Set());
    await client.courseSupportIncident.update({where:{courseId:winter.id},data:{revision:{decrement:1}}});
    await client.course.update({where:{id:winter.id},data:{website:"https://another.example/"}});
    expect(await withheld()).toEqual(new Set());
    await client.automationRun.deleteMany({where:{promptVersion:"outdoor-season-review-v1",audit:{path:["courseId"],equals:winter.id}}});
    const busy=vi.fn(async()=>{throw Error("busy");});
    await checkOutdoorSeasons(client,"a".repeat(40),()=>true,busy);
    await checkOutdoorSeasons(client,"a".repeat(40),()=>true,busy);
    expect(busy).toHaveBeenCalledTimes(1);
    expect(await withheld()).toEqual(new Set());
  } finally {await client.$disconnect();}
},30000);
