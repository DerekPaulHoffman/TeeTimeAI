import { parse, type DefaultTreeAdapterMap } from "parse5";
import {
  fetchGolfWithAccessTeeSheet,
  isGolfWithAccessMetadata,
} from "@/lib/adapters/golf-with-access";
import { fetchWithProviderTimeout } from "@/lib/adapters/fetch-with-timeout";
import { buildBrowserDiscovery, enrichClubCaddieDiscovery } from "./browser-discovery";
import { createAddressPinnedPublicFetch, createClubCaddieIdentityPublicFetch, readOfficialOutdoorPage } from "./search-monitoring-discovery";
import { fetchClubCaddieTeeSheet, isClubCaddieMetadata } from "@/lib/adapters/clubcaddie";
import { identifyTeeQuest, fetchTeeQuest } from "@/lib/adapters/teequest";
import { restrictedPlay } from "./outdoor-access";
import { countyPortalUrl } from "./outdoor-county-sites";
import type { BrowserDiscovery } from "./browser-discovery";
import { parsePublicUSBusinessAddress } from "../course-discovery/public-us-business-address";
import { getLocalReaderCourseKey } from "../local-reader/course-key";
import { isValidSearchCalendarDate } from "../validation/search-date";

// Discovery and independent verification must agree on the exact facility
// link. Its presence alone proves neither course identity nor availability.
export const teeItUpFacilityUrl = /^https:\/\/([a-z0-9-]+)\.book\.teeitup\.(?:com|golf)\/\?course=([1-9]\d{0,8})$/;
export const dailyRatesTeeTimes = /^daily rates (?:and|&) (?:online )?tee times$/i;
export const courseRatesTab="/course-details/?tab=Rates";
export function publicRatesPage(url:URL, site:URL) {
  return url.protocol==="https:" && url.origin===site.origin && url.href!==site.href &&
    !url.username && !url.password && !url.port && !url.search && !url.hash &&
    /^\/(?:[a-z0-9_-]+\/)*(?:daily-rates-and-)?tee-times\/?$/i.test(url.pathname) &&
    !/account|sign[-_]?in|log[-_]?in|checkout|cart|payment|purchase|cancel|delete|register|members?|admin/i.test(url.pathname);
}
export function isFacilityOpeningsLink(link: {url:string; label:string}) {
  return /^check openings$/i.test(link.label.trim()) && teeItUpFacilityUrl.test(link.url);
}

export const driverSignIn = /^https:\/\/www\.driverpos\.io\/[a-zA-Z0-9]+\/sign-in$/;

// Public tee-time instructions can have a permanent navigation tab back to
// the page itself. Only that exact tab is redundant. A second destination,
// including another path on this same site, is still competing evidence.
export function teeTimeInstructions(url:URL) {
  return url.protocol==="https:" && !url.port && !url.username && !url.password &&
    !url.search && !url.hash && /^\/tee%20times\.html$/iu.test(url.pathname);
}
export function withoutInstructionTab<T extends {url:string;label:string}>(links:T[],page:string) {
  return teeTimeInstructions(new URL(page))
    ? links.filter(l=>l.url!==page || !/^tee times$/iu.test(l.label.trim())) : links;
}

// The same facility button can appear on the home page, play guide or rates
// page. These additional labels never authorize a new navigation destination.
export function publicCalendarButton(link:{url:string;label:string}) {
  return /^(?:(?:book|reserve|view|online) )?(?:(?:your|a) )?tee times?$/iu.test(link.label) ||
    dailyRatesTeeTimes.test(link.label) || isFacilityOpeningsLink(link) ||
    (teeItUpFacilityUrl.test(link.url) &&
      /^(?:(?:find (?:a |your )?|available )tee times?|golf reservations)$/iu.test(link.label));
}

// Count unknown destinations as competitors too. Never discard a previously
// broken portal just because a new booking button appeared alongside it.
function teeTimeDestination(l:{url:string;label:string}) {
  return !l.url.startsWith("tel:") && !driverSignIn.test(l.url) && (
    /^(?:(?:book|reserve|find|view|available|online) )?(?:a |your |online )?tee times?$|^golf reservations$|^check openings$/i.test(l.label.trim()) ||
    dailyRatesTeeTimes.test(l.label.trim()) || teeItUpFacilityUrl.test(l.url));
}
export function teeTimeDestinations(links:{url:string;label:string}[]) {
  return [...new Set(links.filter(teeTimeDestination).map(l=>l.url))];
}

// These observations veto this particular navigation. They never change a
// course's access classification or treat booking terms as a permanent ban.
export function calendarAccessNotice(text:string) {
  return /\b(?:captcha|recaptcha|verify (?:that )?you(?:['’]re| are) (?:an? )?(?:human|not a robot)|security (?:verification|check)|human verification|checking your browser|access denied|waiting room|request blocked|(?:log|sign)[- ]?in (?:is )?(?:required|to (?:continue|view|access))|(?:members?|residents?)[- ]only|private golf (?:club|course))\b/iu.test(text);
}

// A second calendar can use a generic label or a frame. Raw markup may
// veto the choice but only a visible, enabled control can establish it.
export function competingCalendar(page:{links:{url:string;label:string}[];frames?:string[]},target?:string) {
  return page.frames?.some(url=>url!==target && !!getLocalReaderCourseKey(url)) ||
    page.links.some(({label,url})=>{
      if(url===target)return /\b(?:simulators?|indoor|lessons?|outings?|tournaments?|leagues?|waitlist|gift cards?|members?[- ]only|cancel)\b/iu.test(label);
      if(url.startsWith("tel:") || driverSignIn.test(url))return false;
      return /^(?:book now|(?:book|reserve) online(?: here)?|reserve now)$/iu.test(label) ||
        (!!getLocalReaderCourseKey(url) && !/\b(?:lessons?|gift cards?|waitlist|outings?|tournaments?)\b/iu.test(label));
    });
}

// Only the public overview already reviewed by the identity check. Never
// treat portal links, application forms or a host change as that overview.
export function publicMembershipOverview(root:URL, links:{url:string;label:string}[]) {
  if(root.protocol!=="https:" || root.username || root.password || root.port ||
      !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i.test(root.hostname) ||
      /(?:^|\.)(?:localhost|local|localdomain|internal)$/i.test(root.hostname) || /^(?:members?|account|login|portal)\./i.test(root.hostname)) return;
  const targets=[...new Set(links.filter(l=>/^membership$/iu.test(l.label.trim())).map(l=>l.url))];
  if(targets.length===1 && targets[0]!==root.href &&
     [root.origin+"/membership",root.origin+"/membership/"].includes(targets[0])) return targets[0];
}

export function outdoorBookingPaused(text:string) {
  const visible=text.replace(/\s+/gu," ").trim();
  if (/online (?:booking|reservations?).{0,35}(?:paused|temporarily (?:unavailable|suspended)|not (?:currently )?available)|tee times?.{0,25}(?:paused|temporarily suspended)/iu.test(visible))
    return true;
  // A parks department can append the same restroom bulletin to every
  // course. Exclude only that explicit subject at a sentence boundary.
  // Keep joint closures, separate course hours and every booking notice.
  const play=visible.replace(/(^|[.!?] )restrooms (?:at regional park facilities )?are closed for (?:the |this )?(?:\d{4} )?(?:season|winter)\b/giu,"$1");
  return /\bclosed for (?:the |this )?(?:\d{4} )?(?:season|winter)/iu.test(play);
}

export const cpsTenantRoot=/^https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.cps\.golf\/$/;

export function advertisesPublicPlay(text:string) {
  return /\b(?:open to (?:the )?public|public (?:play|golf course|tee times?)|public welcome|visitors? welcome)\b/iu.test(text) &&
    !restrictedPlay(text);
}

// The discovery report is a lead only. Re-read the public path on this
// verification attempt and require the named course on each page.
export async function readMembershipCalendar(root:URL, facts:ReturnType<typeof inspectPage>,name:string,
  read:(url:string,site:string)=>Promise<{html:string;finalUrl:string}>, onConflict?:()=>void) {
  if(!facts.headings.length || facts.frames.length)return null;
  return readPublicOverviewCalendar(root,facts,name,read,onConflict);
}

// The daily source scan has visible text and links. Confirmation separately
// requires the actual named homepage heading and rules out competing frames.
export async function readPublicOverviewCalendar(root:URL,facts:Pick<ReturnType<typeof inspectPage>,"links"|"text">,
  name:string,read:(url:string,site:string)=>Promise<{html:string;finalUrl:string}>,onConflict?:()=>void) {
  if(root.pathname!=="/" || root.hash || root.search || calendarAccessNotice(facts.text) || competingCalendar(facts) ||
      teeTimeDestinations(facts.links).length || restrictedPlay(facts.text)) return null;
  const overview=publicMembershipOverview(root,facts.links);
  if(!overview)return null;
  let target=overview;
  for(let depth=0;depth<2;depth++) {
    const page=await read(target,root.href);
    if(page.finalUrl!==target)return null;
    const current=inspectTeeInstructions(page.html,target,name,"membership");
    if(current.ambiguous){onConflict?.();return null;}
    if(!current.headings.length || !advertisesPublicPlay(current.text))return null;
    const links=teeTimeDestinations(current.links);
    if(!links.length && !current.frames.length)return null;
    if(calendarAccessNotice(current.text) || competingCalendar(inspectPage(page.html,target,name),links[0]??current.frames[0])){
      onConflict?.();
      return null;
    }
    if(links.length===0 && current.frames.length===1 && teeItUpFacilityUrl.test(current.frames[0]))return page;
    if(links.length!==1 || current.frames.length)return null;
    const next=new URL(links[0]);
    if(next.origin!==root.origin)return page;
    if(!publicRatesPage(next,root))return null;
    target=next.href;
  }
  return null;
}

// Require the same visible evidence with or without a telephone button.
// Raw markup can veto a choice, never select a hidden calendar.
// A park's site can describe tree care, lessons and public restrooms on the
// same page as the course. This narrower reading requires an independently
// verified name, postal address and exact saved public calendar.
function courseAccessText(text:string) {
  return text.replace(/\bprivate trees\b/giu,"trees")
    .replace(/\bgolf lessons \(group and private\)/giu,"golf lessons")
    .replace(/\bgroup or private lessons\b/giu,"lessons")
    .replace(/(^|[.!?] )restrooms at regional park facilities are closed for the season\b/giu,"$1");
}

function namedReaderPage(html:string,page:string,name:string,verifiedCps=false) {
  const raw=inspectMarkup(html,page,name,undefined,verifiedCps);
  const visible=inspectTeeInstructions(html,page,name,"membership");
  const root=new URL(page);
  const targets=teeTimeDestinations(visible.links);
  if(visible.ambiguous || restrictedPlay(verifiedCps ? courseAccessText(visible.text) : visible.text) ||
      calendarAccessNotice(visible.text) || raw.frames.length ||
      outdoorBookingPaused(visible.text) || /\b(?:walk[- ]ins only|(?:don['’]t|do not|does not) (?:take|accept) tee times?)\b/iu.test(visible.text) ||
      teeTimeDestinations(withoutInstructionTab(raw.links,page)).some(url=>!targets.includes(url)) ||
      competingCalendar(raw,targets[0]) || raw.links.some(l=>driverSignIn.test(l.url)) ||
      publicMembershipOverview(root,raw.links)!==publicMembershipOverview(root,visible.links))return null;
  return {...visible,links:visible.links.filter(l=>!l.url.startsWith("tel:"))};
}

// Follow one unambiguous official calendar landing page. Never guess which
// facility a directory means or expand to arbitrary off-site links.
export async function findNamedReader(html:string,page:string,name:string,
  read:(url:string,site:string)=>Promise<{html:string;finalUrl:string}>=readOfficialOutdoorPage) {
  // An instruction page reached directly or by redirect cannot supply
  // both the official homepage and its independently named second page.
  if(teeTimeInstructions(new URL(page)))return null;
  const direct=discoverNamedReader(html,page,name);
  if(direct) return direct;
  const facts=namedReaderPage(html,page,name);
  if(!facts?.headings.length) return null;
  const links=facts.links.filter(l=>/^(?:(?:book|reserve) (?:a )?)?tee times?$|^golf reservations$/i.test(l.label));
  const targets=[...new Set(links.map(l=>l.url))];
  if(!targets.length) {
    const child=await readMembershipCalendar(new URL(page),facts,name,read);
    return child ? discoverNamedReader(child.html,child.finalUrl,name) : null;
  }
  if(targets.length!==1) return null;
  const next=new URL(targets[0]);
  if(teeTimeInstructions(next)) {
    if(next.origin!==new URL(page).origin || next.href===page ||
        !links.every(l=>/^tee times$/iu.test(l.label)))return null;
    const linked=await read(next.href,page);
    if(linked.finalUrl!==next.href || !namedReaderPage(linked.html,next.href,name)?.headings.length)return null;
    const calendar=discoverNamedReader(linked.html,next.href,name);
    return calendar?.family==="CPS" ? {...calendar,instructions:next.href} : null;
  }
  const safe=(u:URL)=>u.protocol==="https:" && u.origin===new URL(page).origin &&
    !/(?:checkout|log[-_]?in|sign[-_]?in|members?|payment|account|cart|cancel|purchase|delete|register)/i.test(u.pathname) &&
    !u.hash && !u.search && !u.username && !u.password && u.href!==page &&
    /^\/(?:[a-z0-9_-]+\/)*(?:tee-?times?|golf-reservations|book-tee-times?)\/?$/i.test(u.pathname);
  if(!safe(next)) return null;
  const linked=await read(next.href,page);
  return safe(new URL(linked.finalUrl)) ? discoverNamedReader(linked.html,linked.finalUrl,name) : null;
}

const normalize = (s: string) =>
  s
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim()
    .replace(/ golf course$/, "");
export function exactPublicSheet(html: string, course: string, landing: URL) {
  const matches = [
    ...html.matchAll(
      /\{id:"([a-f0-9-]{36})",name:"([^"\\]{1,100})",facilityName:"([^"\\]{1,100})",slug:"([a-z0-9-]+)",holeCount:(9|18),isBookable:!0,/gi,
    ),
  ].filter((m) => normalize(m[2]) === normalize(course));
  if (matches.length !== 1) return null;
  const [, id, , facility, slug] = matches[0];
  if (
    landing.pathname.split("/")[2] !==
      facility.toLowerCase().replace(/[^a-z0-9]+/g, "-") ||
    !landing.searchParams.getAll("filterFacilities").includes(slug)
  )
    return null;
  const metadata = {
    provider: "GOLF_WITH_ACCESS",
    bookingBaseUrl: landing.origin + landing.pathname,
    courseIds: [id],
  };
  return isGolfWithAccessMetadata(metadata) ? metadata : null;
}

export function inspectPage(html: string, base: string, name: string) {
  return inspectMarkup(html, base, name);
}

// A link offered beside a sign-in button can replace a saved destination.
// Only use visible, enabled controls and identity evidence for that decision.
export function inspectSignInPage(html:string,base:string,name:string) {
  const state={ambiguous:false,signIn:true};
  const facts=inspectMarkup(html,base,name,state);
  return {...facts,ambiguous:state.ambiguous};
}

// A repeated rates tab can sit beside a new public booking button. It is
// redundant only on the exact linked page. Keep the raw controls as vetoes
// so removing hidden markup cannot turn competing destinations into one.
export function inspectPublicCalendarPage(html:string,base:string,name:string,
    options:{raw?:ReturnType<typeof inspectPage>;linkedFrom?:URL}={}) {
  const raw=options.raw??inspectPage(html,base,name);
  const site=new URL(base);
  const facility=raw.links.some(l=>teeItUpFacilityUrl.test(l.url));
  if(!facility && !raw.frames.some(url=>teeItUpFacilityUrl.test(url)) &&
      !teeTimeDestinations(raw.links).some(url=>publicRatesPage(new URL(url),site)))return raw;
  const visible=inspectSignInPage(html,base,name);
  const all=raw.links.filter(teeTimeDestination), active=visible.links.filter(teeTimeDestination);
  if(visible.ambiguous || (raw.headings.length && !visible.headings.length) ||
      all.length!==active.length || all.some((l,i)=>l.url!==active[i].url || l.label!==active[i].label) ||
      raw.frames.length!==visible.frames.length)return null;
  if(!options.linkedFrom || !publicRatesPage(site,options.linkedFrom) || !facility)return visible;
  const self=active.filter(l=>l.url===base);
  if(!self.length)return visible;
  if(!visible.headings.length || raw.frames.length ||
      self.some(l=>!dailyRatesTeeTimes.test(l.label) && !/^tee times$/iu.test(l.label)))return null;
  return {...visible,links:visible.links.filter(l=>!self.includes(l))};
}

// A hidden old calendar cannot grant a new lead. Keep competing destinations
// from the complete markup as vetoes even when only one button is visible.
export function inspectTeeInstructions(html:string,base:string,name:string,guide:boolean|"membership"=false) {
  const state={ambiguous:false,instructions:true,guide:!!guide,membership:guide==="membership"};
  const visible=inspectMarkup(html,base,name,state);
  const raw=inspectPage(html,base,name);
  const links=withoutInstructionTab(visible.links,base);
  const targets=teeTimeDestinations(withoutInstructionTab(raw.links,base));
  const frames=raw.frames.filter(url=>teeItUpFacilityUrl.test(url));
  const ambiguous=state.ambiguous || targets.length>1 || (frames.length>0 && (targets.length>0 || raw.frames.length>1)) ||
    raw.links.some(link=>teeItUpFacilityUrl.test(link.url) && !publicCalendarButton(link));
  return {...visible,links,ambiguous};
}

// On a shared municipal page, a generic Book Now button belongs to the
// course only when it shares a section with that course's tee-time heading.
export function retainedBookingControls(html:string,base:string,name:string) {
  const controls={ambiguous:false,instructions:true,guide:true,
    card:{heading:normalize(name)+" tee times",buttons:[] as string[]}};
  const facts=inspectMarkup(html,base,name,controls);
  return {...facts,ambiguous:controls.ambiguous,buttons:controls.card.buttons};
}

function inspectMarkup(html: string, base: string, name: string,
    controls?:{ambiguous:boolean; county?:boolean; instructions?:boolean; guide?:boolean; membership?:boolean; signIn?:boolean;
      card?:{heading:string;buttons:string[]}}, verifiedCps=false) {
  const headings: string[] = [],
    titles: string[] = [],
    frames: string[] = [],
    links: { url: string; label: string }[] = [];
  function visit(node: DefaultTreeAdapterMap["node"]): string {
    if ("value" in node) return node.value;
    if (!("childNodes" in node)) return "";
    if (
      "tagName" in node &&
      ["script", "style", "template", "noscript"].includes(node.tagName)
    )
      return "";
    if (controls && "tagName" in node && node.attrs.some(({ name, value }) =>
      name === "hidden" || name === "inert" || (name === "aria-hidden" && /^true$/i.test(value)) ||
      (name === "style" && /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden|opacity\s*:\s*0\b)/i.test(value)) ||
      (node.tagName === "iframe" && (name === "srcdoc" || (["height", "width"].includes(name) && /^0(?:px)?$/.test(value))))
    )) return "";
    if(controls && "tagName" in node) {
      const attr=(key:string)=>node.attrs.find(a=>a.name===key)?.value;
      if((controls.county || controls.instructions || controls.signIn) && (/(?:^|\s)(?:disabled|is-disabled|is-hidden)(?:\s|$)/iu.test(attr("class")??"") ||
          /(?:^|;)\s*(?:pointer-events\s*:\s*none|content-visibility\s*:\s*hidden)/iu.test(attr("style")??"") ||
          attr("popover")!==undefined || (["details","dialog"].includes(node.tagName) && attr("open")===undefined)))return "";
      if(["head","title","form"].includes(node.tagName) || attr("disabled")!==undefined ||
          ["aria-disabled","aria-hidden"].some(key=>attr(key)?.trim().toLowerCase()==="true") ||
          /(?:^|\s)(?:hidden|d-none|invisible|visually-hidden|sr-only|screen-reader-only|screen-reader-text|hide)(?:\s|$)/iu.test(attr("class")??"") ||
          /(?:^|;)\s*visibility\s*:\s*collapse/iu.test(attr("style")??""))return "";
      if(node.tagName==="iframe" && /captcha|challenge/iu.test(attr("src")??""))controls.ambiguous=true;
    }
    const parts = node.childNodes.map(visit);
    const text = parts
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();
    if ("tagName" in node) {
      if(controls?.card && /^(div|section|article)$/.test(node.tagName)) {
        const visible=node.childNodes.filter((_,i)=>parts[i].trim());
        const [heading,button]=visible;
        if(visible.length===2 && "tagName" in heading && /^h[1-4]$/.test(heading.tagName) &&
            "tagName" in button && button.tagName==="a" && text.toLowerCase()===controls.card.heading+" book now") {
          const href=button.attrs.find(a=>a.name==="href")?.value;
          if(href && !button.attrs.some(a=>["onclick","download"].includes(a.name) ||
              (["aria-label","title"].includes(a.name) && !/^book now$/i.test(a.value.trim()))))
            controls.card.buttons.push(href);
          else controls.ambiguous=true;
        }
      }
      if (/^h[1-6]$/.test(node.tagName) && text) titles.push(text);
      if (node.tagName === "iframe") {
        const src = node.attrs.find(a => a.name === "src")?.value;
        // Gravity Forms posts to a hidden blank frame. Keep every external
        // frame and any frame with its own content or event handlers.
        if(verifiedCps && src==="about:blank" && !text) {
          const attr=(key:string)=>node.attrs.find(a=>a.name===key)?.value;
          if(/^gform_ajax_frame_\d+$/.test(attr("id")??"") && attr("id")===attr("name") &&
              /(?:^|;)\s*display\s*:\s*none\s*(?:;|$)/iu.test(attr("style")??"") &&
              node.attrs.every(a=>["id","name","title","src","style"].includes(a.name)))return "";
        }
        if (src && URL.canParse(src, base)) frames.push(controls?.county ? src : new URL(src, base).href);
      }
      if (/^h[12]$/.test(node.tagName) && normalize(text) === normalize(name))
        headings.push(text);
      const href =
        node.tagName === "a" &&
        node.attrs.find((a) => a.name === "href")?.value;
      if (href && URL.canParse(href, base)) {
        const url=new URL(href, base).href;
        const ratesControl=controls?.signIn && url===new URL(base).origin+courseRatesTab;
        if(ratesControl && href!==url && href!==courseRatesTab)controls.ambiguous=true;
        if(controls?.signIn && (ratesControl || teeItUpFacilityUrl.test(url) || driverSignIn.test(url) ||
            /\btee[- ]?times?\b|^(?:course details|check openings|golf reservations|book online|reserve online|book now)$/iu.test(text)) &&
            node.attrs.some(a=>a.name==="download" || a.name.startsWith("on") ||
              (["aria-label","title"].includes(a.name) &&
                /\b(?:members?|private|residents?|log[- ]?in|sign[- ]?in|account|indoor|waitlist|lessons?)\b/iu.test(a.value))))
          controls.ambiguous=true;
        if(controls?.guide && (/\btee[- ]?times?\b|^book online here$/iu.test(text) ||
            (controls.membership && /^membership$/iu.test(text))) &&
            ((href!==url && new URL(base).origin+href!==url &&
              !(controls.membership && /^tee times$/iu.test(text) && /^\/tee times\.html$/iu.test(href) &&
                new URL(base).origin+href.replace(" ","%20")===url)) ||
              node.attrs.some(a=>a.name==="download" || a.name.startsWith("on") ||
                (["aria-label","title"].includes(a.name) &&
                  /\b(?:members?|private|residents?|login|sign[- ]?in|account|indoor|waitlist|lessons?)\b/iu.test(a.value)))))
          controls.ambiguous=true;
        if(controls?.instructions && teeItUpFacilityUrl.test(url) &&
            node.attrs.some(a=>a.name==="onclick" || a.name==="download"))controls.ambiguous=true;
        if(controls?.county && (teeQuestCalendar.test(url) || countyBookingButton.test(text)) &&
            ((teeQuestCalendar.test(url) && href!==url) || node.attrs.some(a=>a.name.startsWith("on") || a.name==="download" ||
              ((a.name==="aria-label" || a.name==="title") && !countyBookingButton.test(a.value.trim())))))
          controls.ambiguous=true;
        if(controls && (teeItUpFacilityUrl.test(url) || /\btee times?\b/iu.test(text)) &&
            node.attrs.some(a=>(a.name==="aria-label" || a.name==="title") &&
              /\b(?:members?[- ]only|private|indoor|simulators?|lessons?|outings?|tournaments?|cancel|waitlist|leagues?|gift cards?)\b/iu.test(a.value)))
          controls.ambiguous=true;
        links.push({ url, label: text });
      }
    }
    return text;
  }
  const text = visit(parse(html));
  return { headings, links, text, titles, frames };
}

type Venue = { id: string; name: string; website: string; address: string | null };

// Only an entire facility may inherit multiple sheets. Never expand a single
// named layout or a partial set of filters to all courses at the same address.
export function facilitySheets(provider:string, landing:URL, course:Venue, official:string) {
  const rows=[...provider.matchAll(/\{id:"([a-f0-9-]{36})",name:"([^"\\]{1,100})",facilityName:"([^"\\]{1,100})",slug:"([a-z0-9-]+)",holeCount:(9|18),isBookable:!0,/gi)];
  const filters=landing.searchParams.getAll("filterFacilities");
  const address=course.address?.match(/^(\d+ [^,]+),\s*([^,]+),\s*[A-Z]{2}\s+(\d{5})(?:, USA)?$/);
  if (!address || rows.length<2 || rows.length>12 || filters.length!==rows.length ||
      new Set(rows.map(r=>r[3])).size!==1 || new Set(rows.map(r=>r[4])).size!==rows.length ||
      rows.some(r=>!filters.includes(r[4]))) return null;
  const facility=rows[0][3];
  const core=(s:string)=>normalize(s).replace(/\bclub\b/g,"").replace(/\s+/g," ").trim();
  const slug=facility.toLowerCase().replace(/[^a-z0-9]+/g,"-");
  if (core(facility).length<8 || core(facility)!==core(course.name) ||
      rows.some(r=>!r[4].startsWith(slug+"-")) || landing.pathname!=="/course/"+slug+"/reserve-tee-time" ||
      !official.match(/<title>([^<>]+)<\/title>/i)?.[1].split("|").map(s=>s.trim()).includes(facility)) return null;
  const addresses=[...provider.matchAll(/<address\b[^>]*aria-label="Address for ([^"]+)"[^>]*>([^<>]+)<\/address>/gi)];
  if (!addresses.length || addresses.some(a=>a[1]!==facility || a[2]!==addresses[0][2])) return null;
  const clean=(s:string)=>s.toLowerCase().replace(/\broad\b/g,"rd").replace(/[^\da-z]+/g," ").trim();
  const location=clean(address[1]+" "+address[2]);
  const officialText=clean(inspectPage(official,course.website,"").text);
  const providerText=clean(addresses[0][2]);
  if (!providerText.startsWith(location+" ") || !providerText.endsWith(" "+address[3]) ||
      !(" "+officialText+" ").includes(" "+providerText+" ")) return null;
  const metadata={provider:"GOLF_WITH_ACCESS",bookingBaseUrl:landing.origin+landing.pathname,courseIds:rows.map(r=>r[1])};
  return isGolfWithAccessMetadata(metadata)?metadata:null;
}

// The same tenant must qualify on discovery and again on the fresh read.
// Reserve is only a supported provider button for a public CPS root here.
export function namedReaderBookingButton(link:{url:string;label:string}) {
  return /^book (?:a )?tee times?$/i.test(link.label) ||
    (cpsTenantRoot.test(link.url) && /^reserve (?:a )?tee times?$/i.test(link.label));
}

export function discoverNamedReader(html:string,page:string,name:string) {
  const facts=namedReaderPage(html,page,name);
  if(!facts)return null;
  const links=facts.links.filter(l=>/^tee times?$/i.test(l.label) || namedReaderBookingButton(l));
  const urls=[...new Set(links.map(l=>l.url))];
  if(urls.length!==1 || !namedPublicCalendar(html,page,name,urls[0])) return null;
  const url=urls[0];
  return {url,family:url.startsWith("https://fox.tenfore.golf/")?"TENFORE" as const:"CPS" as const};
}

export function namedPublicCalendar(html:string,page:string,name:string,url:string,confirmStoredCps?:()=>boolean) {
  if (/^https:\/\/fox\.tenfore\.golf\/[a-z0-9-]+$/.test(url)) {
    const title=html.match(/<title>([^<>]+)<\/title>/i)?.[1].trim();
    const facts=namedReaderPage(html,page,name);
    if(!facts)return false;
    const links=facts.links.filter(l=>/^tee times$/i.test(l.label));
    return title===name && links.length>0 && links.every(l=>l.url===url);
  }
  const course = name.replace(/ golf (course|club)$/i,"");
  if (!course || !cpsTenantRoot.test(url)) return false;
  const verifiedCps=confirmStoredCps?.()??false;
  const facts=namedReaderPage(html,page,name.replace(/ golf course$/i," Golf Club"),verifiedCps);
  if(!facts)return false;
  const links=facts.links.filter(namedReaderBookingButton);
  return (facts.headings.length>0 || !!namedReaderPage(html,page,name,verifiedCps)?.headings.length) &&
    links.length>0 && links.every(l=>l.url===url);
}

// A stored outdoor tenant may be linked with a trailing slash. This is an
// identity check only. A dated read still has to prove public availability.
export function namedTenForeOutdoorPage(
  course:{name:string;address:string|null;website:string|null;detectedBookingUrl:string|null},page:OfficialPage,
):boolean {
  const {website,detectedBookingUrl:tenant}=course;
  if(!website || !URL.canParse(website) || !tenant ||
      !/^https:\/\/fox\.tenfore\.golf\/[a-z0-9][a-z0-9-]{0,127}$/u.test(tenant))return false;
  const root=new URL(website);
  if(root.protocol!=="https:" || root.origin+"/"!==website || page.finalUrl!==website ||
      !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/u.test(root.hostname) ||
      /(?:^|\.)(?:localhost|local|localdomain|internal|tenfore\.golf)$/u.test(root.hostname))return false;
  const address=parsePublicUSBusinessAddress(course.address);
  if(!address || address.unit)return false;
  const {street,locality,region,postalCode}=address.canonicalAddress;
  const words=(s:string)=>s.toLowerCase().replace(/[\s,.]+/gu," ").trim()
    .replace(/\b(?:east|west|north|south)\b/gu,direction=>direction[0]).replace(/\broad\b/gu,"rd");
  const expected=words([street,locality,region,postalCode].join(" "));
  const name=course.name.toLowerCase().replace(/\s+/gu," ").trim();
  if(!name || /\b(?:simulator|indoor|virtual)\b/u.test(name))return false;

  let named=false,linked=false,conflict=false;
  const nonOutdoor=/\b(?:indoor|simulators?|virtual|lessons?)\b/iu;
  // Preserve raw hrefs. URL normalization would silently accept another
  // path followed by "..", credentials, or an explicit default port.
  function visit(node:DefaultTreeAdapterMap["node"],otherActivity=false):string {
    if("value" in node)return node.value;
    if(!("childNodes" in node))return "";
    if(!("tagName" in node))return node.childNodes.map(child=>visit(child)).join(" ");
    const attr=(key:string)=>node.attrs.find(a=>a.name===key)?.value;
    const tag=node.tagName;
    if(["head","script","style","template","noscript"].includes(tag) ||
        ["hidden","disabled","inert"].some(key=>attr(key)!==undefined) ||
        ["aria-hidden","aria-disabled"].some(key=>attr(key)?.trim().toLowerCase()==="true") ||
        /display\s*:\s*none|visibility\s*:\s*(?:hidden|collapse)|(?:^|;)\s*opacity\s*:\s*0\b/iu.test(attr("style")??"") ||
        /(?:^|\s)(?:hidden|d-none|invisible|visually-hidden|sr-only|screen-reader-only|screen-reader-text|hide)(?:\s|$)/iu.test(attr("class")??""))return "";
    const scope=[attr("id"),attr("class"),attr("aria-label")].join(" ");
    if(/\b(?:captcha|g-recaptcha|h-captcha|cf-turnstile|challenge-form)\b/iu.test(scope))conflict=true;
    if(tag==="form"){
      if(/challenge|captcha|tee[-_]?times?|tenfore\.golf/iu.test(attr("action")??""))conflict=true;
      return "";
    }
    if(tag==="iframe"){
      if(/challenge|captcha|tenfore\.golf|tee[-_]?times?/iu.test(attr("src")??""))conflict=true;
      return "";
    }
    otherActivity ||= nonOutdoor.test(scope);
    const text=node.childNodes.map(child=>visit(child,otherActivity)).join(" ").replace(/\s+/gu," ").trim();
    if(tag==="h1" || tag==="h2") {
      if(text.toLowerCase()===name)named=true;
      else if(/\bgolf (?:club|course)$/iu.test(text))conflict=true;
    }
    if(tag==="a" || tag==="button") {
      const href=attr("href");
      const context=[text,attr("aria-label"),attr("title")].join(" ");
      // A tenant may also have an online store or indoor bays. Ignore a
      // separately labelled activity only on that tenant's exact route.
      // It can neither establish the outdoor link nor hide a second tee sheet.
      const separate=tag==="a" && (
        ((href===tenant+"/shop" || href===tenant+"/shop/") && /^(?:online store|memberships)$/iu.test(text)) ||
        (href===tenant+"/activities/simulator-bays" && /^book a sim$/iu.test(text)));
      if(/\b(?:tee times?|golf reservations?|check openings|book now|book online)\b/iu.test(context) ||
          (!separate && /tenfore\.golf/iu.test(href??""))) {
        if(tag!=="a" || otherActivity || (href!==tenant && href!==tenant+"/") ||
            !/^book (?:a )?tee times?$/iu.test(text) ||
            nonOutdoor.test(context) || /\b(?:members?|private|events?|outings?|leagues?|waitlist|cancel|gift cards?)\b/iu.test(context))conflict=true;
        else linked=true;
      }
    }
    return text;
  }
  const text=visit(parse(page.html));
  return named && linked && !conflict && (" "+words(text)+" ").includes(" "+expected+" ") &&
    !/\b(?:captcha|recaptcha|verify (?:that )?you(?:'re| are) human|security verification|checking your browser|access denied|waiting room|members?[- ]only|private golf (?:course|club)|closed for (?:the )?season|sign[- ]?in required)\b/iu.test(text) &&
    !/\b(?:tee times?|online (?:booking|reservations?))\b.{0,35}\b(?:unavailable|closed|paused|suspended)\b/iu.test(text);
}

// Follow only the official site's own named course info or tee-time page.
// Some sites hardcode a past date. Keep the calendar identity, never that date.
export async function officialNoteefyCalendar(website:string,name:string,read=readOfficialOutdoorPage) {
  const home=new URL(website);
  home.protocol="https:";
  const page=await read(home.href,website);
  const origin=new URL(page.finalUrl).origin;
  const slug=(s:string)=>s.toLowerCase().replace(/[^a-z0-9]+/g,"-");
  const paths=[name,name.replace(/ golf course$/i,"")].map(n=>"/"+slug(n)+"-course-info/");
  const links=inspectPage(page.html,page.finalUrl,name).links;
  const children=links.filter(l=>new URL(l.url).origin===origin &&
    ((paths.includes(new URL(l.url).pathname) && /^course info$/i.test(l.label)) ||
     (/^book (?:a )?tee times?$/i.test(l.label) && /\/tee-times\/?$/.test(l.url))));
  const urls=[...new Set(children.map(l=>l.url))];
  if (urls.length>1) return null;
  const target=urls.length ? await read(urls[0],website) : page;
  if (new URL(target.finalUrl).origin!==origin) return null;
  return noteefyCalendarLink(inspectPage(target.html,target.finalUrl,name).links);
}

// A website can leave a previous play date on its public button. Compare
// calendar identities only. The scheduled reader supplies its own play date.
export function publicNoteefyCalendar(url:string) {
  const match=/^(https:\/\/booking\.noteefy\.app\/e\/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})(?:\?date=(\d{4}-\d{2}-\d{2}))?$/.exec(url);
  return match && (!match[2] || isValidSearchCalendarDate(match[2])) ? match[1] : null;
}

export function noteefyCalendarLink(links:{label:string;url:string}[]) {
  const calendars=[...new Set(links
    .filter(l=>l.url.startsWith("https://booking.noteefy.app/e/") && /^book (?:a tee time|tee times?|online here)$/i.test(l.label))
    .map(l=>publicNoteefyCalendar(l.url)))];
  return calendars.length===1?calendars[0]:null;
}

export function publicCatalogLink(html:string, page:string) {
  const links = inspectPage(html,page,"").links.filter(l=>
    /^https:\/\/foreupsoftware\.com\/index\.php\/booking\/[1-9]\d{0,9}(?:#\/?(?:login|teetimes))?$/.test(l.url));
  if (!links.length || new Set(links.map(l=>l.url)).size !== 1 ||
      !links.every(l=>/^book (?:online|(?:a )?tee times?)$/i.test(l.label))) return;
  return links[0].url;
}

// A city-wide calendar alone does not establish which facility owns a row.
export function linkedClubPage(html: string, page: string, course: Venue) {
  const facts = inspectPage(html, page, course.name);
  const postal = (value: string) => normalize(value.replace(/,/g, " "));
  const address = postal(course.address?.replace(/, USA$/, "") ?? "");
  if (!facts.headings.length || !/^\d+ .+ \d{5}$/.test(address) ||
      !(" " + postal(facts.text) + " ").includes(" " + address + " ")) return;
  const links = facts.links.filter(link => /^book a tee time$/i.test(link.label) &&
    !link.url.startsWith(page + "#"));
  const groups = new Set(links.flatMap(({url}) => {
    const match = /^https?:\/\/app\.membersports\.com\/book-linked-clubs-tee-time\/([1-9]\d{0,8}\/[1-9]\d{0,8})\/1$/.exec(url);
    return match ? [match[1]] : [];
  }));
  if (groups.size !== 1) return;
  const [group] = groups;
  if (!links.some(l => l.url === "https://app.membersports.com/custom/" + group + "/19") ||
      links.some(l => !["https://app.membersports.com/custom/" + group + "/19",
        "http://app.membersports.com/book-linked-clubs-tee-time/" + group + "/1",
        "https://app.membersports.com/book-linked-clubs-tee-time/" + group + "/1"].includes(l.url))) return;
  return { bookingUrl: "https://app.membersports.com/tee-times/" + group + "/0/1/0",
    sourceUrl: page, links: links.map(l => l.url) };
}

export async function findLinkedClub(course: Venue) {
  const home = new URL(course.website);
  home.protocol = "https:";
  const root = await readOfficialOutdoorPage(home.href, course.website);
  const pages = new Set(inspectPage(root.html, root.finalUrl, course.name).links
    .filter(({label,url}) => normalize(label) === normalize(course.name) &&
      new URL(url).origin === new URL(root.finalUrl).origin &&
      /^\/[a-z0-9-]+\/$/.test(new URL(url).pathname))
    .map(l => l.url));
  if (pages.size !== 1) return;
  const page = await readOfficialOutdoorPage([...pages][0], course.website);
  if (!pages.has(page.finalUrl)) return;
  return linkedClubPage(page.html, page.finalUrl, course);
}

// Report URLs are routing clues only. Rediscover the exact sheet from the
// stored website, the linked provider catalog and a positive live read.
export function publicBookingRedirect(html:string, page:string) {
  const paths=new Set(inspectPage(html,page,"").links.filter(l=>{
    const u=new URL(l.url);
    return u.origin===new URL(page).origin && !u.username && !u.password && !u.hash && !u.search &&
      /^\/(?:resources\/)?book-(?:a-)?tee-times?\/?$/i.test(u.pathname) &&
      /^book (?:a )?tee times?$/i.test(l.label);
  }).map(l=>l.url));
  return paths.size===1 ? [...paths][0] : undefined;
}

async function redirectedCalendar(course:Venue, date:Date, page:string, redirect:string) {
  const response=await createAddressPinnedPublicFetch()(redirect,{redirect:"manual"});
  const url=response.headers.get("location");
  if (![301,302,303,307,308].includes(response.status) || !url ||
      !/^https:\/\/apimanager-cc\d{1,4}\.clubcaddie\.com\/webapi\/view\/[a-z0-9_-]{4,128}(?:\/slots)?$/i.test(url)) return;
  const pending=buildBrowserDiscovery({courseId:course.id,courseName:course.name,
    officialCourseWebsite:course.website,sourceUrl:page,finalUrl:page,
    observedUrls:[redirect,url],linkCandidates:[{url,label:"Book a Tee Time"}]});
  const proof=await enrichClubCaddieDiscovery(pending,course.name,createClubCaddieIdentityPublicFetch(url));
  if (proof.status!=="LEARNED" || proof.bookingUrl!==url || !proof.evidence.courseIdentityCorroboration ||
      proof.evidence.publicProviderCourseName!==course.name || !isClubCaddieMetadata(proof.apiMetadata)) return;
  const sheet=await fetchClubCaddieTeeSheet({courseId:course.id,metadata:proof.apiMetadata,date,players:2});
  if (sheet.slots.length) return proof;
}

export const teeQuestCalendar = /^https:\/\/bookateetime\.teequest\.com\/course\/[1-9]\d{0,8}$/;
const countyBookingButton = /^(?:(?:book|reserve|find|view) (?:a |your |online )?|online )?tee times?$/i;
// A county can use one portal for both reservations and retail. Only
// exclude explicitly unrelated labels. An unclear control still vetoes
// competing routes, even if it is hidden or disabled.
function countyRetailLink(link:{url:string;label:string}) {
  return link.url===countyPortalUrl &&
    /^(?:(?:buy|purchase) )?(?:gift cards?|gift certificates?|season passes|annual passes)$/i.test(link.label.trim());
}
type OfficialPage = { html: string; finalUrl: string };

function reviewedCountyPath(value: string) {
  const url = new URL(value);
  return /^(?:\/1141\/(?:Latah-Creek|Hangman-Valley)|\/1210\/Liberty-Lake)\/?$/i.test(url.pathname) ||
    (/(?:^|\.)spokanecounty\.(?:gov|org)\.?$/.test(url.hostname) && /^\/(?:1141|1210|1234)(?:\/|$)/.test(url.pathname));
}

// A county operates several courses. Do not borrow a sibling's page, inherit
// the first page's heading on a child, or pick one of competing destinations.
async function countyTeeQuestSource(course: Venue, initial: OfficialPage, initialFacts: ReturnType<typeof inspectPage>,
    read:typeof readOfficialOutdoorPage) {
  const { outdoorSourceHints } = await import("./outdoor-source-report");
  const origin = new URL(course.website).origin;
  let page = initial;
  for (let depth = 0; depth < 2; depth++) {
    const controls = {ambiguous:false, county:true};
    const facts = inspectMarkup(page.html, page.finalUrl, course.name, controls);
    if (controls.ambiguous || facts.headings.length !== 1 ||
        facts.titles.some(t => /\bgolf (?:course|club)$/i.test(t) && normalize(t) !== normalize(course.name)) ||
        restrictedPlay(facts.text) || calendarAccessNotice(facts.text) ||
        /\b(?:sign[- ]?in|log[- ]?in|account required)\b/i.test(facts.text) ||
        facts.links.some(l => driverSignIn.test(l.url))) return;
    const hints = outdoorSourceHints({
      linkCandidates: facts.links, observedUrls: facts.frames, finalUrl: page.finalUrl, visibleText: facts.text,
    });
    if (hints.reason !== "CHECK_COURSE_IDENTITY" || hints.urls.length !== 1) return;
    const [url] = hints.urls;
    // Hidden or disabled alternatives can veto this page, but only an
    // enabled, visible control can attest to the selected destination.
    const raw = depth ? inspectPage(page.html,page.finalUrl,course.name) : initialFacts;
    const all = {...raw,links:raw.links.filter(link=>!countyRetailLink(link))};
    if (competingCalendar(all,url)) return;
    const destinations = new Set(teeTimeDestinations(all.links));
    const links = all.links.filter(link => destinations.has(link.url) ||
      /^(?:book|reserve) (?:now|online)$/i.test(link.label) ||
      ["bookateetime.teequest.com","spokanecounty.szenconnect.com"].includes(new URL(link.url).hostname));
    // Header and footer links may repeat. Match every raw control to its
    // visible counterpart so one good link cannot mask a disabled copy.
    const visible = facts.links.filter(link => link.url===url && countyBookingButton.test(link.label));
    const button = links.length>0 && links.length===visible.length &&
      links.every((link,i) => link.url===url && link.label===visible[i].label);
    // Ignore static assets only. Unknown frames, even when filtered out as
    // discovery hints, must not compete with a verified calendar.
    const frames = all.frames.filter(src => !/^https:\/\/[^/?#@]+\/(?:[^/?#]+\/)*(?:script|[^/?#]+\.(?:js|css))$/i.test(src));
    if (teeQuestCalendar.test(url)) {
      const embedded = frames.length===1 && frames[0]===url && facts.frames.includes(url) && !links.length;
      if (!embedded && !(button && !frames.length)) return;
      return { source: page, url };
    }
    if (depth || frames.length || !button) return;
    if (url===countyPortalUrl) {
      // Never reuse the sweep's result or another course's page. Both
      // the official control and this landing must identify this course.
      const { readCountyLanding }=await import("./outdoor-followup");
      const { html }=await readCountyLanding();
      if (!html) return;
      page={html,finalUrl:url};
      continue;
    }
    if (![origin + "/tee-times", origin + "/tee-times/"].includes(url)) return;
    page = await read(url, course.website);
    if (page.finalUrl !== url) return;
  }
}

async function linkedTeeQuestSource(course: Venue, page: OfficialPage, facts: ReturnType<typeof inspectPage>) {
  const teePages = new Set(
    facts.links
      .filter(
        (l) =>
          new URL(l.url).origin === new URL(page.finalUrl).origin &&
          /^\/teetimes\/?$/i.test(new URL(l.url).pathname) &&
          !new URL(l.url).search &&
          /^book a tee time$/i.test(l.label),
      )
      .map((l) => l.url),
  );
  if (teePages.size === 1 && course.address) {
    const source = await readOfficialOutdoorPage(
      [...teePages][0],
      course.website,
    );
    if (reviewedCountyPath(source.finalUrl)) return;
    const frames = [
      ...source.html.matchAll(
        /<iframe\b[^>]*\ssrc=["'](https:\/\/bookateetime\.teequest\.com\/course\/[1-9]\d{0,8})["']/gi,
      ),
    ];
    if (frames.length === 1) return { source, url: frames[0][1] };
  }
}

export async function proveOutdoorCalendar(
  course: Venue,
  date: Date,
  read=readOfficialOutdoorPage,
): Promise<BrowserDiscovery | undefined> {
  const county = reviewedCountyPath(course.website);
  if (county) {
    // Consult the same reviewed name, address and canonical page as discovery.
    // The generic /teetimes flow below must never authorize a county source.
    const { countyCoursePage } = await import("./outdoor-followup");
    if (course.website !== countyCoursePage(course)) return;
  }
  let page = await read(course.website, course.website);
  if (county ? ![course.website, course.website + "/"].includes(page.finalUrl) : reviewedCountyPath(page.finalUrl)) return;
  let facts = inspectPage(page.html, page.finalUrl, course.name);
  const countyCalendar = county && (facts.frames.some(url => new URL(url).hostname === "bookateetime.teequest.com") ||
    facts.links.some(l => (l.url===countyPortalUrl && !countyRetailLink(l)) || new URL(l.url).hostname==="bookateetime.teequest.com" ||
      /^\/tee-?times\/?$/i.test(new URL(l.url).pathname)));
  const redirect=countyCalendar ? undefined : publicBookingRedirect(page.html,page.finalUrl);
  if (redirect) {
    const result=await redirectedCalendar(course,date,page.finalUrl,redirect);
    if (result) return result;
  }
  if (course.address) {
    const calendar = county ? (countyCalendar ? await countyTeeQuestSource(course, page, facts, read) : undefined) :
      await linkedTeeQuestSource(course, page, facts);
    if (countyCalendar && !calendar) return;
    if (calendar) {
      const {source, url} = calendar;
      const m = await identifyTeeQuest(url, course.name, course.address);
      if (!m) return;
      const sheet = await fetchTeeQuest({
        courseId: course.id,
        metadata: m,
        date,
        players: 2,
      });
      if (!sheet.slots.length) return;
      return {
        courseId: course.id,
        status: "LEARNED",
        detectedPlatform: "CUSTOM",
        sourceUrl: source.finalUrl,
        bookingUrl: url,
        bookingMethod: "PUBLIC_ONLINE",
        automationEligibility: "ALLOWED",
        automationReason: "NONE",
        apiMetadata: m,
        confidence: 0.95,
        evidence: {
          finalUrl: url,
          observedUrls: source.finalUrl===countyPortalUrl ? [course.website,source.finalUrl,url] : [source.finalUrl, url],
          learnedFrom: "teequest-public-availability",
          courseIdentityCorroboration: {
            kind: "OFFICIAL_COURSE_PROVIDER_LINK",
            courseName: course.name,
            officialWebsiteUrl: course.website,
            officialPageUrl: source.finalUrl,
            providerUrl: url,
          },
        },
      };
    }
  }
  let facilityPage=false;
  if (redirect && !facts.headings.length && course.address) {
    const next=await readOfficialOutdoorPage(redirect,course.website);
    if (next.finalUrl!==redirect) return;
    page=next;
    facts=inspectPage(page.html,page.finalUrl,course.name);
    facilityPage=!facts.headings.length;
  }
  if (!facilityPage && !facts.headings.length) {
    const paths = new Set(
      facts.links
        .filter((l) => {
          const u = new URL(l.url);
          return (
            u.origin === new URL(page.finalUrl).origin &&
            !u.search &&
            !u.hash &&
            normalize(
              u.pathname
                .split("/")
                .filter(Boolean)
                .at(-1)
                ?.replaceAll("-", " ") ?? "",
            ) === normalize(course.name)
          );
        })
        .map((l) => l.url),
    );
    if (paths.size !== 1) return;
    page = await readOfficialOutdoorPage([...paths][0], course.website);
    if (!county && reviewedCountyPath(page.finalUrl)) return;
    facts = inspectPage(page.html, page.finalUrl, course.name);
  }
  if (!facilityPage && !facts.headings.length) return;
  const links = facts.links.filter(
    (l) =>
      /^https:\/\/golfwithaccess\.com\/course\/[a-z0-9-]+\/reserve-tee-time\?/.test(
        l.url,
      ) && /\bbook\b.*\btee times?\b/i.test(l.label),
  );
  if (new Set(links.map((l) => l.url)).size !== 1) return;
  const landing = new URL(links[0].url);
  const root = landing.origin + landing.pathname;
  const response = await fetchWithProviderTimeout(root, {
    redirect: "error",
    cache: "no-store",
  });
  if (
    !response.ok ||
    !response.headers.get("content-type")?.includes("text/html")
  )
    return;
  const provider=await response.text();
  const metadata = facilityPage ? facilitySheets(provider,landing,course,page.html) :
    exactPublicSheet(provider,course.name,landing);
  if (!metadata) return;
  const sheet = await fetchGolfWithAccessTeeSheet({
    courseId: course.id,
    date,
    players: 2,
    metadata,
  });
  const api = sheet.slots[0]?.evidenceUrl;
  if (!api) return;
  const discovery = buildBrowserDiscovery({
    courseId: course.id,
    courseName: course.name,
    sourceUrl: page.finalUrl,
    officialCourseWebsite: course.website,
    finalUrl: root,
    observedUrls: [links[0].url, api],
    linkCandidates: links,
    officialPage: {
      url: page.finalUrl,
      courseName: course.name,
      linkCandidates: links,
      visibleText: facts.headings.join(" "),
    },
  });
  if (
    discovery.status === "LEARNED" &&
    isGolfWithAccessMetadata(discovery.apiMetadata) &&
    discovery.apiMetadata.courseIds.length === metadata.courseIds.length &&
    discovery.apiMetadata.courseIds.every(id=>metadata.courseIds.includes(id)) &&
    discovery.evidence.courseIdentityCorroboration
  )
    return discovery;
}
