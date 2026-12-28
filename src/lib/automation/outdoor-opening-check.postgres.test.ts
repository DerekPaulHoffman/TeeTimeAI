// @vitest-environment node
import {randomUUID} from "node:crypto";
import {PrismaPg} from "@prisma/adapter-pg";
import {PrismaClient} from "@prisma/client";
import {expect,it} from "vitest";
import {publicSheets} from "../local-reader/course-key";
import {createLocalReaderCourseVerificationKey} from "../local-reader/course-verification-key";
import {dueOpeningChecks} from "./outdoor-opening-check";
import {sheetRechecks} from "./outdoor-sheet-recheck";

const database = process.env.OUTDOOR_TEST_DATABASE_URL;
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
