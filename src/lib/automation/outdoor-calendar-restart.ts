import {isDeepStrictEqual} from "node:util";
import type {Prisma} from "@prisma/client";
import {addIsoDateDays,getCourseLocalDate} from "../courses/inventory-horizon";
import {directoryFor} from "../local-reader/outdoor-directory";
import {fetchCourseTeeSheet} from "./course-provider-read";
import {cityCalendarSweep,releasedOutdoorDate} from "./outdoor-city-calendar";
import type {unstartedCalendarChecks} from "./outdoor-opening-proof";
import {datedCalendarConfirmed,sameScheduledFacility} from "./outdoor-public-calendar";

type Restart=Awaited<ReturnType<typeof unstartedCalendarChecks>>[number];
type Client=Pick<Prisma.TransactionClient,"course">;

// All preferences on a test share one date. Leave unrelated dates for the
// next rotation and never move an ordinary check to a restart's local day.
export function restartBatchDate(checks:readonly {id:string;restart?:{timeZone:string}}[],selected:readonly string[],at:Date) {
  const zone=checks.find(c=>c.restart)?.restart?.timeZone;
  if(zone===undefined)return null;
  if(!zone || new Set(checks.map(c=>c.id)).size!==checks.length ||
      checks.some(c=>!selected.includes(c.id) || c.restart?.timeZone!==zone))
    throw Error("Calendar retries require one local date");
  return new Date(addIsoDateDays(getCourseLocalDate(at,zone),1)+"T00:00:00Z");
}

// Repeat the window check in the transaction. Keep network reads outside it.
export async function availableRestartDate(db:Client,check:Restart,date:Date,at:Date) {
  const {timeZone,updatedAt,audit}=check.restart;
  const day=date.toISOString().slice(0,10);
  if(day!==addIsoDateDays(getCourseLocalDate(at,timeZone),1))return null;
  const row=await db.course.findFirst({where:{id:check.id,updatedAt,timeZone,detectedBookingUrl:check.url,
      detectedPlatform:"TEEITUP",providerFamilyKey:"TEEITUP"},
    select:{id:true,name:true,timeZone:true,website:true,address:true,detectedBookingUrl:true,bookingMetadata:true,
      latitude:true,longitude:true,phone:true,bookingWindowDaysAhead:true,bookingReleaseTimeLocal:true,
      observedInventoryHorizonDaysAhead:true,observedInventoryHorizonConfidence:true,observedInventoryHorizonSampleCount:true,
      offerings:{where:{active:true},take:2,select:{id:true,kind:true,bookingWindowDaysAhead:true,bookingReleaseTimeLocal:true}}}});
  if(!row || row.offerings[0]?.id!==audit.offeringId || !releasedOutdoorDate(day,at,row,timeZone))return null;
  return row;
}

export async function restartHasOpenings(db:Client,check:Restart,date:Date,at:Date,
  sweep:ReturnType<typeof cityCalendarSweep>,request:typeof fetch=fetch) {
  const row=await availableRestartDate(db,check,date,at);
  if(!row)return false;
  if(directoryFor(row)==="omaha") {
    if(row.timeZone!=="America/Chicago")return false;
    const result=await sweep(row,date,AbortSignal.timeout(20000));
    return result.status==="OPENINGS" && isDeepStrictEqual(result.sheet.metadata,row.bookingMetadata);
  }
  if(!await sameScheduledFacility({...row,family:check.family},row.bookingMetadata,request))return false;
  const result=await fetchCourseTeeSheet({...row,detectedPlatform:"TEEITUP",providerFamilyKey:"TEEITUP",
    bookingWindowEvidenceUrl:null},date,2,false);
  const day=date.toISOString().slice(0,10);
  return !result.reservationsPaused && datedCalendarConfirmed(check.family,row.id,date,result) &&
    result.slots.some(s=>s.courseId===row.id && s.availableSpots>=2 && s.startsAt.startsWith(day+"T") &&
      s.startsAt.slice(11,16)>="06:00" && s.startsAt.slice(11,16)<"17:00");
}
