// @vitest-environment node
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { expect, it } from "vitest";
import { countyRosterReview } from "./outdoor-county-roster";
import { countySites } from "./outdoor-county-sites";
import { deferredSourceSchedule, sourceObservation, sourceWatchSnapshot } from "./outdoor-source-evidence";
import type { WatchPlan } from "./outdoor-watch";

const database=process.env.OUTDOOR_TEST_DATABASE_URL;
it.skipIf(!database)("schedules a missing county sibling and revalidates deadlines through one busy tick",async()=>{
  const target=new URL(database!);
  if(target.hostname!=="127.0.0.1" || target.pathname!=="/outdoor_preview")throw Error("Isolated outdoor database required");
  const client=new PrismaClient({adapter:new PrismaPg({connectionString:database!})});
  const rollback=new Error("Rollback county fixtures");
  try {
    await client.$transaction(async db=>{
      const site=countySites[2],sha="7".repeat(40);
      const row=await db.course.create({data:{
        name:site.name,website:site.page,address:site.address,timeZone:"America/Los_Angeles",
        latitude:47.67,longitude:-117.08,isPublic:true,isManual:false,
        bookingMethod:"UNKNOWN",bookingAccessMode:"UNKNOWN",monitoringMode:"AUTOMATIC",
        providerFamilyKey:"SOURCE_MISSING",automationEligibility:"UNKNOWN",automationReason:"NONE",
        offerings:{create:{kind:"OUTDOOR",publicAccessStatus:"PUBLIC",providerFamilyKey:"SOURCE_MISSING"}},
        monitoringStatus:{create:{reference:randomUUID(),state:"ENGINEERING_VERIFICATION_NEEDED"}},
        supportIncident:{create:{reference:randomUUID(),kind:"NEEDS_ADAPTER",courseNameSnapshot:site.name,
          providerFamilyKey:"www.spokanecounty.gov",bookingUrlSnapshot:site.former,
          platformSnapshot:"UNKNOWN",humanReviewReason:"SOURCE_UNVERIFIED",failureClass:"MISSING_SOURCE",status:"NEEDS_HUMAN"}}},
        include:{supportIncident:true}});
      const incident=row.supportIncident!;
      const select=async (enabled=true,ids=[row.id])=>db.$queryRaw<{id:string}[]>`SELECT c.id FROM "Course" c
        JOIN "CourseSupportIncident" i ON i."courseId"=c.id WHERE ${countyRosterReview(enabled,ids)}`;
      expect(await select()).toEqual([{id:row.id}]);
      expect(await select(false)).toEqual([]);
      expect(await select(true,[])).toEqual([]);
      expect(await select(true,["c"+"9".repeat(24)])).toEqual([]);
      const checked=+row.updatedAt+60000,next=checked+12*3600000;
      const watch:WatchPlan={courseId:row.id,incidentId:incident.id,revision:incident.revision,
        cycle:incident.cycle,reason:"COUNTY_PAGE_DENIED",checked,next};
      const proof=sourceObservation({...row,incidentId:incident.id,revision:incident.revision,cycle:incident.cycle},
        {kind:"countyProbe",url:"https://spokanecounty.szenconnect.com/",page:site.page,
          httpStatus:404,pageStatus:403,reason:watch.reason},checked,next,sha)!;
      const plan=sourceWatchSnapshot({verified:new Map([[row.id,watch]])},new Date(checked),false,sha)!;
      await db.automationRun.createMany({data:[plan,proof]});
      const review=()=>deferredSourceSchedule(db,new Date(checked+600000),sha);
      expect((await review())?.audit.rows).toEqual([watch]);
      await db.courseSupportIncident.update({where:{id:incident.id},data:{activeRealSearchCount:1}});
      expect(await select()).toEqual([]);
      expect(await review()).toBeNull();
      await db.courseSupportIncident.update({where:{id:incident.id},data:{activeRealSearchCount:0,
        bookingUrlSnapshot:countySites[0].former}});
      expect(await select()).toEqual([]);
      await db.course.update({where:{id:row.id},data:{address:countySites[0].address}});
      await db.courseSupportIncident.update({where:{id:incident.id},data:{bookingUrlSnapshot:site.page}});
      expect(await select()).toEqual([]);
      throw rollback;
    },{timeout:20000});
    throw Error("Expected test rollback");
  } catch(error) {
    if(error!==rollback)throw error;
  } finally {await client.$disconnect();}
},30000);
