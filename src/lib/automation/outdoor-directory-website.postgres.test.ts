// @vitest-environment node
import { randomUUID } from "node:crypto";
import { PrismaClient, type Prisma } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { expect, it, vi } from "vitest";
import { directories } from "../local-reader/outdoor-directory";
import { currentCityReview, recoverDirectoryWebsite } from "./outdoor-directory-website";
import { saveCityObservation,hasCityObservation,cityContact,cityAlternateDate,cityBatchAlternate } from "./outdoor-city-calendar";
import { inspectOutdoorPlaceIdentity } from "./outdoor-place-identity";
import { sourceObservation } from "./outdoor-source-evidence";
import { recentlyRestoredWebsite } from "./outdoor-source-repair";

vi.mock("./outdoor-place-identity",()=>({inspectOutdoorPlaceIdentity:vi.fn()}));

const database=process.env.OUTDOOR_TEST_DATABASE_URL;
it.skipIf(!database).each(["website","calendar"])("rechecks authority and records the corroborated %s without monitoring credit",async mode=>{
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
      // Derive the expected date independently of the application. UTC and
      // Omaha roll over at different times, and a run may cross midnight.
      const [clock]=await tx.$queryRaw<{now:Date;today:string;tomorrow:string}[]>`
        WITH sample AS (SELECT clock_timestamp() AS instant),
          local_day AS (SELECT instant, (instant AT TIME ZONE 'America/Chicago')::date AS today FROM sample)
        SELECT instant AS "now", to_char(today,'YYYY-MM-DD') AS today,
          to_char(today+1,'YYYY-MM-DD') AS tomorrow FROM local_day`;
      const next=+clock.now-120000,checked=next-6*3600000,updatedAt=new Date(checked-10000);
      const name="Test Golf Course",website="https://parks.cityofomaha.org/golf/test";
      const row=await tx.course.create({data:{name,website,googlePlaceId:randomUUID(),updatedAt,timeZone:"America/Chicago",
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
      const lookup=vi.mocked(inspectOutdoorPlaceIdentity).mockReset();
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
      const review={checked,next,job:notice.job,priorJob:first.job,observed:next};
      const observed={...review,id:c.id,incidentId:i.id,revision:i.revision,cycle:i.cycle,day:clock.tomorrow,
        readAt:+clock.now,facility:180,providerCourse:"b".repeat(24)};
      const runtime="e".repeat(40);
      expect(await currentCityReview(tx,c,review)).toBe(true);
      expect(await currentCityReview(tx,c,{...review,priorJob:notice.job})).toBe(false);
      expect(await currentCityReview(tx,{...c,revision:c.revision+1},review)).toBe(false);
      expect(await hasCityObservation(tx,observed,updatedAt,runtime,clock.now)).toBe(false);
      expect(await saveCityObservation(tx,observed,updatedAt,runtime,clock.now)).toBe(true);
      expect(await hasCityObservation(tx,observed,updatedAt,runtime,new Date(+clock.now+301000))).toBe(false);
      expect(await hasCityObservation(tx,observed,updatedAt,"f".repeat(40),clock.now)).toBe(false);
      expect(await hasCityObservation(tx,{...observed,facility:202},updatedAt,runtime,clock.now)).toBe(false);
      expect(await hasCityObservation(tx,observed,new Date(+updatedAt+1),runtime,clock.now)).toBe(false);
      // Another real calendar read can use a still-current signed directory
      // after the first process died. It cannot extend the earlier receipt.
      const later=new Date(+clock.now+600000);
      expect(await saveCityObservation(tx,observed,updatedAt,runtime,later)).toBe(false);
      expect(await saveCityObservation(tx,{...observed,readAt:+later},updatedAt,runtime,later)).toBe(true);
      expect(await hasCityObservation(tx,observed,updatedAt,runtime,later)).toBe(false);
      if(mode==="calendar") {
        const {requestCalendarCheck}=await import("../../../scripts/automation/verify-outdoor");
        const url="https://city-of-omaha.book.teeitup.com/?course=180";
        const candidate={...c,incidentStatus:"NEEDS_HUMAN" as const};
        const source={family:"TEEITUP" as const,url,observedAt:clock.now,jobId:null,municipal:true,cityReview:observed};
        vi.stubEnv("OUTDOOR_OPENING_RELEASE",runtime);
        // Use a separate simulated daytime receipt so this test works even
        // when UTC tomorrow and local tomorrow are on different days.
        const daytime=new Date(clock.now.toISOString().slice(0,10)+"T18:00:00Z");
        if(daytime<=clock.now)daytime.setUTCDate(daytime.getUTCDate()+1);
        const emptyDay=new Date(+daytime+86400000).toISOString().slice(0,10);
        const day=new Date(+daytime+172800000).toISOString().slice(0,10);
        const second={...observed,job:randomUUID(),observed:+daytime-60000,readAt:+daytime,emptyDay,day};
        const tickets=new Map([[courseId,second]]);
        expect(cityBatchAlternate(tickets,[courseId],daytime)?.toISOString().slice(0,10)).toBe(day);
        expect(await saveCityObservation(tx,second,updatedAt,runtime,daytime)).toBe(true);
        expect(await hasCityObservation(tx,{...second,emptyDay:day},updatedAt,runtime,daytime)).toBe(false);
        expect(await currentCityReview(tx,c,second)).toBe(false);
        const before=await cityContact(tx,c);
        expect(cityAlternateDate(emptyDay,daytime,before!)?.toISOString().slice(0,10)).toBe(day);
        await tx.courseOffering.update({where:offering,data:{bookingWindowDaysAhead:1}});
        expect(await requestCalendarCheck(tx,candidate,daytime,{...source,observedAt:daytime,cityReview:second})).toBe(false);
        expect(await tx.courseMonitoringEvent.count({where:{courseId}})).toBe(0);
        await tx.courseOffering.update({where:offering,data:{bookingWindowDaysAhead:null}});
        // A fresh, persisted receipt for yesterday's target (today) still
        // cannot authorize a detached check for tomorrow.
        const staleDay={...observed,day:clock.today,readAt:+clock.now-1};
        expect(await saveCityObservation(tx,staleDay,updatedAt,runtime,clock.now)).toBe(true);
        expect(await requestCalendarCheck(tx,candidate,clock.now,{...source,cityReview:staleDay})).toBe(false);
        expect(await tx.courseMonitoringEvent.count({where:{courseId}})).toBe(0);
        expect(await requestCalendarCheck(tx,candidate,clock.now,{...source,url:url+"1"})).toBe(false);
        expect(await requestCalendarCheck(tx,candidate,clock.now,{...source,cityReview:{...observed,readAt:+later}})).toBe(false);
        expect(await requestCalendarCheck(tx,candidate,clock.now,source)).toBe(true);
        expect(await currentCityReview(tx,c,review)).toBe(false);
        expect(await tx.course.findUniqueOrThrow({where:{id:c.id},include:{supportIncident:true,
          monitoringStatus:true,monitoringEvents:true}})).toMatchObject({
          website,detectedBookingUrl:null,supportIncident:{status:"AUTO_INVESTIGATING",engineeringOnly:true,
            cycle:i.cycle+1,bookingUrlSnapshot:url,providerFamilyKey:"TEEITUP"},
          monitoringStatus:{state:"AUTO_INVESTIGATING",lastSuccessfulAt:null},
          monitoringEvents:[{eventType:"REVALIDATION_REQUESTED",audit:{monitoringProofRecorded:false,
            cityDirectoryJob:notice.job,providerDay:observed.day}}]});
        throw rollback;
      }
      expect(await recover()).toBe(true);
      expect(await currentCityReview(tx,c,review)).toBe(false);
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
  finally{vi.unstubAllEnvs();await client.$disconnect();}
},45000);
