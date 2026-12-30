// @vitest-environment node
import {createHash,randomUUID} from "node:crypto";
import {PrismaPg} from "@prisma/adapter-pg";
import {PrismaClient} from "@prisma/client";
import {expect,it,vi} from "vitest";
import {createLocalReaderCourseVerificationKey} from "../local-reader/course-verification-key";
import {getLocalReaderCourseKey,getLocalReaderJobUrl} from "../local-reader/course-key";
import {outdoorVerificationOwner,outdoorVerificationEmail} from "./outdoor-verification-owner";
import {noteefyRechecks,validNoteefyRecheck} from "./outdoor-noteefy-recheck";

vi.mock("../../../tools/local-chrome-reader/manifest.json",async original=>({
  default:{...(await original<{default:object}>()).default,version:"1.13.65"},
}));
vi.mock("node:fs",async original=> {
  const fs=await original<typeof import("node:fs")>();
  return {...fs,readFileSync:(file:string,...options:[])=>String(file).endsWith("outdoor-sources.json")?
    "[]":fs.readFileSync(file,...options)};
});

const database=process.env.OUTDOOR_TEST_DATABASE_URL;
it.skipIf(!database)("requires new public evidence after a signed upgrade and excludes unrelated searches and late jobs",async()=>{
  const target=new URL(database!);
  if(target.hostname!=="127.0.0.1" || target.pathname!=="/outdoor_preview")throw Error("Isolated outdoor database required");
  const client=new PrismaClient({adapter:new PrismaPg({connectionString:database!})});
  const rollback=new Error("Rollback recheck");
  const argv=process.argv;
  try {
    await client.$transaction(async db=>{
      const user=await db.user.create({data:{clerkUserId:outdoorVerificationOwner,email:outdoorVerificationEmail}});
      const now=new Date(),at=(minutes:number)=>new Date(+now+minutes*60000);
      const name="North Golf Course",url="https://booking.noteefy.app/e/"+randomUUID();
      const course=await db.course.create({data:{name,website:"https://golf.example/",latitude:41,longitude:-73,isPublic:true,
        updatedAt:at(-25),providerFamilyKey:"NOTEEFY",detectedBookingUrl:url,bookingMethod:"PUBLIC_ONLINE",
        bookingAccessMode:"PUBLIC_SIGNED_OUT",monitoringMode:"LOCAL_READER_ONLY",automationEligibility:"NEEDS_REVIEW",
        automationReason:"OTHER",offerings:{create:{kind:"OUTDOOR",publicAccessStatus:"PUBLIC"}},
        monitoringStatus:{create:{reference:randomUUID(),state:"ENGINEERING_VERIFICATION_NEEDED",stateChangedAt:at(-9),
          lastFailureAt:at(-12)}}},include:{offerings:true}});
      const courseId=course.id,offeringId=course.offerings[0].id;
      const deviceId=randomUUID(),targetDate=at(1440).toISOString().slice(0,10);
      const base={userId:user.id,trafficClass:"TEST",syntheticMultiCycle:true,status:"CANCELLED",checkStatus:"STOPPED",
        mode:"OUTDOOR",date:new Date(targetDate),startTime:"06:00",endTime:"17:00",players:2,
        alertEmail:outdoorVerificationEmail,additionalEmails:[] as string[],preferences:{create:{courseId,offeringId,rank:1}}} as const;
      const s=await db.teeSearch.create({data:{...base,createdAt:at(-20)}});
      const i=await db.courseSupportIncident.create({data:{courseId,reference:randomUUID(),cycle:8,kind:"READER_CANDIDATE",
        courseNameSnapshot:name,platformSnapshot:"CUSTOM",bookingUrlSnapshot:url,status:"NEEDS_HUMAN",
        humanReviewReason:"AUTOMATION_STALLED",failureClass:"CHALLENGE",firstSeenAt:at(-17),lastSeenAt:at(-12),
        confirmedAt:at(-12),firstAffectedSearchId:s.id,engineeringOnly:true,activeRealSearchCount:0}});
      await db.courseMonitoringEvent.create({data:{courseId,incidentId:i.id,source:"COURSE_SUPPORT_RESPONDER",
        eventType:"AUTOMATION_ATTEMPTED",occurredAt:at(-30),message:"Prior calendar",evidenceUrl:url,
        audit:{action:"verify_dated_outdoor_sheet",cycle:7}}});
      const courseKey=getLocalReaderCourseKey(url)!,bookingUrl=getLocalReaderJobUrl(courseKey,targetDate,2,url);
      function reader(minute:number,status:string) {
        const id=randomUUID(),readerVersion="noteefy-rendered-v1";
        return {id,courseId,courseKey,targetDate,bookingUrl,players:2,deviceId,readerVersion,
          status:"COMPLETED" as const,requiredCapabilityKey:"NOTEEFY_RENDERED",requiredParserVersion:1,
          createdAt:at(minute-.1),claimedAt:at(minute),completedAt:at(minute+.1),jobExpiresAt:at(minute+3),
          result:{jobId:id,observedAt:at(minute).toISOString(),courseKey,evidenceAnchor:"SERVER_CLAIM",
            pageUrl:bookingUrl,pageTitle:name,readerVersion,status,slots:[]}};
      }
      for(const minute of [-17,-12])await db.localReaderJob.create({data:{...reader(minute,"ACCESS_CHALLENGE"),
        teeSearchId:s.id,purpose:"ALERT_CHECK",scheduleVersion:minute===-17?1:2}});
      const runtime="a".repeat(40),hash=(s:string)=>createHash("sha256").update(s).digest("hex");
      const device=hash("signed-reader-device:"+deviceId),from="chrome-extension-1.13.64",to="chrome-extension-1.13.65";
      const before=+at(-6),after=+at(-5),accepted=after;
      await db.localReaderAgent.create({data:{deviceId,readerVersion:"1.13.65",buildId:to,lastSeenAt:at(-1),
        capabilities:[{key:"NOTEEFY_RENDERED",parserVersion:1}]}});
      const find=()=>noteefyRechecks(db,[courseId],now);
      expect((await find()).size).toBe(0);
      await db.automationRun.create({data:{
        id:"reader-transition-"+hash(JSON.stringify([runtime,device,from,to,before,after,accepted,true])),
        promptVersion:"signed-reader-transition-v1",runtimeVersion:runtime,auditSchemaVersion:1,status:"COMPLETED",
        outcome:"reader_build_transition",startedAt:at(-5),completedAt:at(-5),audit:{device,from,to,before,after,accepted,eligible:true}}});
      const eligible=await find();
      expect(eligible.get(courseId)).toMatchObject({upgrade:true});
      process.argv=["node","fixture.ts","--responder","--rotation",name];
      vi.stubEnv("USERPROFILE","test");
      vi.stubEnv("SCHEDULED_VERIFICATION","1");
      vi.stubEnv("OUTDOOR_RECOVERY_IDS",courseId);
      const {reviewCandidates,requestCalendarCheck}=await import("../../../scripts/automation/verify-outdoor");
      const check=()=>reviewCandidates(db,[],eligible);
      expect(await reviewCandidates(db)).toHaveLength(0);
      expect(await check()).toHaveLength(1);
      const old=await db.teeSearch.create({data:{...base,createdAt:at(-48)}});
      expect(await check()).toHaveLength(0);
      const expired=await db.localReaderJob.create({data:{courseId,courseKey,targetDate,bookingUrl,players:2,
        status:"EXPIRED",purpose:"ALERT_CHECK",teeSearchId:old.id,createdAt:at(-47),jobExpiresAt:at(-42)}});
      await db.automationRun.create({data:{promptVersion:"outdoor-interrupted-check-v1",outcome:"test_prepared",
        status:"COMPLETED",startedAt:s.createdAt,completedAt:s.createdAt,
        audit:{incident:i.id,cycle:7,courseId,search:s.id,expiredJob:expired.id}}});
      expect(await check()).toHaveLength(1);
      await db.teeSearch.update({where:{id:old.id},data:{status:"PAUSED"}});
      expect((await find()).size).toBe(0);
      await db.teeSearch.update({where:{id:old.id},data:{status:"CANCELLED"}});
      const job=await db.localReaderJob.create({data:{...reader(-1,"NO_AVAILABILITY"),
        resultExpiresAt:at(5),purpose:"COURSE_VERIFICATION",
        verificationKey:createLocalReaderCourseVerificationKey(courseId,targetDate,2)}});
      expect((await find()).size).toBe(0);
      const proof=await noteefyRechecks(db,[courseId],now,new Map([[courseId,{id:job.id}]]));
      const bound=proof.get(courseId)!;
      expect(bound).toMatchObject({upgrade:true,device:deviceId});
      expect(validNoteefyRecheck(bound,job,targetDate,at(-2),now)).toBe(true);
      for(const mismatch of [{deviceId:"other"},{courseId:"other"},{verificationKey:"other"},{resultExpiresAt:at(-1)},
        {result:{...reader(-1,"ACCESS_CHALLENGE").result,jobId:job.id}},{result:{...reader(-1,"NO_AVAILABILITY").result,
          jobId:job.id,pageTitle:"Other course"}}])
        expect(validNoteefyRecheck(bound,{...job,...mismatch},targetDate,at(-2),now)).toBe(false);
      const [candidate]=await reviewCandidates(db,[],proof);
      const source={family:"NOTEEFY" as const,url,observedAt:job.createdAt,jobId:job.id};
      expect(await requestCalendarCheck(db,candidate,now,source)).toBe(false);
      expect(await requestCalendarCheck(db,candidate,now,{...source,noteefy:bound})).toBe(true);
      expect((await find()).size).toBe(0);
      expect(await db.courseSupportIncident.findUnique({where:{id:i.id}})).toMatchObject({
        status:"AUTO_INVESTIGATING",cycle:9,engineeringOnly:true,resolution:null});
      expect(await db.searchEmailDelivery.count({where:{teeSearchId:s.id}})).toBe(0);
      throw rollback;
    },{timeout:40000});
    throw Error("Expected rollback");
  } catch(error) {
    if(error!==rollback)throw error;
  } finally { process.argv=argv;vi.unstubAllEnvs();await client.$disconnect(); }
},55000);
