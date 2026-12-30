import { getLocalReaderCourseKey } from "@/lib/local-reader/course-key";
import { inspectPage, inspectTeeInstructions, namedPublicCalendar, noteefyCalendarLink,
  publicRatesPage, teeTimeDestinations } from "./outdoor-calendar-verification";
import { namedPublicPlayPage, publicPlayGuide, readPublicPlayStart } from "./outdoor-followup";
import { outdoorSourceFacts, outdoorSourceHints } from "./outdoor-source-report";

type Venue = Parameters<typeof publicPlayGuide>[0];
type Read = Parameters<typeof readPublicPlayStart>[1];
type Page = Awaited<ReturnType<Read>>;
export type PlayGuideReader = {url:string;source:string} & ({family:"NOTEEFY"}|{family:"CPS"|"TENFORE"});

// The report is only a lead. Use the same home-first choice as the public
// calendar verifier. A disabled or competing control may veto that choice
// but cannot direct us to a provider or justify trying the other page.
function inspect(c:Venue,page:Page) {
  const {html,finalUrl}=page;
  const facts=inspectTeeInstructions(html,finalUrl,c.name,true);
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
  if(!targets.length)return hints.length ? null : {url:null,links:facts.links};
  const url=targets[0];
  const links=facts.links.filter(l=>l.url===url);
  if(!links.length || hints.some(h=>h!==url && h!==noteefyCalendarLink(links)))return null;
  return {url,links};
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
  if(key.startsWith("cps:") && links.some(l=>/^book (?:a )?tee times?$/iu.test(l.label)))
    return {family:"CPS",url,source};
  if(key.startsWith("tenfore:") && links.some(l=>/^tee times$/iu.test(l.label)))
    return {family:"TENFORE",url,source};
  return null;
}
