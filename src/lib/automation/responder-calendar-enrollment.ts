import type { Prisma, PrismaClient } from "@prisma/client";
import { calendarRecoveryVersion, enrollment } from "@/lib/simulators/calendar-recovery";
import { hasSimulatorSupportOwnership } from "./simulator-support-incidents";

type Database=Pick<PrismaClient,"simulatorCalendar"|"courseOffering"|"$transaction">;

// Called only on the ordinary scheduled pass after the release and health checks.
// Enrollment starts verification. It creates no demand, alerts or monitoring proof.
export async function enrollReviewedCalendars(db:Database,ids:string[],sha:string,enabled:()=>boolean) {
  const now=new Date();
  if(!await db.simulatorCalendar.findFirst({where:{readerVersion:sha,failure:null,
    observedAt:{gt:new Date(+now-300000),lte:now}},select:{offeringId:true}})) return;
  const where:Prisma.CourseOfferingWhereInput={
    id:{in:ids},kind:"SIMULATOR",active:true,publicCalendar:null,
    providerFamilyKey:null,observationToken:null,
    course:{OR:[{supportIncident:null},{supportIncident:{activeBatchId:null}}]},
    discoveryJobs:{none:{activeTargetKey:{not:null}}},
    simulatorSupportIncident:{status:"AUTO_INVESTIGATING",reason:"DISCOVERY_CODE_REPAIR",resolvedAt:null,
      OR:[{retryAt:null},{retryAt:{lte:now}}]},
    preferences:{none:{teeSearch:{status:{in:["ACTIVE","PAUSED"]}}}},
  };
  const include={course:{select:{timeZone:true}}} as const;
  const rows=await db.courseOffering.findMany({where,include});
  let failures=0;
  for(const row of rows) {
    if(!enabled()) break;
    try {
      if(!enrollment(row,row.course.timeZone,new Date())) continue;
      await db.$transaction(async tx=>{
        const current=await tx.courseOffering.findFirst({where:{...where,id:row.id,
          courseId:row.courseId,updatedAt:row.updatedAt,monitoringRevision:row.monitoringRevision},include});
        if(!current || await hasSimulatorSupportOwnership(tx,row.id)) return;
        const data=enrollment(current,current.course.timeZone,new Date());
        if(!data || !enabled()) return;
        await tx.courseOffering.update({where:{id:row.id,updatedAt:row.updatedAt,monitoringRevision:row.monitoringRevision},
          data:{...data,monitoringState:"VERIFYING",monitoringRevision:{increment:1}}});
        await tx.automationRun.create({data:{promptVersion:calendarRecoveryVersion,runtimeVersion:sha,
          status:"COMPLETED",completedAt:new Date(),outcome:"calendar_enrolled",audit:{offeringId:row.id,...data.providerMetadata}}});
      },{isolationLevel:"Serializable",timeout:10000});
    } catch {
      // Leave this transaction for a fresh read next tick. Do not replay an
      // ambiguous commit or let one bad venue suppress every later candidate.
      failures++;
    }
  }
  if(failures) throw new Error("Some simulator calendar enrollments could not be confirmed.");
}
