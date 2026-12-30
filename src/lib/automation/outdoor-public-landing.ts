import { parseEzLinksSource } from "@/lib/course-discovery/ezlinks-source";
import { teeItUpFacilityUrl } from "./outdoor-calendar-verification";
import { cpsSearchRoot } from "./outdoor-cps-link";
import { outdoorSourceFacts, outdoorSourceHints, type SourceEvidence } from "./outdoor-source-report";
import { createAddressPinnedPublicFetch } from "./search-monitoring-discovery";

const button=/^(?:book now|(?:for public\s*[-–—]\s*)?book (?:a )?tee times?)$/iu;
const member=/\bmembers?\b/iu;
const booking=/\b(?:book now|tee times?|golf reservations?|check openings)\b/iu;
const instructionPath=/^\/book-(?:now|tee-times)\/?$/iu;

type LandingCourse={name:string;website:string;detectedBookingUrl:string|null;failure:string};

export function bookingInstructions(link:{url:string;label:string}) {
  if(!URL.canParse(link.url))return false;
  const url=new URL(link.url);
  return button.test(link.label.trim()) && instructionPath.test(url.pathname) &&
    !url.search && !url.hash && !url.username && !url.password;
}

// For a known challenged tenant the course website is the evidence. A
// provider shell (even a 200) would otherwise replace the last course page.
// Check every hop, including redirects, before the pinned transport runs.
export function bookingSiteFetch(course:LandingCourse):typeof fetch|undefined {
  if(course.failure!=="CHALLENGE" || !course.detectedBookingUrl ||
      !parseEzLinksSource(course.detectedBookingUrl) || !URL.canParse(course.website))return;
  const home=new URL(course.website);
  const domain=home.hostname.replace(/^www\./,"");
  if(home.pathname!=="/" || /(^|\.)ezlinksgolf\.com$/u.test(domain))return;
  const pinned=createAddressPinnedPublicFetch();
  return async (input,init)=>{
    const url=new URL(input instanceof Request?input.url:input);
    if(url.protocol!=="https:" || url.hostname.replace(/^www\./,"")!==domain ||
        url.username || url.password || url.port || init?.redirect!=="manual")
      throw Error("Booking discovery left the official course website");
    return pinned(input,init);
  };
}

// The collector combines homepage links with the final course instructions.
// The self link is navigation. A known tenant behind a public button is still
// the same challenged calendar, even if the button uses its search fragment.
// Do not visit it, change the saved URL or create a fresh review for it.
export function publicBookingLanding(course:LandingCourse,page:SourceEvidence) {
  if(course.failure!=="CHALLENGE" || !course.detectedBookingUrl || !page.finalUrl ||
      !URL.canParse(course.website) || !URL.canParse(page.finalUrl))return null;
  const saved=parseEzLinksSource(course.detectedBookingUrl);
  if(!saved)return null;
  const home=new URL(course.website),final=new URL(page.finalUrl);
  const unknown={reason:"NEEDS_RENDERED_REVIEW",urls:[] as string[]};
  // When a redirect or failed read leaves just the homepage, its navigation
  // button is not a calendar. Do not retry the link through generic discovery.
  if(!instructionPath.test(final.pathname)) {
    return home.pathname==="/" && page.linkCandidates?.some(link=>bookingInstructions(link) &&
      new URL(link.url).hostname.replace(/^www\./,"")===home.hostname.replace(/^www\./,"")) ? unknown : null;
  }
  const facts=outdoorSourceFacts(page,course.name);
  // The collector upgrades saved HTTP homepages before reading. The observed
  // instructions must still be HTTPS on the same site, including a www redirect.
  if(home.pathname!=="/" || !["http:","https:"].includes(home.protocol) || final.protocol!=="https:" ||
      [home,final].some(u=>u.port || u.username ||
      u.password || u.hash || u.search) || home.hostname.replace(/^www\./,"")!==final.hostname.replace(/^www\./,"") ||
      !facts.namedCourse || facts.signInLink || /\b(?:captcha|verify you are human|security verification|waiting room)\b/iu.test(page.visibleText??""))
    return unknown;
  if(facts.paused)return {reason:"RESERVATIONS_PAUSED",urls:[]};
  const links=page.linkCandidates??[];
  if(!links.some(l=>l.url===page.finalUrl && button.test(l.label.trim())))return unknown;
  const options=links.filter(l=>l.url!==page.finalUrl && !/^tel:/iu.test(l.url) && booking.test(l.label));
  const publicLinks=options.filter(l=>!member.test(l.label));
  const urls=new Set(publicLinks.map(l=>l.url));
  if(urls.size!==1 || publicLinks.some(l=>!button.test(l.label.trim())))return unknown;
  const url=publicLinks[0].url;
  if(links.some(l=>l.url===url && member.test(l.label)))return unknown;
  // Recognize this fragment only for comparing the same known tenant.
  // Never turn a guessed tenant, member link or hash route into a new lead.
  const existing=parseEzLinksSource(url.replace(/^(https:\/\/[^/]+\/index\.html)#\/search$/u,"$1"));
  if(existing?.origin===saved.origin)return {reason:"KNOWN_CALENDAR_LINK",urls:[url]};

  // A switch is research only. Require a unique, explicitly public button
  // to a supported provider and let the regular independent verifier decide.
  if(facts.privateMention || !publicLinks.some(l=>/^for public\b/iu.test(l.label.trim())) &&
      !/\bpublic tee times?\b/iu.test(page.visibleText??""))return unknown;
  if(!/^https:\/\/[a-z0-9-]+\.cps\.golf\/$/u.test(url) && !cpsSearchRoot(url) && !teeItUpFacilityUrl.test(url) &&
      !/^https:\/\/foreupsoftware\.com\/index\.php\/booking\/[1-9]\d{0,8}\/[1-9]\d{0,8}(?:#\/?teetimes)?$/u.test(url))
    return unknown;
  const other=outdoorSourceHints({...page,linkCandidates:links.filter(l=>l.url!==page.finalUrl)});
  return other.reason==="CHECK_COURSE_IDENTITY" && other.urls.length===1 && other.urls[0]===url ? other : unknown;
}
