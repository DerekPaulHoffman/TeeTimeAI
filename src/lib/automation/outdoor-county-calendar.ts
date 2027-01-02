import { isTeeQuestMetadata } from "../adapters/teequest";
import type { BrowserDiscovery } from "./browser-discovery";
import { countyCoursePage } from "./outdoor-followup";
import { countyPortalUrl } from "./outdoor-county-sites";

type Candidate = {
  id:string; name:string; address:string|null; website:string|null; timeZone:string; updatedAt:Date;
  family:string; detectedBookingUrl:string|null; bookingMetadata:unknown; bookingMethod:string;
  automationEligibility:string; incidentStatus:string;
};

function missingCountySource(c:Candidate) {
  return (c.incidentStatus==="NEEDS_HUMAN" || c.incidentStatus==="AUTO_INVESTIGATING") &&
    c.family==="SOURCE_MISSING" && c.detectedBookingUrl===null &&
    c.bookingMethod==="UNKNOWN" && c.bookingMetadata===null && c.automationEligibility==="UNKNOWN" &&
    c.timeZone==="America/Los_Angeles" && !!countyCoursePage(c);
}

// Only the in-process result of proveOutdoorCalendar is eligible. The public
// provider must already have matched the street and returned dated inventory.
// A discovery report, stored calendar URL or shared portal is never a read.
export function countyTeeQuestRead(c:Candidate, proof:BrowserDiscovery, observedAt:Date) {
  const site=countyCoursePage(c);
  const {evidence,apiMetadata:m,bookingUrl:url}=proof;
  const link=evidence.courseIdentityCorroboration;
  if(!site || !missingCountySource(c) || !(observedAt>=c.updatedAt) ||
      proof.courseId!==c.id || proof.status!=="LEARNED" || proof.detectedPlatform!=="CUSTOM" ||
      proof.bookingMethod!=="PUBLIC_ONLINE" || proof.automationEligibility!=="ALLOWED" || proof.automationReason!=="NONE" ||
      !isTeeQuestMetadata(m) || m.bookingBaseUrl!==url ||
      m.label.split(" - ")[0].trim().replace(/ golf course$/i,"").toLowerCase()!==c.name.replace(/ golf course$/i,"").toLowerCase() ||
      evidence.learnedFrom!=="teequest-public-availability" || evidence.finalUrl!==url ||
      !evidence.observedUrls.includes(url) || !evidence.observedUrls.includes(proof.sourceUrl) ||
      link?.kind!=="OFFICIAL_COURSE_PROVIDER_LINK" || link.courseName!==c.name || link.officialWebsiteUrl!==site ||
      link.officialPageUrl!==proof.sourceUrl || link.providerUrl!==url) return null;
  const child=new URL("/tee-times",site).href;
  if(proof.sourceUrl===countyPortalUrl) {
    const chain=evidence.observedUrls;
    if(chain.length!==3 || chain[0]!==site || chain[1]!==countyPortalUrl || chain[2]!==url)return null;
  } else if(![site,site+"/",child,child+"/"].includes(proof.sourceUrl))return null;
  return {family:"TEEQUEST" as const,platform:"CUSTOM" as const,metadata:m,observedAt};
}

// Incident revision, course ownership, current demand and target day are
// independently checked again by the caller inside the serializable write.
export function currentCountyRead(original:Candidate,current:Candidate,at:Date,now:Date) {
  return original.incidentStatus===current.incidentStatus && missingCountySource(original) && missingCountySource(current) &&
    original.id===current.id && original.name===current.name && original.address===current.address &&
    original.website===current.website && +original.updatedAt===+current.updatedAt &&
    at>=current.updatedAt && now>=at && +now-+at<=300000;
}
