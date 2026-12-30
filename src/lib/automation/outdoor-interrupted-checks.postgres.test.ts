// @vitest-environment node
import {randomUUID} from "node:crypto";
import {PrismaPg} from "@prisma/adapter-pg";
import {PrismaClient} from "@prisma/client";
import {expect,it} from "vitest";
import {getLocalReaderCourseKey,getLocalReaderJobUrl} from "@/lib/local-reader/course-key";
import {liveReaderBuildId,liveReaderVersion} from "@/lib/local-reader/heartbeat-gap";
import {challengeHandedOff,interruptedOutdoorChecks,recordInterruptedCheck,sameInterruptedSource} from "./outdoor-interrupted-checks";
import {outdoorVerificationOwner,outdoorVerificationEmail} from "./outdoor-verification-owner";
import {appendAutomationPlaybookEvent,type AutomationPlaybookEventInput,type AutomationPlaybookLedger} from "./course-monitoring-playbook";
import {outdoorProofFields} from "./outdoor-monitoring-proof";

function waitingLedger(cycle:number,runtimeVersion:string,observedAt:Date) {
  let ledger:AutomationPlaybookLedger|null=null;
  const add=(input:Omit<AutomationPlaybookEventInput,"cycle"|"observedAt"|"failureFingerprint"|"runtimeVersion">)=>{
    ledger=appendAutomationPlaybookEvent(ledger,{...input,cycle,runtimeVersion,observedAt,failureFingerprint:"READER:CHALLENGE"});
  };
  const challenge={transition:"FAILED_TERMINAL",readPath:"TYPED_PROVIDER_ADAPTER",
    evidenceKind:"PROVIDER_RESPONSE",failureClass:"CHALLENGE"} as const;
  add({stage:"OFFICIAL_IDENTITY",transition:"COMPLETED",readPath:"OFFICIAL_IDENTITY",evidenceKind:"OFFICIAL_SOURCE"});
  add({...challenge,stage:"TYPED_ADAPTER"});
  add({stage:"OFFICIAL_HTTP_DISCOVERY",transition:"COMPLETED",readPath:"OFFICIAL_HTTP",evidenceKind:"OFFICIAL_SOURCE"});
  add({...challenge,stage:"HTTP_ADAPTER_RETRY"});
  add({stage:"RENDERED_BROWSER_DISCOVERY",transition:"COMPLETED",readPath:"RENDERED_BROWSER",evidenceKind:"RENDERED_PAGE"});
  add({...challenge,stage:"BROWSER_ADAPTER_RETRY"});
  add({stage:"LOCAL_READER",transition:"TECHNICAL_LIMITATION",readPath:"LOCAL_READER",evidenceKind:"LOCAL_READER_RESULT",
    technicalReason:"CAPTCHA_OR_QUEUE"});
  return JSON.parse(JSON.stringify(ledger));
}

const database=process.env.OUTDOOR_TEST_DATABASE_URL;
it.skipIf(!database)("restarts only interrupted signed reader pairs with no intervening demand or new evidence",async()=>{
  const target=new URL(database!);
  if(target.hostname!=="127.0.0.1" || target.pathname!=="/outdoor_preview")throw Error("Isolated outdoor database required");
  const prisma=new PrismaClient({adapter:new PrismaPg({connectionString:database!})});
  const rollback=new Error("Rollback interrupted checks");
  try {
    await prisma.$transaction(async db=>{
      const user=await db.user.create({data:{clerkUserId:outdoorVerificationOwner,email:outdoorVerificationEmail}});
      const start=Date.now()-2*86400000, at=(n:number)=>new Date(start+n*60000);
      const targetDate=at(1440).toISOString().slice(0,10);
      const url="https://townweb.myvscloud.com/webtrac/web/search.html?module=GR&secondarycode=8&numberofholes=9";
      const courseKey=getLocalReaderCourseKey(url)!;
      const bookingUrl=getLocalReaderJobUrl(courseKey,targetDate,2,url);
      async function seed(name:string,stateCode:string) {
        const course=await db.course.create({data:{name,stateCode,latitude:41,longitude:-73,isPublic:true,updatedAt:at(5),
          providerFamilyKey:"WEBTRAC",detectedBookingUrl:url,bookingMetadata:{provider:"WEBTRAC",bookingBaseUrl:url},
          bookingMethod:"PUBLIC_ONLINE",bookingAccessMode:"PUBLIC_SIGNED_OUT",monitoringMode:"LOCAL_READER_ONLY",
          automationEligibility:"NEEDS_REVIEW",automationReason:"OTHER",
          offerings:{create:{kind:"OUTDOOR",publicAccessStatus:"PUBLIC"}},
          monitoringStatus:{create:{reference:randomUUID(),state:"HEALTHY",lastFailureAt:at(1)}},
          supportIncident:{create:{reference:randomUUID(),kind:"NEEDS_ADAPTER",courseNameSnapshot:name,
            platformSnapshot:"CUSTOM",status:"RESOLVED",resolution:"MONITORING_RESTORED",resolvedAt:at(4),
            firstSeenAt:at(1),engineeringOnly:true,activeRealSearchCount:0}}},include:{offerings:true}});
        const courseId=course.id,offeringId=course.offerings[0].id;
        const search=await db.teeSearch.create({data:{userId:user.id,trafficClass:"TEST",syntheticMultiCycle:true,
          status:"CANCELLED",checkStatus:"STOPPED",mode:"OUTDOOR",createdAt:at(2),date:new Date(targetDate),
          startTime:"06:00",endTime:"17:00",players:2,alertEmail:outdoorVerificationEmail,additionalEmails:[],
          preferences:{create:{courseId,offeringId,rank:1}}}});
        for(const minute of [3,9]) {
          const runtimeVersion=(minute===3?"a":"b").repeat(40),jobId=randomUUID(),observedAt=at(minute).toISOString();
          const run=await db.automationRun.create({data:{promptVersion:"fixture",status:"COMPLETED",runtimeVersion}});
          await db.localReaderJob.create({data:{id:jobId,teeSearchId:search.id,courseId,courseKey,targetDate,bookingUrl,
            createdAt:at(minute),claimedAt:at(minute),completedAt:at(minute+1),jobExpiresAt:at(minute+3),players:2,
            status:"COMPLETED",deviceId:"reader",purpose:"ALERT_CHECK",scheduleVersion:minute,
            readerVersion:"webtrac-rendered-v2",requiredCapabilityKey:"WEBTRAC_RENDERED",requiredParserVersion:2,
            result:{jobId,observedAt,courseKey,evidenceAnchor:"SERVER_CLAIM",pageUrl:bookingUrl,pageTitle:"WebTrac Tee Time Search - Town, CT",
              readerVersion:"webtrac-rendered-v2",status:"NO_AVAILABILITY",slots:[]}}});
          await db.courseProbe.create({data:{courseId,teeSearchId:search.id,automationRunId:run.id,runtimeVersion,
            observedAt:at(minute+2.5),outcome:"NO_MATCH",rawSummary:{providerExecution:"LOCAL_BROWSER_READER",
              providerObservedAt:observedAt,publicAvailability:{date:targetDate,confirmedAt:observedAt,times:[]}}}});
        }
        return {courseId,offeringId,search};
      }
      const other=await seed("North","MA");
      const {courseId,offeringId,search}=await seed("Town","CT");
      const fresh=()=>interruptedOutdoorChecks(db,[courseId]);
      const original=await interruptedOutdoorChecks(db);
      expect(original.map(r=>r.name)).toEqual(["Town","North"]);
      const c=original[0];
      expect(sameInterruptedSource(c,(await fresh())[0])).toBe(true);
      for(const update of [{cycle:c.cycle+1},{revision:c.revision+1},{stateRevision:c.stateRevision+1},
        {offering:other.offeringId},{last:c.first},{updated:at(19)},{url:url+"2"}])
        expect(sameInterruptedSource(c,{...c,...update})).toBe(false);
      await db.courseProbe.update({where:{id:c.first},data:{runtimeVersion:"b".repeat(40)}});
      expect(await fresh()).toEqual([]);
      await db.courseProbe.update({where:{id:c.first},data:{runtimeVersion:"a".repeat(40)}});
      await db.localReaderJob.updateMany({where:{courseId},data:{deviceId:null}});
      expect((await interruptedOutdoorChecks(db)).map(r=>r.name)).toEqual(["North"]);
      await db.localReaderJob.updateMany({where:{courseId},data:{deviceId:"reader"}});
      for(const update of [{activeRealSearchCount:1},{decisionAt:at(13)},{resolvedAt:at(14)}]) {
        await db.courseSupportIncident.update({where:{courseId},data:update});
        expect(await fresh()).toEqual([]);
        await db.courseSupportIncident.update({where:{courseId},data:{activeRealSearchCount:0,decisionAt:null,resolvedAt:at(4)}});
      }
      await db.teeSearch.update({where:{id:search.id},data:{status:"PAUSED"}});
      expect(await fresh()).toEqual([]);
      await db.teeSearch.update({where:{id:search.id},data:{status:"CANCELLED"}});
      expect(await fresh()).toHaveLength(1);
      const stopped=await db.teeSearch.create({data:{userId:user.id,trafficClass:"TEST",syntheticMultiCycle:true,createdAt:at(25),
        scheduleVersion:1,alertGeneration:1,
        status:"CANCELLED",checkStatus:"STOPPED",mode:"OUTDOOR",date:new Date(targetDate),startTime:"06:00",
        endTime:"17:00",players:2,alertEmail:outdoorVerificationEmail,additionalEmails:[],
        preferences:{create:{courseId,offeringId,rank:1}}}});
      expect(await fresh()).toEqual([]);
      await recordInterruptedCheck(db,c,stopped,"c".repeat(40));
      const [retry]=await fresh();
      expect(retry.retry).toBe(true);
      expect(sameInterruptedSource(c,retry)).toBe(false);
      await db.teeSearch.update({where:{id:stopped.id},data:{workflowRunId:"claimed"}});
      expect(await fresh()).toEqual([]);
      await db.teeSearch.update({where:{id:stopped.id},data:{workflowRunId:null,scheduleVersion:2}});
      expect(await fresh()).toEqual([]);
      await db.teeSearch.update({where:{id:stopped.id},data:{scheduleVersion:1}});
      expect(await fresh()).toHaveLength(1);
      await recordInterruptedCheck(db,retry,{id:"another",createdAt:new Date()},"c".repeat(40));
      expect(await fresh()).toEqual([]);
      expect(await db.searchEmailDelivery.count({where:{teeSearchId:search.id}})).toBe(0);

      // A launch that got as far as the reader must never use the empty
      // launch exception. A timed-out reader gets one separately proven turn.
      async function expiredCheck(source:typeof c) {
        const {id:courseId,offering:offeringId}=source;
        const runtimeVersion="c".repeat(40);
        const run=await db.automationRun.create({data:{promptVersion:"check",status:"COMPLETED",
          runtimeVersion,startedAt:at(33),completedAt:at(34)}});
        const x=await db.teeSearch.create({data:{userId:user.id,trafficClass:"TEST",syntheticMultiCycle:true,
          createdAt:at(27),scheduleVersion:2,alertGeneration:1,lastCheckedAt:at(35),status:"CANCELLED",checkStatus:"STOPPED",
          mode:"OUTDOOR",date:new Date(targetDate),startTime:"06:00",endTime:"17:00",players:2,
          alertEmail:outdoorVerificationEmail,additionalEmails:[],preferences:{create:{courseId,offeringId,rank:1}}}});
        await recordInterruptedCheck(db,source,x,runtimeVersion);
        const probe=await db.courseProbe.create({data:{teeSearchId:x.id,courseId,observedAt:at(33.5),
          automationRunId:run.id,runtimeVersion,outcome:"FETCH_FAILED",
          message:"The local public-page reader did not complete within its bounded check window; independent confirmation is required."}});
        const job=await db.localReaderJob.create({data:{teeSearchId:x.id,courseId,courseKey,bookingUrl,
          purpose:"ALERT_CHECK",scheduleVersion:1,targetDate,players:2,requiredCapabilityKey:"WEBTRAC_RENDERED",
          requiredParserVersion:1,createdAt:at(27.2),jobExpiresAt:at(39),completedAt:at(40),status:"EXPIRED"}});
        return {x,probe,job};
      }
      const north=original[1];
      const {x,probe,job}=await expiredCheck(north);
      const expired=()=>interruptedOutdoorChecks(db,[north.id]);
      expect(await expired()).toEqual([]);
      const deviceId="current";
      const agent={deviceId,readerVersion:liveReaderVersion,buildId:liveReaderBuildId,
        capabilities:[{key:"WEBTRAC_RENDERED",parserVersion:2}],lastSeenAt:at(2879),lastSuccessfulAt:at(2878)};
      await db.localReaderAgent.create({data:agent});
      const [check]=await expired();
      expect(check).toMatchObject({id:north.id,retry:true,first:north.first,last:north.last,timeoutProbe:probe.id,timeoutJob:job.id});
      for(const update of [{timeoutJob:probe.id},{timeoutProbe:job.id}])
        expect(sameInterruptedSource(check,{...check,...update})).toBe(false);
      for(const data of [{lastSeenAt:at(2800)},{lastSuccessfulAt:at(39)},{buildId:"old"},{capabilities:[]}]) {
        await db.localReaderAgent.update({where:{deviceId},data});
        expect(await expired()).toEqual([]);
        await db.localReaderAgent.update({where:{deviceId},data:agent});
      }
      for(const data of [{deviceId:"wrong"},{bookingUrl:url+"2"},{requiredParserVersion:2},{leaseToken:"busy"}]) {
        await db.localReaderJob.update({where:{id:job.id},data});
        expect(await expired()).toEqual([]);
        await db.localReaderJob.update({where:{id:job.id},data:{deviceId:null,bookingUrl,requiredParserVersion:1,leaseToken:null}});
      }
      await db.localReaderJob.update({where:{id:job.id},data:{deviceId,claimedAt:at(35)}});
      expect(await expired()).toHaveLength(1);
      await db.courseProbe.update({where:{id:probe.id},data:{message:"A separate provider failure"}});
      expect(await expired()).toEqual([]);
      await db.courseProbe.update({where:{id:probe.id},data:{message:probe.message}});
      await db.teeSearch.update({where:{id:x.id},data:{additionalEmails:["other@example.org"]}});
      expect(await expired()).toEqual([]);
      await db.teeSearch.update({where:{id:x.id},data:{additionalEmails:[]}});
      const south=await seed("South","CT");
      await expiredCheck((await interruptedOutdoorChecks(db,[south.courseId]))[0]);
      expect((await interruptedOutdoorChecks(db)).map(c=>c.name)).toEqual(["South"]);
      expect(sameInterruptedSource(check,(await expired())[0])).toBe(true);
      await recordInterruptedCheck(db,check,{id:"new-test",createdAt:new Date()},"d".repeat(40));
      expect(await expired()).toEqual([]);
      expect(await db.localReaderJob.findUnique({where:{id:job.id}})).toMatchObject({status:"EXPIRED",teeSearchId:x.id});
      expect(await db.searchEmailDelivery.count({where:{teeSearchId:x.id}})).toBe(0);
      await db.courseProbe.create({data:{courseId:south.courseId,teeSearchId:south.search.id,
        observedAt:at(42),outcome:"NO_MATCH"}});
      expect(await interruptedOutdoorChecks(db)).toEqual([]);

      // The next wake would only say that confirmation is pending. Accept
      // the handoff now, but never interrupt a running check or touch demand.
      const live=await db.teeSearch.create({data:{userId:user.id,trafficClass:"TEST",syntheticMultiCycle:true,
        createdAt:at(50),status:"ACTIVE",checkStatus:"WAITING",mode:"OUTDOOR",date:new Date(targetDate),
        startTime:"06:00",endTime:"17:00",players:2,alertEmail:outdoorVerificationEmail,additionalEmails:[],
        preferences:{create:{courseId,offeringId,rank:1}}}});
      const runtime="d".repeat(40);
      for(const minute of [51,54]) {
        const jobId=randomUUID(),stamp=at(minute).toISOString();
        const run=await db.automationRun.create({data:{promptVersion:"fixture",status:"COMPLETED",runtimeVersion:runtime}});
        await db.localReaderJob.create({data:{id:jobId,teeSearchId:live.id,courseId,courseKey,bookingUrl,
          purpose:"ALERT_CHECK",scheduleVersion:minute,targetDate,players:2,requiredCapabilityKey:"WEBTRAC_RENDERED",
          requiredParserVersion:1,deviceId,claimedAt:at(minute),createdAt:at(minute-.1),jobExpiresAt:at(minute+2),
          completedAt:at(minute+.2),status:"COMPLETED",readerVersion:"webtrac-rendered-v2",
          result:{jobId,courseKey,observedAt:stamp,status:"ACCESS_CHALLENGE",pageTitle:"WebTrac",
            readerVersion:"webtrac-rendered-v2",pageUrl:bookingUrl,slots:[],evidenceAnchor:"SERVER_CLAIM"}}});
        await db.courseProbe.create({data:{courseId,teeSearchId:live.id,automationRunId:run.id,outcome:"FETCH_FAILED",
          observedAt:at(minute+.3),runtimeVersion:"webtrac-rendered-v2",rawSummary:{providerObservedAt:stamp,
            providerExecution:"LOCAL_BROWSER_READER",readerStatus:"ACCESS_CHALLENGE"}}});
      }
      const probes=await db.courseProbe.findMany({where:{teeSearchId:live.id},orderBy:{observedAt:"asc"},
        select:{...outdoorProofFields,courseId:true,observedAt:true,outcome:true,runtimeVersion:true,message:true}});
      const handedOff=(pair=probes,sha=runtime)=>challengeHandedOff(db,c,live,pair,sha);
      expect(await handedOff()).toBe(false);
      await db.courseMonitoringStatus.update({where:{courseId},data:{state:"AUTO_INVESTIGATING",lastFailureAt:at(54)}});
      await db.courseSupportIncident.update({where:{courseId},data:{cycle:c.cycle+1,firstAffectedSearchId:live.id,
        bookingUrlSnapshot:c.url,engineeringOnly:true,status:"AUTO_INVESTIGATING",resolution:null,resolvedAt:null,
        failureClass:"CHALLENGE",kind:"READER_CANDIDATE",firstSeenAt:at(51),lastSeenAt:at(54),confirmedAt:at(54)}});
      expect(await handedOff()).toBe(false);
      await db.courseSupportIncident.update({where:{courseId},data:{attemptLedger:waitingLedger(c.cycle+1,runtime,at(54))}});
      expect(await handedOff()).toBe(true);
      expect(await handedOff(probes.slice(1))).toBe(false);
      expect(await handedOff([probes[0],probes[0]])).toBe(false);
      expect(await handedOff(probes,"e".repeat(40))).toBe(false);
      for(const data of [{checkStatus:"CHECKING" as const},{trafficClass:"PUBLIC" as const},{checkLeaseToken:"busy"}]) {
        await db.teeSearch.update({where:{id:live.id},data});
        expect(await handedOff()).toBe(false);
        await db.teeSearch.update({where:{id:live.id},data:{checkStatus:"WAITING",trafficClass:"TEST",checkLeaseToken:null}});
      }
      expect(await handedOff()).toBe(true);
      await db.localReaderJob.updateMany({where:{teeSearchId:live.id,scheduleVersion:54},data:{status:"LEASED"}});
      expect(await handedOff()).toBe(false);
      throw rollback;
    },{timeout:20000});
    throw Error("Expected rollback");
  } catch(error) {
    if(error!==rollback) throw error;
  } finally {
    await prisma.$disconnect();
  }
},30000);
