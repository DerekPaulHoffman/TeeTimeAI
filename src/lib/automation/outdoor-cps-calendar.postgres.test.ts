// @vitest-environment node
import {randomUUID} from "node:crypto";
import {PrismaPg} from "@prisma/adapter-pg";
import {PrismaClient} from "@prisma/client";
import {expect,it} from "vitest";
import {detachedCpsReview,missingCpsReview} from "./outdoor-cps-calendar";
import {outdoorVerificationEmail as email,outdoorVerificationOwner as owner} from "./outdoor-verification-owner";

const database=process.env.OUTDOOR_TEST_DATABASE_URL;
it.skipIf(!database)("admits a detached calendar and one interrupted follow-up without overriding current demand or decisions",async()=>{
  const target=new URL(database!);
  if(target.hostname!=="127.0.0.1" || target.pathname!=="/outdoor_preview")throw Error("Isolated outdoor database required");
  const prisma=new PrismaClient({adapter:new PrismaPg({connectionString:database!})});
  const rollback=new Error("Rollback calendar fixtures");
  try {
    await prisma.$transaction(async db=>{
      const name="Town Golf Course", url="https://town.cps.golf/", website="https://town.example.org/golf/";
      const address="100 Main St, Minneapolis, MN 55407, USA", createdAt=new Date(Date.now()-86400000);
      const {id:courseId}=await db.course.create({data:{name,address,website,latitude:45,longitude:-93,isPublic:true,
        providerFamilyKey:"CPS",detectedPlatform:"CUSTOM",detectedBookingUrl:url,monitoringMode:"AUTOMATIC",
        bookingMethod:"UNKNOWN",bookingAccessMode:"UNKNOWN",automationReason:"OTHER",automationEligibility:"NEEDS_REVIEW",
        offerings:{create:{kind:"OUTDOOR",providerFamilyKey:"SOURCE_MISSING",publicAccessStatus:"PUBLIC"}},
        monitoringStatus:{create:{reference:randomUUID(),state:"ENGINEERING_VERIFICATION_NEEDED"}},
        supportIncident:{create:{reference:randomUUID(),kind:"NEEDS_ADAPTER",courseNameSnapshot:name,
          platformSnapshot:"CUSTOM",providerFamilyKey:"CPS",bookingUrlSnapshot:url+"onlineresweb/search-teetime",
          humanReviewReason:"SOURCE_UNVERIFIED",failureClass:"MISSING_SOURCE",status:"NEEDS_HUMAN",
          activeRealSearchCount:0,engineeringOnly:false}}}});
      const eligible=async(scheduled=true)=>(await db.$queryRaw`SELECT c.id FROM "Course" c JOIN "CourseSupportIncident" i
        ON i."courseId"=c.id WHERE c.id=${courseId} AND ${detachedCpsReview(scheduled)}`);
      expect(await eligible(false)).toHaveLength(0);
      expect(await eligible()).toHaveLength(1);
      const discovered=async(scheduled=true)=>db.$queryRaw`SELECT c.id FROM "Course" c JOIN "CourseSupportIncident" i
        ON i."courseId"=c.id WHERE c.id=${courseId} AND ${missingCpsReview(scheduled)}`;
      expect(await discovered()).toHaveLength(0);
      await db.course.update({where:{id:courseId},data:{providerFamilyKey:"SOURCE_MISSING",detectedBookingUrl:null,
        automationEligibility:"UNKNOWN",automationReason:"NONE"}});
      await db.courseSupportIncident.update({where:{courseId},data:{status:"AUTO_INVESTIGATING",
        bookingUrlSnapshot:website,humanReviewReason:null,providerFamilyKey:"town.example.org"}});
      expect(await discovered(false)).toHaveLength(0);
      expect(await discovered()).toHaveLength(1);
      for(const patch of [{activeRealSearchCount:1},{decisionAt:createdAt},{ownerNotifiedAt:createdAt},
        {bookingUrlSnapshot:"https://other.example.org/"},{nextAttemptAt:new Date(Date.now()+3600000)}]) {
        await db.courseSupportIncident.update({where:{courseId},data:patch});
        expect(await discovered()).toHaveLength(0);
        await db.courseSupportIncident.update({where:{courseId},data:{activeRealSearchCount:0,decisionAt:null,
          ownerNotifiedAt:null,nextAttemptAt:null,bookingUrlSnapshot:website}});
      }
      await db.course.update({where:{id:courseId},data:{providerFamilyKey:"CPS",detectedBookingUrl:url,
        automationEligibility:"NEEDS_REVIEW",automationReason:"OTHER"}});
      await db.courseSupportIncident.update({where:{courseId},data:{status:"NEEDS_HUMAN",providerFamilyKey:"CPS",
        bookingUrlSnapshot:url+"onlineresweb/search-teetime",humanReviewReason:"SOURCE_UNVERIFIED"}});
      expect(await eligible()).toHaveLength(1);
      for(const patch of [{activeRealSearchCount:1},{decisionAt:createdAt},{ownerNotifiedAt:createdAt},
        {bookingUrlSnapshot:"https://another.cps.golf/"},{nextAttemptAt:new Date(Date.now()+3600000)}]) {
        await db.courseSupportIncident.update({where:{courseId},data:patch});
        expect(await eligible()).toHaveLength(0);
        await db.courseSupportIncident.update({where:{courseId},data:{activeRealSearchCount:0,decisionAt:null,
          ownerNotifiedAt:null,nextAttemptAt:null,bookingUrlSnapshot:url+"onlineresweb/search-teetime"}});
      }
      const {id:incidentId,cycle}=await db.courseSupportIncident.update({where:{courseId},data:{
        status:"AUTO_INVESTIGATING",cycle:{increment:1},failureClass:"UNKNOWN",humanReviewReason:null,
        nextAttemptAt:createdAt,engineeringOnly:true,bookingUrlSnapshot:url}});
      await db.course.update({where:{id:courseId},data:{monitoringMode:"LOCAL_READER_ONLY",
        bookingAccessMode:"PUBLIC_SIGNED_OUT",bookingMethod:"PUBLIC_ONLINE"}});
      await db.courseMonitoringStatus.update({where:{courseId},data:{state:"AUTO_INVESTIGATING",
        stateChangedAt:createdAt,revalidationRequestedAt:createdAt}});
      const marker=(detachedCps:string)=>db.courseMonitoringEvent.create({data:{courseId,incidentId,
        eventType:"AUTOMATION_ATTEMPTED",source:"COURSE_SUPPORT_RESPONDER",evidenceUrl:url,
        audit:{action:"verify_dated_outdoor_sheet",cycle,detachedCps,website,address}}});
      await marker("initial");
      expect(await eligible()).toHaveLength(0);
      const user=await db.user.create({data:{clerkUserId:owner,email}});
      const {id}=await db.teeSearch.create({data:{userId:user.id,trafficClass:"TEST",syntheticMultiCycle:true,
        status:"PAUSED",checkStatus:"STOPPED",mode:"OUTDOOR",createdAt,date:createdAt,startTime:"06:00",
        endTime:"17:00",players:2,alertEmail:email,additionalEmails:[],preferences:{create:{courseId,rank:1}}}});
      expect(await eligible()).toHaveLength(0);
      await db.teeSearch.update({where:{id},data:{status:"CANCELLED",nextCheckAt:null}});
      expect(await eligible()).toHaveLength(1);
      await db.course.update({where:{id:courseId},data:{website:website+"moved"}});
      expect(await eligible()).toHaveLength(0);
      await db.course.update({where:{id:courseId},data:{website}});
      await marker("followup");
      expect(await eligible()).toHaveLength(0);
      throw rollback;
    },{timeout:20000});
    throw Error("Expected test rollback");
  } catch(e) {
    if(e!==rollback)throw e;
  } finally {
    await prisma.$disconnect();
  }
},30000);
