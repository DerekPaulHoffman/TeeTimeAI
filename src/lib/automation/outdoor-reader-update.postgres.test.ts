// @vitest-environment node
import {createHash,randomUUID} from "node:crypto";
import {PrismaPg} from "@prisma/adapter-pg";
import {PrismaClient} from "@prisma/client";
import {expect,it} from "vitest";
import {getLocalReaderCourseKey,getLocalReaderJobUrl} from "@/lib/local-reader/course-key";
import {liveReaderBuildId,liveReaderVersion} from "@/lib/local-reader/heartbeat-gap";
import {outdoorVerificationOwner,outdoorVerificationEmail} from "./outdoor-verification-owner";
import {reviewLateReaderCourse} from "./outdoor-reader-update";

const database=process.env.OUTDOOR_TEST_DATABASE_URL;
it.skipIf(!database)("uses a missed reader update once, respects demand and distinguishes blocked access from monitoring",async()=>{
  const target=new URL(database!);
  if(target.hostname!=="127.0.0.1" || target.pathname!=="/outdoor_preview")throw Error("Isolated outdoor database required");
  const client=new PrismaClient({adapter:new PrismaPg({connectionString:database!})});
  const rollback=new Error("Rollback reader checks");
  try {
    await client.$transaction(async db=>{
      const user=await db.user.create({data:{clerkUserId:outdoorVerificationOwner,email:outdoorVerificationEmail}});
      const now=new Date(), at=(n:number)=>new Date(+now+n*60000);
      const targetDate=at(1440).toISOString().slice(0,10);
      const url="https://townweb.myvscloud.com/webtrac/web/search.html?module=GR&secondarycode=8&numberofholes=9";
      const courseKey=getLocalReaderCourseKey(url)!;
      const bookingUrl=getLocalReaderJobUrl(courseKey,targetDate,2,url);
      const runtime="a".repeat(40), readerVersion="webtrac-rendered-v2";
      const deviceId="test-reader",hash=(s:string)=>createHash("sha256").update(s).digest("hex");
      const device=hash("signed-reader-device:"+deviceId),from="chrome-extension-1.13.62",to=liveReaderBuildId;
      const before=+at(-4),after=+at(-3),accepted=after;
      const agent={deviceId,readerVersion:liveReaderVersion,buildId:liveReaderBuildId,
        lastSeenAt:now,capabilities:[{key:"WEBTRAC_RENDERED",parserVersion:2}]};
      await db.localReaderAgent.create({data:agent});
      const event={id:"reader-transition-"+hash(JSON.stringify([runtime,device,from,to,before,after,accepted,true])),
        promptVersion:"signed-reader-transition-v1",runtimeVersion:runtime,auditSchemaVersion:1,status:"COMPLETED" as const,
        outcome:"reader_build_transition",startedAt:at(-3),completedAt:at(-3),audit:{device,from,to,before,after,accepted,eligible:true}};
      const check=(id:string,delay=0)=>reviewLateReaderCourse(db,id,runtime,new Date(+now+delay),()=>true);
      for(const blocked of [true,false]) {
        const name="Town Golf";
        const course=await db.course.create({data:{name,stateCode:"CT",timeZone:"America/New_York",
          latitude:41,longitude:-73,isPublic:true,updatedAt:at(-12),providerFamilyKey:"WEBTRAC",
          detectedBookingUrl:url,bookingMetadata:{provider:"WEBTRAC",bookingBaseUrl:url,courseCode:"8",roundHoles:9},
          bookingMethod:"PUBLIC_ONLINE",bookingAccessMode:"PUBLIC_SIGNED_OUT",monitoringMode:"LOCAL_READER_ONLY",
          automationEligibility:"NEEDS_REVIEW",automationReason:"OTHER",
          offerings:{create:{kind:"OUTDOOR",publicAccessStatus:"PUBLIC"}},
          monitoringStatus:{create:{reference:randomUUID(),state:"ENGINEERING_VERIFICATION_NEEDED",lastFailureAt:at(-8)}}},
          include:{offerings:true}});
        const courseId=course.id,offeringId=course.offerings[0].id;
        const search=await db.teeSearch.create({data:{userId:user.id,trafficClass:"TEST",syntheticMultiCycle:true,
          status:"CANCELLED",checkStatus:"STOPPED",mode:"OUTDOOR",createdAt:at(-9),date:new Date(targetDate),
          startTime:"06:00",endTime:"17:00",players:2,alertEmail:outdoorVerificationEmail,additionalEmails:[],
          preferences:{create:{courseId,offeringId,rank:1}}}});
        await db.courseSupportIncident.create({data:{courseId,reference:randomUUID(),kind:"READER_CANDIDATE",
          courseNameSnapshot:name,platformSnapshot:"CUSTOM",bookingUrlSnapshot:url,status:"NEEDS_HUMAN",
          humanReviewReason:"READER_RELOAD_REQUIRED",failureClass:"READER_PARSER_MISSING",
          escalatedAt:at(-2),firstSeenAt:at(-9),lastSeenAt:at(-8),firstAffectedSearchId:search.id,
          engineeringOnly:true,activeRealSearchCount:0}});
        const jobId=randomUUID(), result={jobId,observedAt:at(-8).toISOString(),courseKey,
          evidenceAnchor:"SERVER_CLAIM",pageUrl:bookingUrl,pageTitle:"Reader error: The public page did not render "+targetDate+" in time.",
          readerVersion,status:"READER_ERROR",slots:[]};
        await db.localReaderJob.create({data:{id:jobId,teeSearchId:search.id,courseId,courseKey,targetDate,bookingUrl,
          createdAt:at(-8),claimedAt:at(-8),completedAt:at(-7),jobExpiresAt:at(-5),players:2,
          status:"COMPLETED",deviceId,purpose:"ALERT_CHECK",scheduleVersion:1,readerVersion,
          requiredCapabilityKey:"WEBTRAC_RENDERED",requiredParserVersion:1,result}});
        if(blocked) {
          expect(await check(courseId)).toBeUndefined();
          await db.automationRun.create({data:event});
          await db.teeSearch.update({where:{id:search.id},data:{status:"PAUSED"}});
          expect(await check(courseId)).toBeUndefined();
          await db.teeSearch.update({where:{id:search.id},data:{status:"CANCELLED"}});
        }
        expect(await check(courseId)).toBe("queued");
        expect(await check(courseId)).toBeUndefined();
        const job=await db.localReaderJob.findFirstOrThrow({where:{courseId,purpose:"COURSE_VERIFICATION"}});
        const claimedAt=new Date(+now+1000), completedAt=new Date(+now+2000);
        await db.localReaderJob.update({where:{id:job.id},data:{status:"COMPLETED",deviceId:"wrong",readerVersion,
          claimedAt,completedAt,result:{...result,jobId:job.id,observedAt:claimedAt.toISOString(),
            pageTitle:blocked?"Reader error: The public course search returned HTTP 403.":"WebTrac Tee Time Search - Town, CT",
            status:blocked?"ACCESS_CHALLENGE":"NO_AVAILABILITY"}}});
        expect(await check(courseId,3000)).toBeUndefined();
        await db.localReaderJob.update({where:{id:job.id},data:{deviceId}});
        expect(await check(courseId,4000)).toBe(blocked?"access restricted":"verification requested");
        expect(await check(courseId,5000)).toBeUndefined();
        expect(await db.courseSupportIncident.findUnique({where:{courseId}})).toMatchObject({
          status:blocked?"NEEDS_HUMAN":"AUTO_INVESTIGATING",humanReviewReason:blocked?"CAPTCHA_OR_QUEUE":null,
          failureClass:blocked?"CHALLENGE":"UNKNOWN",resolution:null,lastSeenAt:at(-8)});
        expect(await db.localReaderJob.count({where:{courseId}})).toBe(2);
        expect((await db.localReaderJob.findUnique({where:{id:jobId}}))?.result).toEqual(result);
        expect(await db.searchEmailDelivery.count({where:{teeSearchId:search.id}})).toBe(0);
      }
      throw rollback;
    },{timeout:30000});
    throw Error("Expected rollback");
  } catch(error) {
    if(error!==rollback) throw error;
  } finally { await client.$disconnect(); }
},45000);
