// @vitest-environment node
import {randomUUID} from "node:crypto";
import {PrismaPg} from "@prisma/adapter-pg";
import {PrismaClient} from "@prisma/client";
import {expect,it} from "vitest";
import {publicSheets} from "../local-reader/course-key";
import {createLocalReaderCourseVerificationKey} from "../local-reader/course-verification-key";
import {dueOpeningChecks} from "./outdoor-opening-check";
import {sheetRechecks} from "./outdoor-sheet-recheck";
import {recordOpeningLaunch,confirmScheduledOpenings} from "./outdoor-opening-proof";
import {outdoorVerificationEmail,outdoorVerificationOwner,outdoorVerificationWindow,retireUnstartedOutdoorTest} from "./outdoor-verification-owner";

const database = process.env.OUTDOOR_TEST_DATABASE_URL;
it.skipIf(!database)("releases only the exact expired unstarted outdoor test after an interrupted launch",async()=>{
  const target=new URL(database!);
  if(target.hostname!=="127.0.0.1" || target.pathname!=="/outdoor_preview")throw Error("Isolated outdoor database required");
  const prisma=new PrismaClient({adapter:new PrismaPg({connectionString:database!})});
  const rollback=new Error("roll back expired test fixture");
  try {
    await prisma.$transaction(async db=>{
      const user=await db.user.create({data:{clerkUserId:outdoorVerificationOwner,email:outdoorVerificationEmail}});
      const createdAt=new Date(Date.now()-3*86400000);
      const data={userId:user.id,date:createdAt,createdAt,startTime:"06:00",endTime:"17:00",players:2,
        trafficClass:"TEST" as const,mode:"OUTDOOR" as const,syntheticMultiCycle:true,
        alertEmail:outdoorVerificationEmail,additionalEmails:[],syntheticTestWindow:outdoorVerificationWindow(createdAt)};
      const retire=()=>retireUnstartedOutdoorTest(db,()=>true);
      for(const change of [{createdAt:new Date()},{scheduleVersion:1},{alertGeneration:1},{checkStatus:"QUEUED" as const},
        {workflowRunId:"existing"},{checkLeaseToken:"lease"},{lastCheckedAt:new Date()},{status:"PAUSED" as const},
        {alertEmail:"different@example.org"},{additionalEmails:["extra@example.org"]},{trafficClass:"PUBLIC" as const},
        {syntheticTestWindow:outdoorVerificationWindow(new Date())},{alertGroupId:"group"}]) {
        const fixture=await db.teeSearch.create({data:{...data,...change}});
        expect(await retire()).toBe(false);
        expect((await db.teeSearch.findUniqueOrThrow({where:{id:fixture.id}})).status).toBe(fixture.status);
        await db.teeSearch.delete({where:{id:fixture.id}});
      }
      const {id}=await db.teeSearch.create({data});
      expect(await retireUnstartedOutdoorTest(db,()=>false)).toBe(false);
      const second=await db.teeSearch.create({data});
      expect(await retire()).toBe(false);
      await db.teeSearch.delete({where:{id:second.id}});
      expect(await retire()).toBe(true);
      expect(await retire()).toBe(false);
      expect(await db.teeSearch.findUniqueOrThrow({where:{id}})).toMatchObject({
        status:"CANCELLED",checkStatus:"STOPPED",scheduleVersion:1,alertGeneration:1,nextCheckAt:null});
      expect(await db.searchEmailDelivery.count({where:{teeSearchId:id}})).toBe(0);
      expect(await db.automationRun.count({where:{outcome:"outdoor_verified"}})).toBe(0);
      throw rollback;
    },{timeout:20000});
    throw Error("Fixture did not roll back");
  }catch(error){if(error!==rollback)throw error;}
  finally{await prisma.$disconnect();}
},30000);

it.skipIf(!database)("offers the Papillion calendar only for the same unowned public course and parser incident",async()=>{
  const target=new URL(database!);
  if(target.hostname!=="127.0.0.1" || target.pathname!=="/outdoor_preview")
    throw Error("Isolated outdoor database required");
  const prisma=new PrismaClient({adapter:new PrismaPg({connectionString:database!})});
  const rollback=new Error("roll back Papillion fixture");
  try {
    await prisma.$transaction(async db=>{
      const {name,url}=publicSheets.papillion;
      const identity={website:"https://www.papillion.org/1088/Eagle-Tara-Golf-Courses",
        address:"501 Eagle Hills Dr, Papillion, NE 68133, USA"};
      const {id}=await db.course.create({data:{...identity,name,latitude:41,longitude:-96,isPublic:true,
        providerFamilyKey:"PUBLIC_SHEET",monitoringMode:"LOCAL_READER_ONLY",bookingAccessMode:"PUBLIC_SIGNED_OUT",
        detectedBookingUrl:url,offerings:{create:{kind:"OUTDOOR",publicAccessStatus:"PUBLIC"}},
        monitoringStatus:{create:{reference:randomUUID(),state:"ENGINEERING_VERIFICATION_NEEDED"}},
        supportIncident:{create:{reference:randomUUID(),kind:"READER_CANDIDATE",courseNameSnapshot:name,
          platformSnapshot:"UNKNOWN",bookingUrlSnapshot:url,status:"NEEDS_HUMAN",failureClass:"READER_PARSER_MISSING",
          humanReviewReason:"AUTOMATION_STALLED",engineeringOnly:true,activeRealSearchCount:0}}}});
      const due=()=>dueOpeningChecks(db,[id]);
      expect(await due()).toMatchObject([{id,incidentStatus:"NEEDS_HUMAN"}]);
      for(const data of [{address:"605 N Edgewood Ln, Eagle, ID 83616, USA"},{website:"https://other.example/"},
        {name:"Tara Hills Golf Course"}]) {
        await db.course.update({where:{id},data});
        expect(await due()).toHaveLength(0);
        await db.course.update({where:{id},data:{...identity,name}});
      }
      const where={courseId:id};
      for(const data of [{activeRealSearchCount:1},{failureClass:"CHALLENGE" as const},{decisionAt:new Date()},
        {bookingUrlSnapshot:url+"&other"},{nextAttemptAt:new Date(Date.now()+3600000)}]) {
        await db.courseSupportIncident.update({where,data});
        expect(await due()).toHaveLength(0);
        await db.courseSupportIncident.update({where,data:{activeRealSearchCount:0,decisionAt:null,nextAttemptAt:null,
          failureClass:"READER_PARSER_MISSING",bookingUrlSnapshot:url}});
      }
      await db.automationRun.create({data:{id:randomUUID(),promptVersion:"course-support-course-dispatch-v1",
        status:"RUNNING",startedAt:new Date(),audit:{target:{courseId:id}}}});
      expect(await due()).toHaveLength(0);
      throw rollback;
    },{timeout:20000});
    throw Error("Fixture did not roll back");
  }catch(error){if(error!==rollback)throw error;}
  finally{await prisma.$disconnect();}
},30000);

it.skipIf(!database)("offers a stalled exact GolfNow calendar only to the scheduled reader and respects later holds",async()=>{
  const target=new URL(database!);
  if(target.hostname!=="127.0.0.1" || target.pathname!=="/outdoor_preview")
    throw Error("Isolated outdoor database required");
  const prisma=new PrismaClient({adapter:new PrismaPg({connectionString:database!})});
  const rollback=new Error("roll back GolfNow fixture");
  try {
    await prisma.$transaction(async db=>{
      const {name,url}=publicSheets.lakeside;
      const {id}=await db.course.create({data:{name,latitude:36,longitude:-94,isPublic:true,
        providerFamilyKey:"GOLFNOW",monitoringMode:"LOCAL_READER_ONLY",bookingAccessMode:"PUBLIC_SIGNED_OUT",
        detectedBookingUrl:url,automationEligibility:"ALLOWED",bookingMetadata:{facilityId:"15905",bookingBaseUrl:url},
        offerings:{create:{kind:"OUTDOOR",publicAccessStatus:"PUBLIC"}},
        monitoringStatus:{create:{reference:randomUUID(),state:"ENGINEERING_VERIFICATION_NEEDED"}},
        supportIncident:{create:{reference:randomUUID(),kind:"READER_CANDIDATE",courseNameSnapshot:name,
          providerFamilyKey:"GOLFNOW",platformSnapshot:"GOLFNOW",bookingUrlSnapshot:url,status:"NEEDS_HUMAN",
          failureClass:"READER_PARSER_MISSING",humanReviewReason:"AUTOMATION_STALLED",nextAttemptAt:null,
          engineeringOnly:true,activeRealSearchCount:0}}}});
      const where={courseId:id};
      expect(await dueOpeningChecks(db,[id])).toMatchObject([{id,incidentStatus:"NEEDS_HUMAN"}]);
      for(const data of [{activeRealSearchCount:1},{decisionAt:new Date()},{failureClass:"CHALLENGE" as const},
        {nextAttemptAt:new Date(Date.now()+3600000)},{bookingUrlSnapshot:url+"?other"}]) {
        await db.courseSupportIncident.update({where,data});
        expect(await dueOpeningChecks(db,[id])).toHaveLength(0);
        await db.courseSupportIncident.update({where,data:{activeRealSearchCount:0,decisionAt:null,
          failureClass:"READER_PARSER_MISSING",nextAttemptAt:null,bookingUrlSnapshot:url}});
      }
      expect(await dueOpeningChecks(db,[id])).toHaveLength(1);
      throw rollback;
    },{timeout:20000});
    throw Error("Fixture did not roll back");
  }catch(error){if(error!==rollback)throw error;}
  finally{await prisma.$disconnect();}
},30000);

it.skipIf(!database)("reopens a retired calendar on the next eligible rotation without bypassing demand or ownership",async()=>{
  const target = new URL(database!);
  if (target.hostname !== "127.0.0.1" || target.pathname !== "/outdoor_preview")
    throw Error("Isolated outdoor database required");
  const prisma = new PrismaClient({adapter:new PrismaPg({connectionString:database!})});
  const rollback = new Error("roll back outdoor fixture");
  try {
    await prisma.$transaction(async db=>{
      const {name,url}=publicSheets.meadows;
      const start=Date.now()-3*86400000;
      const at=(minute:number)=>new Date(start+minute*60000);
      const course=await db.course.create({data:{name,latitude:47,longitude:-96,isPublic:true,
        providerFamilyKey:"PUBLIC_SHEET",monitoringMode:"LOCAL_READER_ONLY",bookingAccessMode:"PUBLIC_SIGNED_OUT",
        detectedBookingUrl:url,offerings:{create:{kind:"OUTDOOR",publicAccessStatus:"PUBLIC"}},
        monitoringStatus:{create:{reference:randomUUID(),state:"HEALTHY"}},
        supportIncident:{create:{reference:randomUUID(),kind:"NEEDS_ADAPTER",courseNameSnapshot:name,
          platformSnapshot:"UNKNOWN",status:"RESOLVED",resolution:"MONITORING_RESTORED",resolvedAt:at(10),
          engineeringOnly:true,activeRealSearchCount:0}}}});
      const ids=[course.id], courseId=course.id;
      const user=await db.user.create({data:{clerkUserId:randomUUID(),email:"reader-test@example.invalid"}});
      const date="2026-12-29";
      const jobFields={courseId,bookingUrl:url,courseKey:"meadows",players:2,deviceId:"fixture",
        requiredCapabilityKey:"PUBLIC_SHEET_RENDERED",readerVersion:"public-sheet-v6",requiredParserVersion:6};
      async function preflight(n:number,targetDate:string,unrelated=false) {
        return db.localReaderJob.create({data:{...jobFields,targetDate,status:"COMPLETED",purpose:"COURSE_VERIFICATION",
          verificationKey:unrelated?randomUUID():createLocalReaderCourseVerificationKey(courseId,targetDate,2),
          createdAt:at(n),claimedAt:at(n),completedAt:at(n+1),jobExpiresAt:at(n+2),
          result:{status:n===0?"AVAILABLE":"ACCESS_CHALLENGE"}}});
      }
      async function match(n:number) {
        const search=await db.teeSearch.create({data:{userId:user.id,trafficClass:"TEST",syntheticMultiCycle:true,
          status:"CANCELLED",checkStatus:"STOPPED",mode:"OUTDOOR",createdAt:at(n),date:at(n),startTime:"06:00",
          endTime:"10:00",players:2,preferences:{create:{courseId,rank:1}}}});
        for (const minute of [n+1,n+5]) {
          const jobId=randomUUID(), observedAt=at(minute).toISOString();
          const run=await db.automationRun.create({data:{promptVersion:"fixture",status:"COMPLETED",runtimeVersion:"release"}});
          await db.localReaderJob.create({data:{...jobFields,id:jobId,teeSearchId:search.id,createdAt:at(minute),
            purpose:"ALERT_CHECK",targetDate:date,status:"COMPLETED",scheduleVersion:minute,claimedAt:at(minute),
            completedAt:at(minute+1),jobExpiresAt:at(minute+2),
            result:{jobId,observedAt,courseKey:"meadows",evidenceAnchor:"SERVER_CLAIM",pageUrl:url,pageTitle:name,
              readerVersion:"public-sheet-v6",status:"AVAILABLE",slots:[{startsAtLocal:date+"T08:00:00",
                timeLabel:"8 AM",holes:[18],minimumPlayers:1,availableSpots:2,priceCents:null,cartIncluded:false}]}}});
          await db.courseProbe.create({data:{courseId,teeSearchId:search.id,automationRunId:run.id,runtimeVersion:"release",
            observedAt:at(minute+2),outcome:"MATCH_FOUND",rawSummary:{providerExecution:"LOCAL_BROWSER_READER",
              providerObservedAt:observedAt,publicAvailability:{date,confirmedAt:observedAt,times:[{startsAt:date+"T14:00:00.000Z"}]}}}});
        }
        return search;
      }
      await preflight(0,"2026-12-28");
      const old=await match(2);
      expect(await dueOpeningChecks(db,ids)).toHaveLength(0);
      const failed=await preflight(12,date);
      await preflight(15,date,true);
      expect((await sheetRechecks(db,ids,new Date())).failures.has(courseId)).toBe(true);
      expect(await dueOpeningChecks(db,ids)).toMatchObject([{id:courseId}]);
      await db.teeSearch.update({where:{id:old.id},data:{status:"PAUSED"}});
      expect(await dueOpeningChecks(db,ids)).toHaveLength(0);
      await db.teeSearch.update({where:{id:old.id},data:{status:"CANCELLED",createdAt:new Date()}});
      expect(await dueOpeningChecks(db,ids)).toHaveLength(0);
      await db.teeSearch.update({where:{id:old.id},data:{createdAt:at(2)}});
      await db.courseSupportIncident.update({where:{courseId},data:{activeRealSearchCount:1}});
      expect(await dueOpeningChecks(db,ids)).toHaveLength(0);
      await db.courseSupportIncident.update({where:{courseId},data:{activeRealSearchCount:0}});
      await db.localReaderJob.update({where:{id:failed.id},data:{createdAt:at(20),status:"PENDING",claimedAt:null,completedAt:null}});
      const reset=await sheetRechecks(db,ids,new Date());
      expect(reset.pending.has(courseId)).toBe(true);
      expect(reset.failures.has(courseId)).toBe(false);
      await db.localReaderJob.update({where:{id:failed.id},data:{status:"COMPLETED",claimedAt:at(21),
        jobExpiresAt:at(23),completedAt:at(22),result:{status:"AVAILABLE"}}});
      expect(await dueOpeningChecks(db,ids)).toHaveLength(1);
      await match(25);
      expect(await dueOpeningChecks(db,ids)).toHaveLength(0);
      expect((await sheetRechecks(db,ids,new Date())).pending.size).toBe(0);
      throw rollback;
    },{timeout:20000});
    throw Error("Fixture did not roll back");
  } catch(error) {
    if(error!==rollback) throw error;
  } finally {
    await prisma.$disconnect();
  }
},30000);

it.skipIf(!database).each(["lost reply","vanished opening","expired release","failed launch"] as const)(
  "credits the scheduled installation after a %s only from a complete current pair",async scenario=>{
  const target=new URL(database!);
  if(target.hostname!=="127.0.0.1" || target.pathname!=="/outdoor_preview")throw Error("Isolated outdoor database required");
  const prisma=new PrismaClient({adapter:new PrismaPg({connectionString:database!})});
  const rollback=new Error("roll back calendar installation fixture");
  try {
    await prisma.$transaction(async db=>{
      const reference=Date.now(),at=(minutes:number)=>new Date(reference+minutes*60000);
      const url="https://course.example.org/public",name="Installation fixture",runtime="a".repeat(40);
      let start=scenario==="lost reply"?-12:scenario==="failed launch"?-35:-1500;
      const createdAt=at(start);
      const course=await db.course.create({data:{name,latitude:40,longitude:-73,isPublic:true,
        providerFamilyKey:"TEEITUP",detectedPlatform:"TEEITUP",monitoringMode:"AUTOMATIC",bookingMethod:"PUBLIC_ONLINE",automationEligibility:"ALLOWED",
        bookingAccessMode:"PUBLIC_SIGNED_OUT",detectedBookingUrl:url,bookingMetadata:{bookingBaseUrl:url},
        offerings:{create:{kind:"OUTDOOR",publicAccessStatus:"PUBLIC"}},
        monitoringStatus:{create:{reference:randomUUID(),state:"AUTO_INVESTIGATING",stateChangedAt:createdAt}},
        supportIncident:{create:{reference:randomUUID(),kind:"BLOCKED_TOOLING",courseNameSnapshot:name,cycle:4,revision:6,
          platformSnapshot:"TEEITUP",providerFamilyKey:"TEEITUP",status:"AUTO_INVESTIGATING",nextAttemptAt:at(start+20),
          bookingUrlSnapshot:url,engineeringOnly:true,activeRealSearchCount:0}}},include:{supportIncident:true,offerings:true}});
      const courseId=course.id,offeringId=course.offerings[0].id,incidentId=course.supportIncident!.id;
      const user=await db.user.create({data:{clerkUserId:outdoorVerificationOwner,email:outdoorVerificationEmail}});
      const offerings=[{id:offeringId,courseId}];
      async function search(minute:number) {
        const day=at(minute+1440).toISOString().slice(0,10);
        return db.teeSearch.create({data:{userId:user.id,status:"CANCELLED",checkStatus:"STOPPED",nextCheckAt:null,
          date:new Date(day),players:2,startTime:"06:00",endTime:"17:00",mode:"OUTDOOR",trafficClass:"TEST",
          alertEmail:outdoorVerificationEmail,additionalEmails:[],syntheticMultiCycle:true,createdAt:at(minute),
          preferences:{create:{courseId,offeringId,rank:1}}}});
      }
      async function add(row:{id:string;date:Date},minute:number,open=true) {
        const day=row.date.toISOString().slice(0,10);
        const time=at(minute).toISOString(),run=await db.automationRun.create({data:{
          status:"COMPLETED",promptVersion:"fixture",runtimeVersion:runtime,startedAt:at(minute),completedAt:at(minute+0.25)}});
        await db.courseProbe.create({data:{teeSearchId:row.id,courseId,automationRunId:run.id,runtimeVersion:runtime,
          outcome:open?"MATCH_FOUND":"NO_MATCH",observedAt:at(minute+0.1),
          rawSummary:{providerExecution:"RUNNABLE_PROVIDER_CHECK",providerObservedAt:time,
            publicAvailability:{confirmedAt:time,date:day,times:open?[{startsAt:day+"T14:00:00.000Z"}]:[]}}}});
      }
      let initial=await search(start);
      const client={automationRun:db.automationRun,$transaction:(op:(tx:typeof db)=>unknown)=>op(db)} as unknown as PrismaClient;
      const recover=()=>confirmScheduledOpenings(client,runtime,[courseId],()=>true);
      const marker="outdoor-opening-"+initial.id+"-"+courseId;
      const change={id:courseId,incidentId,cycle:3,revision:5,url};
      await recordOpeningLaunch(db,initial,runtime,offerings,[],[{...change,cycle:2}]);
      expect(await db.automationRun.findUnique({where:{id:marker}})).toBeNull();
      await recordOpeningLaunch(db,initial,runtime,offerings,[],[change]);
      expect(await db.automationRun.findUnique({where:{id:marker}})).toMatchObject({
        audit:{initial:true,cycle:4,revision:6,incidentId,courseId,offeringId,searchId:initial.id}});
      await db.courseMonitoringEvent.create({data:{
          courseId,incidentId,occurredAt:createdAt,eventType:"REVALIDATION_REQUESTED",source:"COURSE_SUPPORT_RESPONDER",
          toState:"AUTO_INVESTIGATING",evidenceUrl:url,message:"calendar confirmed",audit:{action:"verified_public_calendar",
            cycle:4,priorCycle:3,monitoringProofRecorded:false}}});
      if(scenario==="failed launch") {
        const retry=()=>dueOpeningChecks(db,[],[courseId]);
        expect(await retry()).toEqual([]);
        await db.teeSearch.update({where:{id:initial.id},data:{scheduleVersion:1,alertGeneration:1,
          syntheticTestWindow:outdoorVerificationWindow(createdAt),lastCheckOutcome:"Outdoor verification stopped."}});
        expect(await dueOpeningChecks(db,[courseId])).toEqual([]);
        await db.teeSearch.update({where:{id:initial.id},data:{workflowRunId:"launched"}});
        expect(await retry()).toEqual([]);
        await db.teeSearch.update({where:{id:initial.id},data:{workflowRunId:null}});
        await db.course.update({where:{id:courseId},data:{timeZone:"America/Denver"}});
        expect(await retry()).toEqual([]);
        await db.course.update({where:{id:courseId},data:{timeZone:course.timeZone}});
        await db.courseSupportIncident.update({where:{id:incidentId},data:{revision:7}});
        expect(await retry()).toEqual([]);
        await db.courseSupportIncident.update({where:{id:incidentId},data:{revision:6}});
        // Even a stopped unrelated test keeps the full 12-hour exclusion.
        const older=await search(-80);
        expect(await retry()).toEqual([]);
        await db.teeSearch.update({where:{id:older.id},data:{createdAt:at(-800)}});
        const next=await retry();
        expect(next).toMatchObject([{id:courseId,restart:{audit:{searchId:initial.id,offeringId,cycle:4,revision:6}}}]);
        start=-12;
        initial=await search(start);
        await recordOpeningLaunch(db,initial,runtime,offerings,next);
        expect(await retry()).toEqual([]);
        expect(await recover()).toEqual([]);
      }
      await db.courseMonitoringEvent.create({data:{
          courseId,incidentId,occurredAt:at(start+1),eventType:"RECOVERED",source:"SEARCH_WORKFLOW",runtimeVersion:runtime,
          toState:"HEALTHY",outcome:"MATCH_FOUND",message:"open",audit:{cycle:4,automatedFinal:true}}});
      await db.courseSupportIncident.update({where:{id:incidentId},data:{status:"RESOLVED",revision:7,
        resolution:"MONITORING_RESTORED",resolvedAt:at(start+1.001)}});
      await db.courseMonitoringStatus.update({where:{courseId},data:{state:"HEALTHY"}});
      await add(initial,start+1);
      expect(await recover()).toEqual([]);
      await add(initial,start+4,scenario!=="vanished opening");
      let verified=initial;
      if(start===-1500) {
        expect(await recover()).toEqual([]);
        expect(await db.automationRun.count({where:{outcome:"outdoor_verified",audit:{path:["courseId"],equals:courseId}}})).toBe(0);
        const next=await dueOpeningChecks(db,[courseId]);
        expect(next).toMatchObject([{id:courseId,cycle:4,revision:7}]);
        verified=await search(-10);
        await recordOpeningLaunch(db,verified,runtime,offerings,next);
        await add(verified,-9);
        expect(await recover()).toEqual([]);
        await add(verified,-6);
      }
      await db.teeSearch.update({where:{id:initial.id},data:{additionalEmails:["invalid@example.invalid"]}});
      expect(await recover()).toEqual([]);
      await db.teeSearch.update({where:{id:initial.id},data:{additionalEmails:[]}});
      await db.course.update({where:{id:courseId},data:{timeZone:"America/Denver"}});
      expect(await recover()).toEqual([]);
      await db.course.update({where:{id:courseId},data:{timeZone:course.timeZone}});
      await db.course.update({where:{id:courseId},data:{website:"https://changed.example.org/"}});
      expect(await recover()).toEqual([]);
      await db.course.update({where:{id:courseId},data:{website:null}});
      expect(await confirmScheduledOpenings(client,"b".repeat(40),[courseId],()=>true)).toEqual([]);
      expect(await recover()).toEqual([courseId]);
      expect(await recover()).toEqual([]);
      expect(await db.automationRun.findMany({where:{outcome:"outdoor_verified",audit:{path:["courseId"],equals:courseId}}}))
        .toMatchObject([{runtimeVersion:runtime,audit:{cycle:4,courseId,searchId:verified.id,
          ...(initial.id!==verified.id?{initialSearchId:initial.id}:{})}}]);
      expect(await db.searchEmailDelivery.count({where:{teeSearchId:verified.id}})).toBe(0);
      throw rollback;
    },{timeout:20000});
    throw Error("Fixture did not roll back");
  } catch(error) {
    if(error!==rollback)throw error;
  } finally {await prisma.$disconnect();}
},30000);

it.skipIf(!database).each(["empty","open"] as const)(
  "rechecks a stranded schedule and credits the fresh pair once after an initially %s recovery",async initialDay=>{
  const target=new URL(database!);
  if(target.hostname!=="127.0.0.1" || target.pathname!=="/outdoor_preview")throw Error("Isolated outdoor database required");
  const prisma=new PrismaClient({adapter:new PrismaPg({connectionString:database!})});
  const rollback=new Error("roll back delayed opening fixture");
  try {
    await prisma.$transaction(async db=>{
      const reference=Date.now(),at=(minutes:number)=>new Date(reference+minutes*60000);
      const url="https://course.example.org/public",name="Opening fixture",runtime="a".repeat(40);
      const course=await db.course.create({data:{name,latitude:40,longitude:-73,isPublic:true,
        providerFamilyKey:"TEEITUP",monitoringMode:"AUTOMATIC",bookingMethod:"PUBLIC_ONLINE",automationEligibility:"ALLOWED",
        bookingAccessMode:"PUBLIC_SIGNED_OUT",detectedBookingUrl:url,bookingMetadata:{bookingBaseUrl:url},
        offerings:{create:{kind:"OUTDOOR",publicAccessStatus:"PUBLIC"}},
        monitoringStatus:{create:{reference:randomUUID(),state:"HEALTHY"}},
        supportIncident:{create:{reference:randomUUID(),kind:"NEEDS_ADAPTER",courseNameSnapshot:name,cycle:4,
          platformSnapshot:"UNKNOWN",status:"RESOLVED",resolution:"MONITORING_RESTORED",resolvedAt:at(-3000),
          bookingUrlSnapshot:url,engineeringOnly:true,activeRealSearchCount:0}}},include:{supportIncident:true,offerings:true}});
      const courseId=course.id,offeringId=course.offerings[0].id,incidentId=course.supportIncident!.id;
      await db.courseMonitoringEvent.createMany({data:[
        {courseId,incidentId,occurredAt:at(-3002),eventType:"REVALIDATION_REQUESTED",source:"COURSE_SUPPORT_RESPONDER",
          toState:"AUTO_INVESTIGATING",evidenceUrl:url,message:"calendar confirmed",audit:{action:"verified_public_calendar",
            cycle:4,priorCycle:3,monitoringProofRecorded:false}},
        {courseId,incidentId,occurredAt:at(-3001),eventType:"RECOVERED",source:"SEARCH_WORKFLOW",runtimeVersion:runtime,
          toState:"HEALTHY",outcome:"NO_MATCH",message:"empty",audit:{cycle:4,automatedFinal:true}}]});
      const user=await db.user.create({data:{clerkUserId:outdoorVerificationOwner,email:outdoorVerificationEmail}});
      const day=at(1440).toISOString().slice(0,10);
      async function search(minute:number) {
        return db.teeSearch.create({data:{userId:user.id,status:"CANCELLED",checkStatus:"STOPPED",nextCheckAt:null,
          date:new Date(day),players:2,startTime:"06:00",endTime:"17:00",mode:"OUTDOOR",trafficClass:"TEST",
          alertEmail:outdoorVerificationEmail,additionalEmails:[],syntheticMultiCycle:true,createdAt:at(minute),
          preferences:{create:{courseId,offeringId,rank:1}}}});
      }
      async function add(teeSearchId:string,minute:number,open:boolean) {
        const time=at(minute).toISOString(),run=await db.automationRun.create({data:{
          status:"COMPLETED",promptVersion:"fixture",runtimeVersion:runtime,startedAt:at(minute),completedAt:at(minute+0.25)}});
        return db.courseProbe.create({data:{teeSearchId,courseId,automationRunId:run.id,runtimeVersion:runtime,
          outcome:open?"MATCH_FOUND":"NO_MATCH",observedAt:at(minute+0.1),
          rawSummary:{providerExecution:"RUNNABLE_PROVIDER_CHECK",providerObservedAt:time,
            publicAvailability:{confirmedAt:time,date:day,times:open?[{startsAt:day+"T14:00:00.000Z"}]:[]}}}});
      }
      const initial=await search(-3001.5);
      const renewal=initialDay==="open";
      if(renewal)await db.courseMonitoringEvent.updateMany({where:{courseId,eventType:"RECOVERED"},data:{outcome:"MATCH_FOUND"}});
      await add(initial.id,-3001,renewal);
      await add(initial.id,-2999,renewal);
      const old=await search(-1500);
      await add(old.id,-1499,true);
      await add(old.id,-1497,true);
      // A stopped manual check without a scheduled launch remains retired.
      expect(await dueOpeningChecks(db,[courseId])).toHaveLength(0);
      const client={automationRun:db.automationRun,$transaction:(op:(tx:typeof db)=>unknown)=>op(db)} as unknown as PrismaClient;
      const recover=()=>confirmScheduledOpenings(client,runtime,[courseId],()=>true);
      await recordOpeningLaunch(db,old,runtime,[{id:offeringId,courseId}],[{id:courseId,incidentStatus:"RESOLVED",
        incidentId,cycle:4,revision:course.supportIncident!.revision,url}]);
      // Once the original runtime or confirmation window is lost, the
      // scheduler can offer a fresh pair. Never backfill credit from this one.
      expect(await recover()).toEqual([]);
      if(renewal) {
        expect(await dueOpeningChecks(db,[courseId])).toHaveLength(0);
        const proof=await db.automationRun.create({data:{promptVersion:"responder-outdoor-proof-v1",runtimeVersion:runtime,
          status:"COMPLETED",outcome:"outdoor_verified",startedAt:at(-2998),completedAt:at(-2998),
          audit:{courseId,cycle:4,searchId:initial.id,observations:[at(-3000.9).toISOString(),at(-3000.9).toISOString()]}}});
        expect(await dueOpeningChecks(db,[courseId])).toHaveLength(0);
        await db.automationRun.update({where:{id:proof.id},data:{audit:{
          courseId,cycle:4,searchId:initial.id,observations:[at(-3000.9).toISOString(),at(-2998.9).toISOString()]}}});
        await db.teeSearch.update({where:{id:initial.id},data:{additionalEmails:["invalid@example.invalid"]}});
        expect(await dueOpeningChecks(db,[courseId])).toHaveLength(0);
        await db.teeSearch.update({where:{id:initial.id},data:{additionalEmails:[]}});
      }
      expect(await dueOpeningChecks(db,[courseId])).toMatchObject([{id:courseId}]);
      await db.course.update({where:{id:courseId},data:{website:"https://changed.example.org/"}});
      expect(await dueOpeningChecks(db,[courseId])).toHaveLength(0);
      await db.course.update({where:{id:courseId},data:{website:null}});
      await db.courseSupportIncident.update({where:{id:incidentId},data:{revision:{increment:1}}});
      expect(await dueOpeningChecks(db,[courseId])).toHaveLength(0);
      await db.courseSupportIncident.update({where:{id:incidentId},data:{revision:{decrement:1}}});
      const saved=await db.automationRun.create({data:{id:"outdoor-openings-confirmed-"+old.id+"-"+courseId,
        promptVersion:"responder-outdoor-proof-v1",runtimeVersion:runtime,status:"COMPLETED",outcome:"outdoor_verified",
        startedAt:at(-1496),completedAt:at(-1496),audit:{courseId,cycle:4,searchId:old.id,
          observations:[at(-1498.9).toISOString(),at(-1496.9).toISOString()]}}});
      expect(await dueOpeningChecks(db,[courseId])).toHaveLength(0);
      await db.automationRun.delete({where:{id:saved.id}});
      expect(await dueOpeningChecks(db,[courseId])).toHaveLength(1);
      expect(await db.automationRun.count({where:{id:saved.id}})).toBe(0);
      await add(old.id,-1496,false);
      const scheduled=await dueOpeningChecks(db,[courseId]);
      expect(scheduled).toHaveLength(1);
      const later=await search(-10);
      await recordOpeningLaunch(db,later,runtime,[{id:offeringId,courseId}],scheduled);
      await add(later.id,-9,true);
      expect(await recover()).toEqual([]);
      await add(later.id,-6,true);
      expect(await dueOpeningChecks(db,[courseId])).toHaveLength(0);
      await db.course.update({where:{id:courseId},data:{detectedBookingUrl:url+"/changed"}});
      expect(await recover()).toEqual([]);
      await db.course.update({where:{id:courseId},data:{detectedBookingUrl:url}});
      await db.courseSupportIncident.update({where:{id:incidentId},data:{decisionAt:at(-1)}});
      expect(await recover()).toEqual([]);
      await db.courseSupportIncident.update({where:{id:incidentId},data:{decisionAt:null}});
      await db.teeSearch.update({where:{id:later.id},data:{additionalEmails:["invalid@example.invalid"]}});
      expect(await recover()).toEqual([]);
      await db.teeSearch.update({where:{id:later.id},data:{additionalEmails:[]}});
      const other=await db.automationRun.create({data:{status:"RUNNING",promptVersion:"course-support-course-dispatch-v1",
        audit:{target:{courseId}}}});
      expect(await recover()).toEqual([]);
      await db.automationRun.update({where:{id:other.id},data:{status:"COMPLETED"}});
      expect(await confirmScheduledOpenings(client,"b".repeat(40),[courseId],()=>true)).toEqual([]);
      expect(await recover()).toEqual([courseId]);
      expect(await recover()).toEqual([]);
      const proof=await db.automationRun.findMany({where:{outcome:"outdoor_verified",audit:{path:["searchId"],equals:later.id}}});
      expect(proof).toMatchObject([{runtimeVersion:runtime,audit:{cycle:4,searchId:later.id,
        ...(renewal?{originalSearchId:initial.id}:{emptySearchId:old.id}),
        observations:[at(-8.9).toISOString(),at(-5.9).toISOString()]}}]);
      expect(await db.searchEmailDelivery.count({where:{teeSearchId:later.id}})).toBe(0);
      throw rollback;
    },{timeout:20000});
    throw Error("Fixture did not roll back");
  } catch(error) {
    if(error!==rollback)throw error;
  } finally {await prisma.$disconnect();}
},30000);
