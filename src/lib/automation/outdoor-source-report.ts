import { membersOnlyTeeTimeLabel } from "./browser-discovery";
import { cpsSearchRoot } from "./outdoor-cps-link";
import { unrelatedBookingLink } from "./search-monitoring-discovery";
import { readOfficialOutdoorPage } from "./search-monitoring-discovery";
import { dailyRatesTeeTimes, inspectPublicCalendarPage, inspectTeeInstructions, publicMembershipOverview, readPublicOverviewCalendar, isFacilityOpeningsLink, teeItUpFacilityUrl, teeTimeDestinations, teeTimeInstructions } from "./outdoor-calendar-verification";

export type SourceEvidence = {
  linkCandidates?: { url: string; label: string }[];
  visibleText?: string;
  observedUrls: string[];
  finalUrl?: string;
};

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
// A walk-on facility can still offer reservations. Require the explicit
// no-tee-time instruction too. A public calendar link keeps priority.
function walkOnInstructions(text:string) {
  return /\bwalk[- ]on facility\b/iu.test(text) &&
    /\b(?:no tee times? (?:needed|required)|no need for tee times?)\b/iu.test(text) &&
    !/\b(?:not|no longer) (?:a )?walk[- ]on facility\b/iu.test(text);
}
export function outdoorSourceFacts(evidence:SourceEvidence,courseName="") {
  const text=(evidence.visibleText??"").replace(/\s+/gu," ").trim().toLowerCase();
  return {paused:outdoorBookingPaused(text),publicPlay:/\b(?:public golf (?:course|club)|open to (?:the )?public|public play|visitors? welcome)\b/iu.test(text),
    privateMention:/\b(?:members? only|private golf (?:course|club)|owner\/residents)\b/iu.test(text),
    trainingMention:/\b(?:learning center|youth development|golf academy|practice facility)\b/iu.test(text),
    nineHoles:/\b9[- ]hole\b/u.test(text),eighteenHoles:/\b18[- ]hole\b/u.test(text),
    walkIn:walkOnInstructions(text) || /(?:don't|do not|does not) (?:take|accept) tee times|first come,? first served|walk[- ]ins only/iu.test(text),
    phone:/call.{0,35}tee times?|contact us for tee times/iu.test(text),
    signInLink:(evidence.linkCandidates??[]).some(link=>/\btee times?\b/iu.test(link.label)&&URL.canParse(link.url)&&
      /(?:^|\/)(?:sign[-_]?in|log[-_]?in|account)(?:\/|$)/iu.test(new URL(link.url).pathname)),
    namedCourse:!!courseName&&text.includes(courseName.replace(/\s+/gu," ").trim().toLowerCase())};
}
export type OutdoorSourceFacts=ReturnType<typeof outdoorSourceFacts>;
export function validOutdoorSemanticKey(value:unknown):value is string{
  if(typeof value!=="string"||value.length>4096)return false;
  try{const rows=JSON.parse(value),keys=Object.keys(outdoorSourceFacts({observedUrls:[]}));
    return Array.isArray(rows)&&rows.length<=3&&rows.every(row=>{
      if(typeof row!=="string")return false;const fact=JSON.parse(row);
      return fact&&typeof fact==="object"&&!Array.isArray(fact)&&Object.keys(fact).length===keys.length&&
        keys.every(key=>typeof fact[key]==="boolean");
    });
  }catch{return false;}
}
export function outdoorSemanticObservation(facts:readonly OutdoorSourceFacts[],prior:{semanticKey?:string;changedAt?:string|null}|undefined,
  checked:string,baseChangedAt:string|null=null){
  const semanticKey=JSON.stringify([...new Set(facts.map(value=>JSON.stringify(value)))].sort());
  const changed=validOutdoorSemanticKey(prior?.semanticKey)&&prior!.semanticKey!==semanticKey;
  const previous=Date.parse(baseChangedAt??"");
  return {semanticKey,changedAt:changed?checked:Number.isFinite(previous)&&previous<=Date.parse(checked)?baseChangedAt:null};
}
export function outdoorSourceReportDue(row:{navigationVersion?:number;semanticVersion?:number;semanticKey?:string;checked?:string}|undefined,now=Date.now()){
  const checked=Date.parse(row?.checked??"");
  return row?.navigationVersion!==2||row?.semanticVersion!==1||!validOutdoorSemanticKey(row?.semanticKey)||!Number.isFinite(checked)||checked>now||now-checked>=86400000;
}

// Research hints from the public collector only. No inferred links, navigation,
// provider configuration, promotion or customer-facing data.
function publicSourceHost(url: URL) {
  return /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i.test(url.hostname) &&
    !/(?:^|\.)(?:localhost|local|localdomain|internal)$/i.test(url.hostname);
}

// Admit only encoded spaces, never encoded syntax. Inspect the original path
// before URL parsing can erase dot segments or reinterpret backslashes.
function publicSourcePath(value: string, url: URL) {
  if (value.length > 2048 || /[\\\s\x00-\x1f\x7f]/u.test(value)) return null;
  const raw = /^https?:\/\/[^/?#]+([^?#]*)/i.exec(value)?.[1] || "/";
  if (raw.length > 512 || /%(?!20)/i.test(raw) || raw.includes("//")) return null;
  const path = raw.replace(/%20/gi, " ");
  if (!/^\/[a-z0-9 /_.-]*$/i.test(path) || path.split("/").some(segment => /^\.{1,2}$/.test(segment.trim())) ||
      url.pathname.replace(/%20/gi, " ") !== path) return null;
  return path;
}

export function outdoorSourceHints(evidence: SourceEvidence) {
  const candidates = new Map<string, number>();
  let account = false;
  const links = [
    ...(evidence.linkCandidates ?? []),
    ...evidence.observedUrls.map((url) => ({ url, label: "" })),
  ];
  const excluded = new Set(
    links
      .filter(
        (x) =>
          membersOnlyTeeTimeLabel(x.label) ||
          /\b(?:member[s]? only|indoor|simulator|lessons?|outings?|tournaments?|cancel|waitlist|leagues?|gift cards?)\b/i.test(
            x.label,
          ),
      )
      .map((x) => x.url),
  );
  for (const link of links) {
    if (
      membersOnlyTeeTimeLabel(link.label) ||
      /\b(?:member[s]? only|indoor|simulator|lessons?|outings?|tournaments?|cancel|waitlist|leagues?|gift cards?)\b/i.test(link.label) ||
      (excluded.has(link.url) && !link.label) ||
      !URL.canParse(link.url) ||
      unrelatedBookingLink(link)
    )
      continue;
    const u = new URL(link.url);
    const publicPath = publicSourcePath(link.url, u);
    // An explicitly linked booking calendar is distinct from a waitlist.
    // Discard an old day embedded in the website's button.
    if (/^https:\/\/booking\.noteefy\.app\/e\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}(?:\?date=\d{4}-\d{2}-\d{2})?$/.test(link.url) &&
        /^book (?:a )?tee times?$/i.test(link.label.trim())) {
      candidates.set(u.origin + u.pathname, 3);
      continue;
    }
    if (
      !/^https?:$/.test(u.protocol) ||
      u.username ||
      u.password ||
      u.port ||
      !publicSourceHost(u) ||
      /(?:^|\.)(?:facebook|instagram|youtube|google|noteefy|uschedule)\./i.test(
        u.hostname,
      ) ||
      publicPath === null ||
      /[a-z0-9_-]{48,}|\.(?:pdf|png|jpg|css|js|svg|gif|ico|webp|woff2?|json|xml|webmanifest|map)$/i.test(
        u.pathname,
      )
    )
      continue;
    const description = (link.label + " " + publicPath).replace(/[-_]/g, " ");
    const tee = /\btee\s*times?\b/i.test(description);
    if (
      /\b(?:sign[ -]?in|log[ -]?in|account|checkout|cart|pay|purchase|cancel|members?|admin|password|token|register|simulator|lesson|outings?|events?|tournaments?|leagues?|polic(?:y|ies)|waitlist|gift cards?)\b/i.test(
        description + " " + u.hash,
      )
    ) {
      if (tee && /sign[ -]?in|log[ -]?in/i.test(description + u.hash))
        account = true;
      continue;
    }
    const webTrac =
      u.hostname.endsWith(".myvscloud.com") &&
      /^\/webtrac\/web\/search\.html$/i.test(u.pathname) &&
      u.searchParams.get("module")?.toUpperCase() === "GR";
    const frame =
      u.hostname === "bookateetime.teequest.com" &&
      /^\/course\/[1-9]\d{0,8}\/?$/.test(u.pathname);
    const webTimes = u.origin === "https://book.cgsteetimes.com" &&
      u.pathname === "/asp/default.asp" && /^\?[a-z]{2,6}$/i.test(u.search) &&
      /^book a tee time$/i.test(link.label.trim());
    const provider =
      webTimes ||
      frame ||
      webTrac ||
      teeItUpFacilityUrl.test(link.url) ||
      /(?:\.cps\.golf|\.teesnap\.net|\.quick18\.com|\.book\.teeitup\.golf)$/.test(
        u.hostname,
      ) ||
      (u.hostname === "foreupsoftware.com" &&
        /^\/index\.php\/booking\/\d+/.test(u.pathname));
    // An unlabeled asset request can also contain "tee time" in its path.
    // Only retain unlinked observations for recognized booking providers.
    if (!provider && !evidence.linkCandidates?.some(x => x.url === link.url)) continue;
    if (!tee && !provider && !/\/publicteetime\//i.test(u.pathname)) continue;
    if (u.hash && !/^#\/?teetimes$/i.test(u.hash)) continue;
    if (
      !webTimes && !(u.search && /^book (?:a )?tee times?$/i.test(link.label.trim()) &&
        !excluded.has(link.url) && cpsSearchRoot(link.url)) && [...u.searchParams].some(
        ([k, v]) =>
          !/^utm_(?:source|medium|campaign|content)$/i.test(k) &&
          !(/^[a-z0-9-]+\.book\.teeitup\.(?:golf|com)$/.test(u.hostname) &&
            u.pathname==="/" && /^\?course=[1-9]\d{0,8}$/.test(u.search)) &&
          !(webTrac && ((/^numberofplayers$/i.test(k) && /^[1-4]$/.test(v)) ||
            (/^numberofholes$/i.test(k) && /^(9|18)$/.test(v)))) &&
          !(
            webTrac &&
            /^(?:module|display|secondarycode)$/.test(k) &&
            /^[\w-]{1,24}$/.test(v)
          ) &&
          !(
            u.hostname === "golfwithaccess.com" &&
            k === "filterFacilities" &&
            /^[\w-]{1,75}$/.test(v)
          ),
      )
    )
      continue;
    for (const key of [...u.searchParams.keys()])
      if (/^utm_/i.test(key)) u.searchParams.delete(key);
    const score = provider ? 3 : /book|reserve/i.test(link.label) ? 2 : 1;
    candidates.set(u.href, Math.max(candidates.get(u.href) ?? 0, score));
  }
  const urls = [...candidates]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 4)
    .map(([url]) => url);
  const text = evidence.visibleText ?? "";
  const paused = outdoorBookingPaused(text);
  const reason = paused
    ? "RESERVATIONS_PAUSED"
    : urls.length
    ? "CHECK_COURSE_IDENTITY"
    : account
      ? "SIGN_IN_LINK"
      : walkOnInstructions(text.replace(/\s+/gu," ")) ||
        /(?:don't|do not|does not) (?:take|accept) tee times|first come,? first served/i.test(text)
        ? "CHECK_WALK_IN"
        : /call.{0,35}tee times?|contact us for tee times/i.test(text)
          ? "CHECK_PHONE"
          : "NEEDS_RENDERED_REVIEW";
  return { reason, urls };
}

// Research only: follow at most two explicitly linked official navigation
// pages. Provider links are returned as leads, never fetched or assigned here.
export async function followOutdoorSourceHints(
  website: string,
  courseName: string,
  initial: SourceEvidence,
  read: (url: string, website: string) => Promise<{ html: string; finalUrl: string }> = readOfficialOutdoorPage,
  observe?: (evidence:SourceEvidence)=>void,
) {
  observe?.(initial);
  const first = outdoorSourceHints(initial);
  if (!URL.canParse(website) || !URL.canParse(initial.finalUrl ?? website)) return first;
  const home = new URL(website);
  const root = new URL(initial.finalUrl ?? website);
  // The collector can combine the menu, its instructions and a facility
  // into one result ending at the provider. Re-read only the exact official
  // instructions. The combined result cannot prove a visible booking link.
  const facility=first.urls.find(url=>teeItUpFacilityUrl.test(url));
  const destinations=teeTimeDestinations(initial.linkCandidates??[]);
  const instruction=teeTimeInstructions(home)?home.href:destinations.find(url=>URL.canParse(url) && teeTimeInstructions(new URL(url)));
  if(facility && instruction) {
    const unknown={reason:"NEEDS_RENDERED_REVIEW",urls:[]};
    const detail=new URL(instruction);
    if(!publicSourceHost(home) || home.port || home.username || home.password || home.origin!==detail.origin ||
        publicSourcePath(website,home)===null || ![home.href,instruction,facility].includes(root.href) ||
        (instruction!==home.href && !initial.observedUrls.includes(instruction)) ||
        [...destinations,...first.urls].some(url=>url!==instruction && url!==facility))return unknown;
    const page=await read(instruction,home.href).catch(()=>null);
    if(!page || page.finalUrl!==instruction)return unknown;
    const facts=inspectTeeInstructions(page.html,instruction,courseName);
    if(facts.ambiguous || !facts.headings.length)return unknown;
    const evidence={finalUrl:instruction,linkCandidates:facts.links,observedUrls:facts.frames,visibleText:facts.text};
    observe?.(evidence);
    const current=outdoorSourceHints(evidence);
    if(current.reason==="RESERVATIONS_PAUSED")return {reason:current.reason,urls:[]};
    return current.urls.length===1 && current.urls[0]===facility?current:unknown;
  }
  if (!publicSourceHost(home) || !publicSourceHost(root) || home.username || home.password || home.port ||
      root.username || root.password || root.port || publicSourcePath(website, home) === null ||
      publicSourcePath(initial.finalUrl ?? website, root) === null ||
      root.hostname.replace(/^www\./, "") !== home.hostname.replace(/^www\./, "")) return first;
  const safe = (url: string) => {
    if (!URL.canParse(url)) return false;
    const u = new URL(url);
    const path = publicSourcePath(url, u);
    return u.protocol === "https:" && u.origin === root.origin &&
      publicSourceHost(u) && !u.username && !u.password && !u.port && !u.search && !u.hash && path !== null &&
      !/account|sign[ _-]?in|log[ _-]?in|checkout|cart|payment|purchase|cancel|delete|register|members?|\.\./i.test(path) &&
      !/\.(?:pdf|json|xml|js|css|png|jpe?g|svg)$/i.test(u.pathname);
  };
  const visited = new Set([root.href]);
  // The contact number can outlast a change to online reservations. Use the
  // same two-page public path as confirmation, without following the provider.
  if(first.reason==="CHECK_PHONE" && root.hostname===home.hostname && root.pathname==="/") {
    const facts=outdoorSourceFacts(initial,courseName);
    if(facts.namedCourse && !facts.privateMention && !facts.signInLink && !facts.paused) {
      const child=await readPublicOverviewCalendar(root,{text:initial.visibleText??"",links:initial.linkCandidates??[]},
        courseName,read).catch(()=>null);
      if(child) {
        const page=inspectTeeInstructions(child.html,child.finalUrl,courseName,"membership");
        const evidence={linkCandidates:page.links,observedUrls:page.frames,visibleText:page.text,finalUrl:child.finalUrl};
        const candidate=outdoorSourceHints(evidence);
        if(candidate.reason==="CHECK_COURSE_IDENTITY" && candidate.urls.length===1 &&
            candidate.urls[0].startsWith("https://") && new URL(candidate.urls[0]).origin!==root.origin) {
          observe?.(evidence);
          return candidate;
        }
      }
    }
  }
  const retainLead=(hints:ReturnType<typeof outdoorSourceHints>, text:string|undefined)=>{
    const phone=outdoorSourceHints({observedUrls:[],visibleText:text});
    if(phone.reason==="CHECK_PHONE" && hints.reason==="CHECK_COURSE_IDENTITY" && hints.urls.length===1 &&
      new URL(hints.urls[0]).origin===root.origin) return phone;
    return hints.reason==="RESERVATIONS_PAUSED"&&hints.urls.length===1&&
      new URL(hints.urls[0]).protocol==="https:"&&new URL(hints.urls[0]).origin!==root.origin?
      {...hints,reason:"CHECK_COURSE_IDENTITY"}:hints;
  };
  let evidence = initial;
  let result = retainLead(first,initial.visibleText);
  let viaOverview=false;
  for (let depth = 0; depth < 2; depth++) {
    const navigation = [...new Set((evidence.linkCandidates ?? [])
      .filter(link => /^(?:(?:book|reserve|find|view|available|online) (?:a |your )?)?tee times?$|^golf reservations$/i.test(link.label.trim()) ||
        dailyRatesTeeTimes.test(link.label.trim()) || isFacilityOpeningsLink(link))
      // Phone and account destinations are not competing public calendars.
      // Keep unknown/unsafe alternatives ambiguous; never fetch these routes.
      .filter(link => {
        if (/^tel:/i.test(link.url)) return false;
        if (!URL.canParse(link.url)) return true;
        const u = new URL(link.url);
        return !(u.protocol === "https:" && !u.username && !u.password && !u.port &&
          /(?:^|\/)(?:sign[-_]?in|log[-_]?in|account)(?:\/|$)/i.test(u.pathname));
      })
      .map(link => link.url))];
    // A directory with competing courses or public/private choices needs
    // course-specific evidence rather than selecting the first link.
    if (navigation.length > 1) return { reason: "NEEDS_RENDERED_REVIEW", urls: [] };
    // Pass a newly advertised public calendar into the regular source
    // report. The overview consumes the first of the same two reads.
    // A saved HTTP homepage can upgrade to HTTPS on the exact same host.
    const overview=depth===0 && !navigation.length && result.reason==="NEEDS_RENDERED_REVIEW" &&
      !result.urls.length && root.hostname===home.hostname && root.pathname==="/" && !root.search && !root.hash
      ? publicMembershipOverview(root,initial.linkCandidates??[]) : undefined;
    if(overview) {navigation.push(overview);viaOverview=true;}
    if (navigation.length !== 1 || (!overview && !safe(navigation[0])) || visited.has(navigation[0])) return result;
    if (evidence.linkCandidates?.some(link => link.url === navigation[0] && dailyRatesTeeTimes.test(link.label.trim())) &&
        !/\/(?:daily-rates-and-)?tee-times\/?$/.test(new URL(navigation[0]).pathname)) return result;
    visited.add(navigation[0]);
    let page;
    try { page = await read(navigation[0], root.href); }
    catch { return viaOverview?first:result; }
    if (overview ? page.finalUrl!==overview :
        !safe(page.finalUrl) || (visited.has(page.finalUrl) && page.finalUrl !== navigation[0])) return viaOverview?first:result;
    visited.add(page.finalUrl);
    const instructions=teeTimeInstructions(new URL(navigation[0])) || teeTimeInstructions(new URL(page.finalUrl))
      ? inspectTeeInstructions(page.html,page.finalUrl,courseName) : null;
    if(instructions && (page.finalUrl!==navigation[0] || instructions.ambiguous))
      return {reason:"NEEDS_RENDERED_REVIEW",urls:[]};
    const facts = instructions??inspectPublicCalendarPage(page.html,page.finalUrl,courseName,
      {linkedFrom:page.finalUrl===navigation[0]?root:undefined});
    if(!facts)return {reason:"NEEDS_RENDERED_REVIEW",urls:[]};
    evidence = { linkCandidates: facts.links, observedUrls: facts.frames, visibleText: facts.text, finalUrl: page.finalUrl };
    observe?.(evidence);
    const next = outdoorSourceHints(evidence);
    if(instructions && next.reason==="RESERVATIONS_PAUSED")return {reason:next.reason,urls:[]};
    if(instructions && !instructions.headings.length && next.urls.some(url=>new URL(url).origin!==root.origin))
      return {reason:"NEEDS_RENDERED_REVIEW",urls:[]};
    if (next.urls.length > 1 || viaOverview && teeTimeDestinations(facts.links).length>1)
      return { reason: "NEEDS_RENDERED_REVIEW", urls: [] };
    result = retainLead(next,evidence.visibleText);
    if(viaOverview) {
      if(result.reason!=="CHECK_COURSE_IDENTITY" || result.urls.length!==1) return first;
      const lead=new URL(result.urls[0]);
      if(lead.protocol!=="https:")return first;
      if(lead.origin!==root.origin)return result;
      // Do not publish an unverified member route as a calendar candidate.
      if(depth===1 || !safe(lead.href))return first;
      result=first;
    }
  }
  return result;
}
