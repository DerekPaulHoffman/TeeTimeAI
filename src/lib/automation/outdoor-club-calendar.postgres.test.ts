// @vitest-environment node
import { randomUUID } from "node:crypto";
import { PrismaClient,Prisma } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { expect, it, vi } from "vitest";
import { clubReview } from "./outdoor-club-admission";
import { outdoorVerificationOwner,outdoorVerificationEmail } from "./outdoor-verification-owner";

vi.mock("node:fs",async original=>{
  const fs=await original<typeof import("node:fs")>();
  return {...fs,readFileSync:(file:string,...options:[])=>String(file).endsWith("outdoor-sources.json")?
    "[]":fs.readFileSync(file,...options)};
});
const database=process.env.OUTDOOR_TEST_DATABASE_URL;
it.skipIf(!database)("rechecks only the eligible club and leaves the nonpublic simulator and shared binding intact",async()=>{
  const target=new URL(database!);
  if(target.hostname!=="127.0.0.1" || target.pathname!=="/outdoor_preview")throw Error("Isolated outdoor database required");
  const client=new PrismaClient({adapter:new PrismaPg({connectionString:database!})});
  const rollback=new Error("Rollback club fixtures");
  const original=process.argv;
  try{
    await client.$transaction(async db=>{
      const name="Town Golf Club",url="https://www.chronogolf.com/club/town-golf-club";
      const [{now}]=await db.$queryRaw<{now:Date}[]>`SELECT now() AT TIME ZONE 'UTC' AS now`;
      const at=(n:number)=>new Date(+now+n*60000);
      const c=await db.course.create({data:{name,website:"https://town.example/",address:"1 Main Rd, Town, CT 06000, USA",
        latitude:41,longitude:-72,isPublic:true,isManual:false,timeZone:"America/New_York",updatedAt:at(-50),
        providerFamilyKey:"CHRONOGOLF",detectedBookingUrl:url,detectedPlatform:"CHRONOGOLF",
        bookingMetadata:{clubId:123,courseIds:[randomUUID(),randomUUID(),randomUUID()],bookingBaseUrl:url},
        bookingMethod:"PUBLIC_ONLINE",bookingAccessMode:"PUBLIC_SIGNED_OUT",monitoringMode:"AUTOMATIC",
        automationEligibility:"ALLOWED",automationReason:"NONE",
        monitoringStatus:{create:{reference:randomUUID(),stateChangedAt:at(-25),state:"ENGINEERING_VERIFICATION_NEEDED",
          lastSuccessfulAt:at(-45),lastFailureAt:at(-30)}},
        supportIncident:{create:{reference:randomUUID(),kind:"BLOCKED_TOOLING",courseNameSnapshot:name,
          providerFamilyKey:"CHRONOGOLF",bookingUrlSnapshot:url,engineeringOnly:true,
          platformSnapshot:"CHRONOGOLF",humanReviewReason:"AUTOMATION_STALLED",failureClass:"AUTH",status:"NEEDS_HUMAN"}}},
        include:{supportIncident:true}});
      const sim=await db.courseOffering.create({data:{kind:"SIMULATOR",courseId:c.id,active:true,
        publicAccessStatus:"NOT_PUBLIC",automationEligibility:"BLOCKED",monitoringState:"FINAL_IDENTITY",
        bookingUrl:"https://town.example/indoor/"}});
      const outdoor=await db.courseOffering.create({data:{id:"outdoor-"+c.id,kind:"OUTDOOR",courseId:c.id,active:true,
        publicAccessStatus:"PUBLIC",providerFamilyKey:"CHRONOGOLF",bookingUrl:url,monitoringMode:"AUTOMATIC",
        automationEligibility:"ALLOWED"}});
      const select=(scheduled:boolean)=>db.$queryRaw<{club:string|null}[]>(Prisma.sql`SELECT ${clubReview(scheduled)} AS club FROM "Course" c
        JOIN "CourseSupportIncident" i ON i."courseId"=c.id WHERE c.id=${c.id}`);
      expect((await select(false))[0].club).toBeNull();
      const first=(await select(true))[0].club;
      expect(first).toBeTruthy();
      process.argv=["node","fixture.ts","--apply","--responder","--rotation",name];
      vi.stubEnv("USERPROFILE","test");
      vi.stubEnv("SCHEDULED_VERIFICATION","1");
      vi.stubEnv("OUTDOOR_RECOVERY_IDS",c.id);
      const {reviewCandidates,requestCalendarCheck}=await import("../../../scripts/automation/verify-outdoor");
      const check=()=>reviewCandidates(db);
      expect((await check())[0]?.club).toBe(first);
      await db.courseOffering.update({where:{id:sim.id},data:{publicAccessStatus:"PUBLIC"}});
      expect(await check()).toEqual([]);
      await db.courseOffering.update({where:{id:sim.id},data:{publicAccessStatus:"NOT_PUBLIC",monitoringRevision:{increment:1}}});
      expect((await check())[0]?.club).not.toBe(first);
      await db.courseSupportIncident.update({where:{id:c.supportIncident!.id},data:{activeRealSearchCount:1}});
      expect(await check()).toEqual([]);
      await db.courseSupportIncident.update({where:{id:c.supportIncident!.id},data:{activeRealSearchCount:0}});
      const before=await db.courseOffering.findUnique({where:{id:sim.id}});
      const [candidate]=await check();
      expect(await requestCalendarCheck(db,candidate,at(0),{family:"CHRONOGOLF",url,observedAt:at(-28),jobId:"stale"})).toBe(false);
      expect(await requestCalendarCheck(db,candidate,at(0),{family:"CHRONOGOLF",url,observedAt:at(-1),jobId:"fresh"})).toBe(true);
      expect(await check()).toEqual([]);
      expect(await db.courseSupportIncident.findUnique({where:{id:c.supportIncident!.id}})).toMatchObject({
        status:"AUTO_INVESTIGATING",cycle:c.supportIncident!.cycle+1,resolution:null,engineeringOnly:true});
      const user=await db.user.create({data:{clerkUserId:outdoorVerificationOwner,email:outdoorVerificationEmail}});
      const test=await db.teeSearch.create({data:{userId:user.id,createdAt:at(-800),status:"CANCELLED",checkStatus:"STOPPED",
        syntheticMultiCycle:true,trafficClass:"TEST",mode:"OUTDOOR",date:at(1000),startTime:"06:00",endTime:"17:00",players:2,
        alertEmail:outdoorVerificationEmail,additionalEmails:[],preferences:{create:{courseId:c.id,offeringId:outdoor.id,rank:1}}}});
      await db.courseMonitoringStatus.update({where:{courseId:c.id},data:{lastFailureAt:at(-850),revalidationRequestedAt:at(-801)}});
      const event=(resumed:boolean)=>db.courseMonitoringEvent.create({data:{courseId:c.id,incidentId:c.supportIncident!.id,
        occurredAt:test.createdAt,
        source:"COURSE_SUPPORT_RESPONDER",eventType:"AUTOMATION_ATTEMPTED",message:"Observed public calendar",evidenceUrl:url,
        audit:{action:"verify_club_calendar",cycle:c.supportIncident!.cycle+1,resumed,offeringId:outdoor.id,
          verificationStartedAt:test.createdAt.toISOString()}}});
      await event(false);
      expect(await check()).toEqual([]);
      await db.courseSupportIncident.update({where:{id:c.supportIncident!.id},data:{nextAttemptAt:at(-5)}});
      const [followup]=await check();
      expect(followup?.club).toBeTruthy();
      expect(await requestCalendarCheck(db,followup,at(0),{family:"CHRONOGOLF",url,observedAt:at(-0.5),jobId:"new"})).toBe(true);
      await event(true);
      const updated=await db.courseSupportIncident.update({where:{id:c.supportIncident!.id},data:{nextAttemptAt:at(-1)}});
      expect(updated.cycle).toBe(c.supportIncident!.cycle+1);
      expect(await check()).toEqual([]);
      expect(await db.courseOffering.findUnique({where:{id:sim.id}})).toEqual(before);
      expect(await db.courseOffering.findUnique({where:{id:outdoor.id}})).toEqual(outdoor);
      expect((await db.course.findUnique({where:{id:c.id}}))!.updatedAt).toEqual(c.updatedAt);
      expect(await db.searchEmailDelivery.count()).toBe(0);
      throw rollback;
    },{timeout:30000});
    throw Error("Rollback expected");
  }catch(error){if(error!==rollback)throw error;}
  finally{process.argv=original;vi.unstubAllEnvs();await client.$disconnect();}
},40000);
