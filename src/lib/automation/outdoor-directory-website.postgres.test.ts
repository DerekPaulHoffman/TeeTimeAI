// @vitest-environment node
import { randomUUID } from "node:crypto";
import { PrismaClient, type Prisma } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { expect, it, vi } from "vitest";
import { directories } from "../local-reader/outdoor-directory";
import { recoverDirectoryWebsite } from "./outdoor-directory-website";
import { inspectOutdoorPlaceIdentity } from "./outdoor-place-identity";
import { sourceObservation } from "./outdoor-source-evidence";
import { recentlyRestoredWebsite } from "./outdoor-source-repair";

vi.mock("./outdoor-place-identity",()=>({inspectOutdoorPlaceIdentity:vi.fn()}));

const database=process.env.OUTDOOR_TEST_DATABASE_URL;
it.skipIf(!database)("rechecks directory authority after research and commits only a corroborated website with its history",async()=>{
  const target=new URL(database!);
  if(target.hostname!=="127.0.0.1" || target.pathname!=="/outdoor_preview")throw Error("Isolated outdoor database required");
  const client=new PrismaClient({adapter:new PrismaPg({connectionString:database!})});
  const rollback=new Error("Rollback directory evidence");
  try{
    await client.$transaction(async tx=>{
      // Keep the application transaction and every fixture row in the same
      // serializable transaction so this test never leaves a city job behind.
      const db=new Proxy(tx,{get:(t,key)=>key==="$transaction"?
        (work:(inner:Prisma.TransactionClient)=>Promise<boolean>)=>work(t):Reflect.get(t,key)}) as PrismaClient;
      const [clock]=await tx.$queryRaw<{now:Date}[]>`SELECT clock_timestamp() AS "now"`;
      const next=+clock.now-120000,checked=next-6*3600000,updatedAt=new Date(checked-10000);
      const name="Test Golf Course",website="https://parks.cityofomaha.org/golf/test";
      const row=await tx.course.create({data:{name,website,googlePlaceId:randomUUID(),updatedAt,
        address:"104 Golf Rd, Omaha, NE 68101, USA",latitude:41.2,longitude:-96.1,
        offerings:{create:{kind:"OUTDOOR",publicAccessStatus:"PUBLIC",providerFamilyKey:"SOURCE_MISSING"}},
        monitoringStatus:{create:{reference:randomUUID(),state:"ENGINEERING_VERIFICATION_NEEDED"}},
        supportIncident:{create:{reference:randomUUID(),kind:"NEEDS_ADAPTER",status:"NEEDS_HUMAN",updatedAt,
          courseNameSnapshot:name,bookingUrlSnapshot:website,providerFamilyKey:"parks.cityofomaha.org",
          platformSnapshot:"UNKNOWN",humanReviewReason:"AUTOMATION_STALLED",failureClass:"MISSING_SOURCE"}}},
        include:{supportIncident:true,monitoringStatus:true,offerings:true}});
      const i=row.supportIncident!,courseId=row.id;
      const c={...row,incidentId:i.id,cycle:i.cycle,revision:i.revision,incidentStatus:i.status,
        incidentUpdatedAt:i.updatedAt,directoryEligible:true,family:row.providerFamilyKey};
      async function signed(time:number){
        const id=randomUUID(),createdAt=new Date(time-1000),expires=new Date(time+230000);
        await tx.localReaderJob.create({data:{id,courseId,createdAt,status:"COMPLETED",purpose:"OFFICIAL_SOURCE_DISCOVERY",
          deviceId:"paired",courseKey:"directory:omaha",bookingUrl:directories.omaha,players:1,
          verificationKey:"directory:omaha:v2:"+Math.floor(+createdAt/3600000),
          targetDate:createdAt.toISOString().slice(0,10),requiredCapabilityKey:"OFFICIAL_SOURCE_RENDERED",
          requiredParserVersion:3,readerVersion:"directory-v1",claimedAt:new Date(time),completedAt:new Date(time+1000),
          jobExpiresAt:expires,resultExpiresAt:expires,result:{jobId:id,directory:"omaha",purpose:"OUTDOOR_DIRECTORY",
            observedAt:new Date(time).toISOString(),paused:false,entries:[],readerVersion:"directory-v1",
            readFailure:"NO_RESULT",readDiagnostic:"ACCESS_NOTICE"}}});
        return {kind:"directoryAccessNotice",reason:"DIRECTORY_ACCESS_NOTICE",job:id,observed:time,
          readDiagnostic:"ACCESS_NOTICE",readerResult:"NO_RESULT",url:"https://parks.omaha.gov/golf-course/"} as const;
      }
      const first=await signed(checked),notice=await signed(next);
      const previous={checked,outcome:first.reason,fingerprint:"fixture",sourceReview:1 as const};
      const site="https://test-course.example.org/";
      const lookup=vi.mocked(inspectOutdoorPlaceIdentity);
      lookup.mockResolvedValue({kind:"MATCHING_OFFICIAL_WEBSITE",website:site});
      const recover=()=>recoverDirectoryWebsite(db,c,notice,previous,()=>true);
      expect(await recover()).toBe(false);
      expect(lookup).not.toHaveBeenCalled();
      await tx.automationRun.create({data:sourceObservation(c,first,checked,next,"a".repeat(40))!});
      const offering={id:row.offerings[0].id};
      await tx.courseOffering.update({where:offering,data:{bookingUrl:site}});
      expect(await recover()).toBe(false);
      expect(lookup).not.toHaveBeenCalled();
      await tx.courseOffering.update({where:offering,data:{bookingUrl:null}});
      lookup.mockImplementationOnce(async()=>{
        await tx.googlePlaceReview.create({data:{googlePlaceId:row.googlePlaceId!,name,classification:"fixture",
          reviewedAt:updatedAt,evidenceUrl:website}});
        return {kind:"MATCHING_OFFICIAL_WEBSITE",website:site};
      });
      expect(await recover()).toBe(false);
      expect(lookup).toHaveBeenCalledOnce();
      expect(await tx.courseAutomationDiscovery.count({where:{courseId}})).toBe(0);
      await tx.googlePlaceReview.update({where:{googlePlaceId:row.googlePlaceId!},data:{active:false}});
      expect(await recover()).toBe(true);
      expect(await recover()).toBe(false);
      expect(lookup).toHaveBeenCalledTimes(2);
      const after=await tx.course.findUniqueOrThrow({where:{id:courseId},
        include:{supportIncident:true,monitoringStatus:true,offerings:true,automationDiscoveries:true,monitoringEvents:true}});
      expect(after).toMatchObject({website:site,detectedBookingUrl:null,providerFamilyKey:"SOURCE_MISSING",
        supportIncident:i,monitoringStatus:row.monitoringStatus,offerings:[{...offering,bookingUrl:null}],
        automationDiscoveries:[{sourceUrl:site,bookingUrl:null,evidence:{calendarVerified:false,
          previousWebsite:website,directoryJob:notice.job,priorDirectoryJob:first.job}}],
        monitoringEvents:[{eventType:"AUTOMATION_ATTEMPTED",audit:{monitoringProofRecorded:false}}]});
      expect(await recentlyRestoredWebsite(tx,{id:c.id,name,cycle:i.cycle,failure:i.failureClass},
        site,new Date(+after.updatedAt+1000))).toBe(true);
      throw rollback;
    },{isolationLevel:"Serializable",timeout:30000});
    throw Error("Expected rollback");
  }catch(error){if(error!==rollback)throw error;}
  finally{await client.$disconnect();}
},45000);
