import type { LocalReaderJob, Prisma } from "@prisma/client";
import { localReaderResultSchema } from "@/lib/local-reader/contracts";
import { createLocalReaderCourseVerificationKey } from "@/lib/local-reader/course-verification-key";
import { getLocalReaderCourseKey, getLocalReaderJobUrl } from "@/lib/local-reader/course-key";
import { sourceObservation } from "./outdoor-source-evidence";
import { sourceWatchPlan } from "./outdoor-watch";

type Venue = {
  id:string; name:string; incidentId:string; revision:number; cycle:number; updatedAt:Date;
  incidentUpdatedAt:Date; detectedBookingUrl:string|null; outdoor:string|null; notice:string|null;
};

// A notice is a snapshot of the latest signed public reader result. A
// scheduler restart must not postpone the next attempt or repeat it early.
export function tenForeNotice(c:Venue, job:LocalReaderJob, now:Date, runtime:string) {
  const url=c.detectedBookingUrl, key=getLocalReaderCourseKey(url);
  if(!url || !key?.startsWith("tenfore:") || c.outdoor!=="outdoor-"+c.id ||
      job.id!==c.notice || job.courseId!==c.id || job.purpose!=="COURSE_VERIFICATION" ||
      job.teeSearchId!==null || job.scheduleVersion!==null || job.sourceContext!==null ||
      job.status!=="COMPLETED" || !job.deviceId || job.players!==2 || job.courseKey!==key ||
      !/^\d{4}-\d{2}-\d{2}$/u.test(job.targetDate) ||
      job.verificationKey!==createLocalReaderCourseVerificationKey(c.id,job.targetDate,2) ||
      job.bookingUrl!==getLocalReaderJobUrl(key,job.targetDate,2,url) ||
      job.requiredCapabilityKey!=="TENFORE_RENDERED" || job.requiredParserVersion!==2 ||
      job.readerVersion!=="tenfore-rendered-v5" || !job.claimedAt || !job.completedAt ||
      !(job.createdAt>c.updatedAt && job.createdAt>c.incidentUpdatedAt && job.createdAt<=job.claimedAt &&
        job.claimedAt<=job.completedAt && job.completedAt<job.jobExpiresAt && job.completedAt<=now))return null;
  const result=localReaderResultSchema.safeParse(job.result);
  if(!result.success)return null;
  const r=result.data;
  if(r.evidenceAnchor!=="SERVER_CLAIM" || r.observedAt!==job.claimedAt.toISOString() ||
      r.courseKey!==key || r.jobId!==job.id || r.pageUrl!==job.bookingUrl ||
      r.readerVersion!==job.readerVersion || r.slots.length ||
      (r.status!=="ACCESS_CHALLENGE" && r.status!=="BOOKING_PAUSED"))return null;
  const reason=r.status==="ACCESS_CHALLENGE"?"READER_ACCESS_CHALLENGE":"RESERVATIONS_PAUSED";
  const checked=+job.completedAt, next=checked+86400000;
  const watch=sourceWatchPlan({courseId:c.id,incidentId:c.incidentId,cycle:c.cycle,revision:c.revision,
    reason,checked,next},+now);
  if(!watch)return null;
  const record=sourceObservation(c,{kind:"tenForeNotice",reason,url,job:job.id,
    targetDate:job.targetDate,observed:+job.claimedAt},checked,next,runtime);
  return record?{record,watch}:null;
}

export async function scheduledTenForeNotices(
  db:Pick<Prisma.TransactionClient,"localReaderJob"|"automationRun">,
  courses:Venue[],now:Date,runtime:string,enabled:()=>boolean,
) {
  const pending=courses.filter(c=>c.notice && c.outdoor);
  if(!pending.length)return [];
  const rows=await db.localReaderJob.findMany({where:{id:{in:pending.map(c=>c.notice!)}}});
  const byId=new Map(rows.map(j=>[j.id,j]));
  const notices=pending.flatMap(c=>{
    const job=byId.get(c.notice!);
    const entry=job && tenForeNotice(c,job,now,runtime);
    return entry?[entry]:[];
  });
  if(!notices.length || !enabled())return [];
  // Write each original receipt once. The normal plan reconciliation still
  // validates the evidence before showing it or treating the source as watched.
  const saved=await db.automationRun.findMany({where:{id:{in:notices.map(n=>n.record.id)}},select:{id:true}});
  const existing=new Set(saved.map(row=>row.id));
  const missing=notices.filter(n=>!existing.has(n.record.id));
  if(missing.length && enabled())await db.automationRun.createMany({skipDuplicates:true,data:missing.map(n=>n.record)});
  return notices.map(n=>n.watch);
}
