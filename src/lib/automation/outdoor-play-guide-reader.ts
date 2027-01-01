import { getLocalReaderCourseKey } from "@/lib/local-reader/course-key";
import { advertisesPublicPlay, inspectPage, inspectTeeInstructions, namedPublicCalendar, namedReaderBookingButton, noteefyCalendarLink,
  publicMembershipOverview, publicRatesPage, readMembershipCalendar, teeTimeDestinations } from "./outdoor-calendar-verification";
import { namedPublicPlayPage, publicPlayGuide, readPublicPlayStart } from "./outdoor-followup";
import { outdoorSourceFacts, outdoorSourceHints } from "./outdoor-source-report";

type Venue = Parameters<typeof publicPlayGuide>[0];
type Read = Parameters<typeof readPublicPlayStart>[1];
type Page = Awaited<ReturnType<Read>>;
export type PlayGuideReader = {url:string;source:string} & ({family:"NOTEEFY"}|{family:"CPS"|"TENFORE"});

// The report is only a lead. Use the same home-first choice as the public
// calendar verifier. A disabled or competing control may veto that choice
// but cannot direct us to a provider or justify trying the other page.
function inspect(c:Venue,page:Page,guide:true|"membership"=true) {
  const {html,finalUrl}=page;
  const facts=inspectTeeInstructions(html,finalUrl,c.name,guide);
  const raw=inspectPage(html,finalUrl,c.name);
  const evidence={linkCandidates:raw.links,observedUrls:raw.frames,visibleText:facts.text,finalUrl};
  const restrictions=outdoorSourceFacts(evidence);
  if(facts.ambiguous || !namedPublicPlayPage(c,page,facts) || restrictions.paused ||
      restrictions.privateMention || restrictions.signInLink ||
      /\b(?:captcha|access denied|verify (?:that )?you(?:'re| are) human|checking your browser|waiting room|sign[- ]?in required)\b/iu.test(facts.text))return null;
  const targets=teeTimeDestinations(raw.links);
  const hints=outdoorSourceHints(evidence).urls;
  if(targets.length>1 || hints.length>1 || raw.frames.some(u=>getLocalReaderCourseKey(u)) ||
      raw.links.some(l=>l.url!==targets[0] && !l.url.startsWith("tel:") &&
        (getLocalReaderCourseKey(l.url) || /^(?:book now|book online(?: here)?|reserve now)$/iu.test(l.label))))return null;
  if(!targets.length)return hints.length ? null : {url:null,links:facts.links,facts,raw};
  const url=targets[0];
  const links=facts.links.filter(l=>l.url===url);
  if(!links.length || hints.some(h=>h!==url && h!==noteefyCalendarLink(links)))return null;
  return {url,links,facts,raw};
}

type MembershipReader={url:string;overview:string;source:string};

// A public membership overview can be the only path to a course's calendar.
// Follow the same bounded navigation as named calendars. Raw links can veto
// ambiguity but only visible controls and public play can establish a route.
export async function readMembershipNoteefy(c:Venue,read:Read,expected?:MembershipReader):Promise<MembershipReader|null> {
  if(!c.website || !URL.canParse(c.website) || publicPlayGuide(c))return null;
  const home=new URL(c.website);
  if(!["http:","https:"].includes(home.protocol) || home.port || home.href!==home.origin+"/")return null;
  home.protocol="https:";
  const checked=new Map<string,NonNullable<ReturnType<typeof inspect>>>();
  const visit:Read=async(url,site)=>{
    const page=await read(url,site);
    const result=page.finalUrl===url && inspect(c,page,"membership");
    if(!result || result.raw.frames.length ||
        result.facts.titles.some(t=>/\bgolf (?:club|course|links)\b/iu.test(t) && !result.facts.headings.includes(t)) ||
        result.raw.links.some(l=>/^(?:course info|(?:members? )?(?:login|log in|sign in))$/iu.test(l.label) ||
          (/\btee[- ]?times?\b/iu.test(l.label) && !l.url.startsWith("tel:") && l.url!==result.url)) ||
        (url!==home.href && (!result.url || !advertisesPublicPlay(result.facts.text) ||
          !result.links.some(l=>/^(?:book (?:a )?)?tee times?$/iu.test(l.label)))))
      throw Error("Public membership calendar not confirmed");
    checked.set(url,result);
    return page;
  };
  const root=await visit(home.href,c.website).catch(()=>null);
  const first=root && checked.get(root.finalUrl);
  if(!first || first.url)return null;
  const overview=publicMembershipOverview(home,first.facts.links);
  if(!overview || overview!==publicMembershipOverview(home,first.raw.links) ||
      (expected && overview!==expected.overview))return null;
  const page=await readMembershipCalendar(home,first.facts,c.name,visit).catch(()=>null);
  const last=page && checked.get(page.finalUrl);
  if(!page || !last?.url)return null;
  const url=noteefyCalendarLink(last.links);
  if(!url || !getLocalReaderCourseKey(url)?.startsWith("noteefy:") ||
      (c.detectedBookingUrl && c.detectedBookingUrl!==url) ||
      (expected && (expected.source!==page.finalUrl || expected.url!==url)))return null;
  return {url,overview,source:page.finalUrl};
}

// The caller supplies its per-verification read cache. A new confirmation
// must start with a fresh cache and match the original page and destination.
export async function readPlayGuideReader(c:Venue,read:Read):Promise<PlayGuideReader|null> {
  if(!publicPlayGuide(c) || !c.website)return null;
  const checked=new Map<string,NonNullable<ReturnType<typeof inspect>>>();
  const visit:Read=async(url,site)=>{
    const page=await read(url,site);
    const facts=page.finalUrl===url && inspect(c,page);
    if(!facts)throw Error("Play guide not confirmed");
    checked.set(url,facts);
    return page;
  };
  const start=await readPublicPlayStart(c,visit).catch(()=>null);
  if(!start || "reason" in start)return null;
  let page=start.page;
  let facts=checked.get(page.finalUrl);
  if(!facts?.url)return null;
  // Keep the existing same-site tee-times landing page route. Never follow
  // a provider, an account page or another level of navigation here.
  if(page.finalUrl===c.website && publicRatesPage(new URL(facts.url),new URL(page.finalUrl))) {
    const child=await visit(facts.url,c.website).catch(()=>null);
    if(!child)return null;
    page=child;
    facts=checked.get(page.finalUrl);
    if(!facts?.url)return null;
  }
  const source=page.finalUrl;
  const {url,links}=facts;
  const noteefy=noteefyCalendarLink(links);
  if(noteefy && getLocalReaderCourseKey(noteefy)?.startsWith("noteefy:"))
    return {family:"NOTEEFY",url:noteefy,source};
  const key=getLocalReaderCourseKey(url);
  if(!key || !namedPublicCalendar(page.html,source,c.name,url))return null;
  if(key.startsWith("cps:") && links.some(namedReaderBookingButton))
    return {family:"CPS",url,source};
  if(key.startsWith("tenfore:") && links.some(l=>/^tee times$/iu.test(l.label)))
    return {family:"TENFORE",url,source};
  return null;
}
