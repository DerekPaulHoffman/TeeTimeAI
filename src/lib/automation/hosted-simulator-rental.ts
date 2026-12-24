import { z } from "zod";
import { readOfficialOutdoorPage } from "./search-monitoring-discovery";
import { inspectPage } from "./outdoor-calendar-verification";
import { checkDay } from "./simulator-background-check";
import { fetchUScheduleAvailability, inspectUScheduleHourlyRental } from "@/lib/simulators/providers/uschedule";
import { getCourseLocalDate } from "@/lib/courses/inventory-horizon";
import type {unverifiedRental} from "./simulator-public-rental";

// Some listings name the teaching business at a separately operated venue.
// Resolve the rental only. Keep the original course name, URL and phone intact.
const official="https://www.birdiebayindoorgolf.com/";
const booking="https://clients.uschedule.com/birdiebay/booking";
const street="10706 NW Lakeshore Ave";
const town="Vancouver, WA 98685";
export const hostedEvidence=z.object({tenant:z.literal("birdiebay"),serviceId:z.string().regex(/^[1-9]\d{0,9}$/),
  serviceName:z.literal("Hourly Simulator Rental"),bookingUrl:z.literal(booking),officialUrl:z.literal(official)}).strict();
type Candidate={bookingUrl:string|null;course:{name:string;website:string|null;address:string|null;timeZone:string}};
export function hostedSource(o:Candidate) {
  return o.course.name==="18 Shots Golf at Birdie Bay Indoor Golf" && o.course.website==="https://18shotsgolf.com/" &&
    o.bookingUrl===o.course.website && o.course.timeZone==="America/Los_Angeles" &&
    o.course.address===street+" Ste 104, "+town+", USA";
}
export function rentalVenueMatches(html:string) {
  const {text,links}=inspectPage(html,official,"Birdie Bay Indoor Golf");
  const targets=new Set(links.filter(l=>/^book a bay$/i.test(l.label.trim())).map(l=>l.url));
  return /\bBirdie Bay Indoor Golf\b/iu.test(text) && /\bSean Lanyi\b/iu.test(text) &&
    text.includes(street+", Suite 104, "+town) && targets.size===1 && targets.has(booking);
}
export async function inspectHostedRental(o:NonNullable<Awaited<ReturnType<typeof unverifiedRental>>>,runtime:string) {
  if(!hostedSource(o)) return;
  const page=await readOfficialOutdoorPage(official,official);
  if(page.finalUrl!==official || !rentalVenueMatches(page.html)) return;
  const listing=await readOfficialOutdoorPage(booking,booking);
  if(listing.finalUrl!==booking) return;
  const service=inspectUScheduleHourlyRental(listing.html,booking);
  const metadata=hostedEvidence.parse({...service,bookingUrl:booking,officialUrl:official});
  const timeZone=o.course.timeZone,date=checkDay(timeZone);
  const result=await fetchUScheduleAvailability({offering:{...o,providerFamilyKey:"USCHEDULE",bookingUrl:booking,
    providerMetadata:service,publicAccessStatus:"PUBLIC",maxPartySize:null,supportedDurationsMinutes:[60]},
    date,timeZone,durationMinutes:60,partySize:1});
  if(!result.complete || !result.slots.length || result.slots.some(slot=>slot.offeringId!==o.id ||
    slot.productId!==metadata.serviceId || slot.resourceId!=="ANY" || slot.bookingUrl!==booking ||
    +slot.endsAt-+slot.startsAt!==3600000 || slot.startsAt<=result.observedAt || getCourseLocalDate(slot.startsAt,timeZone)!==date)) return;
  return {metadata,proof:{offeringId:o.id,revision:o.monitoringRevision,observedAt:result.observedAt.toISOString(),
    date,runtime,source:JSON.stringify(metadata),starts:result.slots.length}};
}
