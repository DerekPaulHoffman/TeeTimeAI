import { parse, type DefaultTreeAdapterMap } from "parse5";
import { parsePublicUSBusinessAddress } from "@/lib/course-discovery/public-us-business-address";
import { getLocalReaderCourseKey, isDynamicCpsCourseKey } from "@/lib/local-reader/course-key";
import { inspectTeeInstructions } from "./outdoor-calendar-verification";

type Course = { name: string; website: string | null; address: string | null; detectedBookingUrl: string | null };
const fullDay = "?TeeOffTimeMin=0&TeeOffTimeMax=23.999722222222225";
const searchSuffixes = ["", fullDay, "?TeeOffTimeMin=0&TeeOffTimeMax=23"];

// Compare the original text. Do not silently drop extra filters or normalize
// credentials, ports, redirects or path traversal into a trusted calendar.
export function cpsSearchRoot(url: string) {
  const key = getLocalReaderCourseKey(url);
  if (!key || !isDynamicCpsCourseKey(key)) return null;
  const root = "https://" + key.slice(4) + "/";
  return searchSuffixes.some(suffix => url === root + "onlineresweb/search-teetime" + suffix) ? root : null;
}
const booking = /^(?:(?:book|reserve|view|find|public|online) )?(?:(?:a|your) )?tee times?$/iu;
const competing = /\btee[- ]?times?\b|^(?:book now|book online|golf reservations?|reserve now|check openings)$/iu;
const restricted = /\b(?:members?[- ]only|residents?[- ]only|private (?:golf|course|club|tee|booking)|(?:members?|residents?) (?:tee times?|booking|reservations?)|(?:sign[- ]?in|log[- ]?in|membership|account) (?:required|to (?:book|reserve)))\b/iu;
const clean = (s: string) => s.toLowerCase().replace(/\s+/gu, " ").trim();
const stem = (s: string) => /^(.+) golf (?:club|course)$/u.exec(clean(s))?.[1];
const postal = (s: string) => clean(s.replace(/[.,]/gu, " "));
function showsPostalAddress(text: string, address: string) {
  const visible = " " + postal(text) + " ";
  const expected = clean(address.replace(/,\s*(?:USA?|United States(?: of America)?)$/iu, ""));
  const includes = (value: string) => visible.includes(" " + postal(value) + " ");
  if (includes(expected)) return true;
  // Only vary the suffix before the first comma. Road can also be part of a street or city name.
  const alternate = expected.replace(/^(\d{1,7}[a-z]? [^,]+ )(rd|road)\.?(?= ?,)/u,
    (_, street: string, suffix: string) => street + (suffix === "rd" ? "road" : "rd"));
  return alternate !== expected && includes(alternate);
}
// An explicit closure can veto this handoff. Empty dates and references
// to a closed shop or range cannot establish a course closure.
const closed = /\b(?:(?:golf (?:course|club)|course) (?:is |has )?(?:currently |now )?(?:closed|shut) (?:for (?:the )?(?:winter|season|renovations?)|until)|tee (?:times|time reservations) (?:are )?(?:suspended|paused))\b/iu;

// Check the original attributes too. A URL constructor can silently remove
// a port, embedded whitespace or path traversal before a comparison.
function calendarMarkup(html: string, site: string, root: string, name: string) {
  const search = root + "onlineresweb/search-teetime";
  const allowed = new Set([root, ...searchSuffixes.map(suffix => search + suffix)]);
  const links = new Set<string>();
  const primary: string[] = [], secondary: string[] = [];
  let ambiguous = false;
  function visit(node: DefaultTreeAdapterMap["node"], depth: number): string {
    if (depth > 100) { ambiguous = true; return ""; }
    if ("value" in node) return node.value;
    if (!("childNodes" in node) || ("tagName" in node &&
        ["script","style","template","noscript","svg"].includes(node.tagName))) return "";
    const text = node.childNodes.map(child => visit(child, depth + 1)).join(" ").replace(/\s+/gu, " ").trim();
    if (!("tagName" in node)) return text;
    if (node.tagName === "h1" && text) primary.push(text);
    if (node.tagName === "h2" && text) secondary.push(text);
    const attr = (key: string) => node.attrs.find(a => a.name === key)?.value;
    if (node.tagName === "meta" && attr("http-equiv")?.toLowerCase() === "refresh") ambiguous = true;
    if (!["a","iframe","form"].includes(node.tagName)) return text;
    const raw = attr(node.tagName === "a" ? "href" : node.tagName === "form" ? "action" : "src");
    // Only the exact saved HTTPS origin may omit its root slash.
    const href = raw === root.slice(0, -1) ? root : raw;
    const url = href && URL.canParse(href, site) ? new URL(href, site) : null;
    const portal = url && /\.cps\.golf$/iu.test(url.hostname) && /^\/(?:onlineresweb(?:\/|$)|$)/iu.test(url.pathname);
    if (!portal && !(node.tagName === "a" && competing.test(text))) return text;
    if (node.tagName !== "a" || !booking.test(text) || !href || !allowed.has(href) ||
        node.attrs.some(a => a.name === "download" || a.name.startsWith("on") ||
          (["aria-label","title"].includes(a.name) && /\b(?:members?|private|residents?|login|sign[- ]?in|account)\b/iu.test(a.value))))
      ambiguous = true;
    else links.add(href);
    return text;
  }
  visit(parse(html), 0);
  const heading = primary.length ? primary[0] : secondary.find(h => stem(h) === stem(name));
  if (ambiguous || links.size !== 1 || !heading || primary.length > 1 || stem(heading) !== stem(name) ||
      secondary.some(h => stem(h) && stem(h) !== stem(name))) return null;
  return { heading, destination: [...links][0] };
}

// This confirms only which public calendar the named course advertises.
// The dated reader results must establish identity and coverage separately.
export function confirmedCpsLink(c: Course, page: {html: string; finalUrl: string}, expectedUrl?: string): boolean {
  const {website, address, detectedBookingUrl: root} = c;
  const key = getLocalReaderCourseKey(root);
  if (!root || !key || !isDynamicCpsCourseKey(key) || root !== "https://" + key.slice(4) + "/" ||
      !website || page.finalUrl !== website || !URL.canParse(website) || page.html.length > 2_000_000 ||
      !stem(c.name) || !address || !parsePublicUSBusinessAddress(address)) return false;
  const site = new URL(website);
  if (site.href !== website || site.protocol !== "https:" || site.username || site.password || site.port ||
      !/^(?:[a-z0-9-]+\.)+[a-z]{2,63}$/u.test(site.hostname) || /(?:^|\.)(?:cps\.golf|local|internal)$/u.test(site.hostname) ||
      !/^\/(?:[\w-]+\/)*[\w-]*(?:\.html?)?$/u.test(site.pathname) || /[?#]/u.test(website) ||
      /(?:^|[./_-])(?:members?|private|login|sign[-_]?in|account|checkout|session|token)(?:[./_-]|$)/iu.test(website)) return false;
  const source = calendarMarkup(page.html, website, root, c.name);
  if (!source || (expectedUrl !== undefined && source.destination !== expectedUrl)) return false;
  // inspectTeeInstructions compares visible, enabled markup with inspectPage's
  // complete destination list. Hidden markup can veto a link but cannot prove it.
  const facts = inspectTeeInstructions(page.html, website, source.heading);
  return !facts.ambiguous && facts.headings.includes(source.heading) &&
    !restricted.test(facts.text) && !closed.test(facts.text) &&
    showsPostalAddress(facts.text, address) &&
    facts.links.some(l => l.url === source.destination && booking.test(l.label));
}

// A missing source needs a single advertised search page. The verifier
// separately checks the exact URL against the current scheduled review.
export function discoveredCpsCalendar(c: Course, page: {html: string; finalUrl: string}) {
  if (c.detectedBookingUrl !== null || page.finalUrl !== c.website || page.html.length > 2_000_000) return null;
  const links = inspectTeeInstructions(page.html, page.finalUrl, c.name).links;
  const urls = new Set(links.filter(l => booking.test(l.label) && cpsSearchRoot(l.url)).map(l => l.url));
  if (urls.size !== 1) return null;
  const cpsUrl = [...urls][0], url = cpsSearchRoot(cpsUrl);
  return url && confirmedCpsLink({...c, detectedBookingUrl: url}, page, cpsUrl)
    ? {url, cpsUrl, family: "CPS" as const} : null;
}
