import { z } from "zod";
import { publicUSStates } from "@/lib/course-discovery/public-us-business-address";
import { getLocalReaderCourseKey, getLocalReaderJobUrl } from "@/lib/local-reader/course-key";
import { localReaderResultSchema } from "@/lib/local-reader/contracts";
import { createLocalReaderCourseVerificationKey } from "@/lib/local-reader/course-verification-key";
import type { LocalReaderJob } from "@prisma/client";

export type ClubVenue = {
  id:string; name:string; address:string|null; website:string|null; timeZone:string;
  detectedBookingUrl:string|null; bookingMetadata:unknown;
};
const details = z.object({
  bookingBaseUrl:z.string(),clubId:z.number().int().positive(),courseIds:z.array(z.uuid()).min(2).max(8),
}).strict();

export function multiLayoutClub(c:{providerFamilyKey?:string|null;bookingMetadata:unknown}) {
  const m=c.bookingMetadata;
  return c.providerFamilyKey==="CHRONOGOLF" && !!m && typeof m==="object" &&
    "courseIds" in m && Array.isArray(m.courseIds) && m.courseIds.length>1;
}

// An aggregate read belongs to the club only. No price, time or availability
// for an individual layout can be inferred from the unfiltered calendar.
export function clubIdentity(c:ClubVenue) {
  const metadata=details.safeParse(c.bookingMetadata);
  const address=/^([^,]+), ([^,]+), ([A-Z]{2}) (\d{5}), USA$/.exec(c.address??"");
  const slug=c.name.toLowerCase().replaceAll(" ","-");
  if(!metadata.success || !address || !c.website || !/^https:\/\/[a-z0-9.-]+\/$/i.test(c.website) ||
      !/^[a-z0-9][a-z0-9-]{0,127}$/.test(slug) ||
      c.detectedBookingUrl!=="https://www.chronogolf.com/club/"+slug ||
      metadata.data.bookingBaseUrl!==c.detectedBookingUrl) return null;
  const [,street,city,state,postcode]=address;
  const province=Object.entries(publicUSStates).find(([,s])=>s===state)?.[0];
  const ids=metadata.data.courseIds.slice().sort();
  if(!province || new Set(ids).size!==ids.length || ids.some(id=>id.toLowerCase()!==id))return null;
  return {slug,street,city,province,postcode,site:c.website,clubId:metadata.data.clubId,ids,
    url:c.detectedBookingUrl,title:"Book "+c.name+" Tee Times in "+city+", "+province};
}

export function clubReading(c:ClubVenue,job:LocalReaderJob,day:string,players:number) {
  const club=clubIdentity(c);
  if(!club || !z.iso.date().safeParse(day).success)return false;
  const key=getLocalReaderCourseKey(club.url);
  if(!key || key!=="chronogolf:"+club.slug || !job.deviceId || job.courseKey!==key ||
      job.courseId!==c.id || job.status!=="COMPLETED" || job.sourceContext!==null ||
      job.requiredCapabilityKey!=="CHRONOGOLF_RENDERED" || job.requiredParserVersion!==1 ||
      job.readerVersion!=="chronogolf-rendered-v1" || job.targetDate!==day || job.players!==players ||
      job.bookingUrl!==getLocalReaderJobUrl(key,day,players,club.url) || job.leaseToken || job.leaseExpiresAt ||
      !job.claimedAt || !job.completedAt || !job.resultExpiresAt ||
      !(job.createdAt<=job.claimedAt && job.claimedAt<=job.completedAt &&
        job.completedAt<job.jobExpiresAt && job.completedAt<=job.resultExpiresAt))return false;
  const parsed=localReaderResultSchema.safeParse(job.result);
  if(!parsed.success)return false;
  const r=parsed.data;
  return r.jobId===job.id && r.courseKey===key && r.readerVersion===job.readerVersion &&
    r.pageTitle===club.title && r.evidenceAnchor==="SERVER_CLAIM" &&
    (r.status==="AVAILABLE" ? r.slots.length>0 : r.status==="NO_AVAILABILITY" && !r.slots.length) &&
    r.observedAt===job.claimedAt.toISOString() && r.chronogolfClub?.clubId===club.clubId &&
    r.chronogolfClub.courseIds.join(",")===club.ids.join(",") &&
    new URL(r.pageUrl).searchParams.get("date")===day &&
    r.slots.every(s=>s.startsAtLocal.startsWith(day+"T") && /^(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(s.startsAtLocal.slice(11)) &&
      s.minimumPlayers<=players && players<=s.availableSpots);
}

// Booking-window timestamps can advance after the first normal observation.
// The second read must still match every part of the original public source.
export function clubBinding(c:ClubVenue) {
  const club=clubIdentity(c);
  return club ? JSON.stringify([c.id,c.timeZone,c.name,c.address,club.site,club.url,club.clubId,club.ids]) : null;
}

export function confirmedClubCalendar(c:ClubVenue & {updatedAt:Date},job:LocalReaderJob,day:string,since:Date,now:Date) {
  return job.purpose==="COURSE_VERIFICATION" && job.teeSearchId===null && job.scheduleVersion===null &&
    job.verificationKey===createLocalReaderCourseVerificationKey(c.id,day,2) &&
    job.createdAt>c.updatedAt && job.createdAt>=since && !!job.completedAt && job.completedAt<=now &&
    !!job.resultExpiresAt && job.resultExpiresAt>now && +now-+job.createdAt<=600000 &&
    clubReading(c,job,day,2) && (job.result as {status:string}).status==="AVAILABLE";
}
