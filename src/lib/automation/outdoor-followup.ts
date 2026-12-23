import {inspectPage} from "./outdoor-calendar-verification";
import {createAddressPinnedPublicFetch,readOfficialOutdoorPage} from "./search-monitoring-discovery";

type Venue={name:string;website:string|null;address:string|null};
const county="https://spokanecounty.szenconnect.com/";
// Both county pages linked this shared portal in signed-out Chrome. It is
// a reachability check only, never a course-specific booking assignment.
export function countyPortal(c:Venue) {
  if(c.name==="Latah Creek Golf Course" && c.address==="2210 E Hangman Valley Rd, Spokane, WA 99223, USA" &&
    c.website==="https://www.spokanecounty.org/1141/Hangman-Valley") return county;
  if(c.name==="Liberty Lake Golf Course" && c.address==="24403 E Sprague Ave, Liberty Lake, WA 99019, USA" &&
    c.website==="http://www.spokanecounty.org/1210/Liberty-Lake") return county;
  return null;
}

export function nextEvidence(text:string,booking:boolean) {
  if(booking) return "CHECK_NEW_BOOKING_LINK";
  if(/closed for (?:the |this )?(?:\d{4} )?(season|winter)|online (?:booking|reservations) (?:is |are )?(?:paused|temporarily unavailable)/i.test(text)) return "RECHECK_REOPENING";
  if(/no (?:need for )?tee times? (?:needed|required)|no need for tee times|(?:don't|do not|does not) (?:take|accept) tee times|first come,? first served|walk[- ]ins only/i.test(text)) return "WALK_IN";
  if(/call.{0,40}tee times?|contact us for tee times/i.test(text)) return "PHONE";
  if(/members only|private golf club|owner\/residents/i.test(text)) return "VERIFY_PUBLIC_ACCESS";
  if(/learning center|youth development/i.test(text)) return "VERIFY_PLAYABLE_COURSE";
  if(/(?:9|18)[- ]hole/i.test(text)) return "COURSE_WITHOUT_VERIFIED_CALENDAR";
  return "NO_VERIFIED_CALENDAR";
}

export async function checkOutdoorSource(c:Venue,lookup:()=>Promise<boolean>) {
  const portal=countyPortal(c);
  if(portal) {
    const response=await createAddressPinnedPublicFetch()(portal,{redirect:"manual",signal:AbortSignal.timeout(7500)});
    await response.body?.cancel();
    return response.status===404?"COUNTY_BOOKING_404":response.ok?"VERIFY_REOPENED_COUNTY_PORTAL":"COUNTY_PORTAL_UNAVAILABLE";
  }
  if(!c.website) return await lookup()?"CHECK_MATCHING_VENUE":"NO_CORROBORATED_VENUE";
  let url=new URL(c.website);
  url.protocol="https:";
  if(c.website==="https://www.tucsonestates.com/") url=new URL("https://engage.goenumerate.com/s/TucsonEstates/");
  if(c.website==="https://firstteegreatercharlotte.org/" && c.address==="Pineville, NC 28134, USA")
    url=new URL("first-tee-greater-charlotte-learning-center-at-pineville/",url);
  const page=await readOfficialOutdoorPage(url.href,url.href);
  const facts=inspectPage(page.html,page.finalUrl,c.name);
  const targets=facts.links.filter(l=>/^(?:book |reserve |find |view )?(?:a |your |online )?tee times?$/i.test(l.label));
  if(targets.length && targets.every(l=>/^https:\/\/www\.driverpos\.io\/[a-zA-Z0-9]+\/sign-in$/.test(l.url))) return "SIGN_IN_LINK";
  if(targets.length && targets.every(l=>l.url.startsWith("tel:"))) return "PHONE";
  if(targets.length===1 && new URL(targets[0].url).origin===new URL(page.finalUrl).origin &&
      /\/tee%20times\.html$/i.test(new URL(targets[0].url).pathname)) {
    const detail=await readOfficialOutdoorPage(targets[0].url,page.finalUrl);
    const text=inspectPage(detail.html,detail.finalUrl,c.name).text;
    if(/please call .{0,30}to reserve/i.test(text)) return "PHONE";
  }
  const booking=facts.links.some(l=>/^(book|reserve|find|view)?\s*(a |your |online )?tee times?$/i.test(l.label) &&
    l.url.startsWith("https://") && l.url!==page.finalUrl);
  return nextEvidence(facts.text,booking);
}
