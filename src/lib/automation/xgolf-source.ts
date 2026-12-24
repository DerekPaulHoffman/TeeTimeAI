import { createHash } from "node:crypto";
import { parse, type DefaultTreeAdapterMap } from "parse5";
import { readNativeOfficialIdentityPage } from "@/lib/course-discovery/native-official-page-reader";
import { isFreshNativeOfficialIdentityPage, getNativeOfficialIdentityPageDiagnostic, getNativePageObservationDiagnostic } from "@/lib/course-discovery/native-official-page-attestation";
import { teeItUpCompleteStreetAddress } from "@/lib/course-discovery/teeitup-official-booking-source";
import { normalizePublicCoursePhone } from "@/lib/course-discovery/teeitup-postal-conflict-proof";
import { deriveCourseTrustedContext } from "@/lib/course-discovery/trusted-context";
import { runWithProviderRequestLease } from "./provider-request-lease";

type Offering = { bookingUrl: string; course: { name: string; address: string | null; phone: string | null; website: string | null; timeZone: string } };
type Node = DefaultTreeAdapterMap["node"];
const clean = (value: string) => value.normalize("NFKC").replace(/\s+/gu, " ").trim();
const nameKey = (value: string) => clean(value).toLowerCase();
const fail = (): never => { throw Error("XGOLF_OFFICIAL_SOURCE_UNVERIFIED"); };

function address(value: string, retained = false) {
  if (value.length > 1024 || /[\u0000-\u001f\u007f]/u.test(value)) return;
  const parts = clean(value).split(/\s*,\s*/u);
  if (retained) {
    const suite = /^(\d{1,7} .+ (?:st(?:reet)?|rd|road|ave(?:nue)?|blvd|boulevard|dr(?:ive)?|ln|lane|ct|court|way|pkwy|parkway)\.?) ([a-z])$/iu.exec(parts[0]);
    if (suite) parts[0] = `${suite[1]} Suite ${suite[2]}`;
  } else if (parts.at(-1) === "Map & Directions") parts.pop();
  if (/^(?:Suite|Ste)\.? [a-z]$/iu.test(parts[1] ?? "")) parts[0] += " " + parts.splice(1, 1)[0];
  return teeItUpCompleteStreetAddress(parts.join(", "));
}

function source(o: Offering) {
  try {
    const match = /^X-Golf ([A-Za-z][A-Za-z0-9]*(?: [A-Za-z0-9]+)*)$/u.exec(o.course.name);
    if (!match || !o.course.website || o.bookingUrl !== o.course.website || !o.course.address ||
        !address(o.course.address, true) || !normalizePublicCoursePhone(o.course.phone)) return;
    const slug = match[1].toLowerCase().replace(/ /gu, "-");
    if (slug.length > 60) return;
    const website = new URL(o.course.website);
    if (!["http:", "https:"].includes(website.protocol) || website.username || website.password || website.port ||
        website.pathname !== "/" || website.search || website.hash ||
        ![`xgolf${slug}.com`, `www.xgolf${slug}.com`].includes(website.hostname)) return;
    new Intl.DateTimeFormat("en-US", { timeZone: o.course.timeZone });
    return { officialUrl: `https://playxgolf.com/locations/${slug}/`, entryUrl: `https://indoorgolf${slug}.as.me/` };
  } catch { return; }
}
export function isXGolfSource(o: Offering): boolean { return Boolean(source(o)); }

export async function verifyXGolfSource(o: Offering): Promise<{ officialUrl: string; entryUrl: string; observedAt: string; witness: string }> {
  const binding = source(o);
  if (!binding) return fail();
  const { officialUrl, entryUrl } = binding, started = Date.now(), deadline = new Date(started + 30_000);
  const page = await readNativeOfficialIdentityPage({ venueName: o.course.name, venueAddress: o.course.address!,
    officialUrl, bookingUrl: entryUrl, timeZone: o.course.timeZone, providerFamily: "ACUITY" } as Parameters<typeof readNativeOfficialIdentityPage>[0],
  officialUrl, deadline, { requestLease: runWithProviderRequestLease, trustedContext: deriveCourseTrustedContext(o.course) });
  const native = getNativeOfficialIdentityPageDiagnostic(page, officialUrl);
  const observation = getNativePageObservationDiagnostic(page, officialUrl);
  if (page.url !== officialUrl || !isFreshNativeOfficialIdentityPage(page, officialUrl) || !native.cleanupSettled || !native.cleanupSucceeded ||
      !observation.attestedAt || Date.parse(observation.attestedAt) < started || Date.parse(observation.attestedAt) > Date.now() ||
      Date.now() >= deadline.getTime() || !page.visibleEvidence || Buffer.byteLength(page.html) > 2_000_000) return fail();
  const canonical = address(o.course.address!, true)!, phone = normalizePublicCoursePhone(o.course.phone)!;
  const sameAddress = (value: string) => JSON.stringify(address(value)) === JSON.stringify(canonical);
  const exactNames = (values: string[]) => values.some(value => nameKey(value) === nameKey(o.course.name)) &&
    !values.some(value => /^x-golf /iu.test(clean(value)) && nameKey(value) !== nameKey(o.course.name));
  const visible = page.visibleEvidence, frames = visible.delegatedFrameSources;
  // Decorative maps/media do not identify the rental provider. Every Acuity
  // frame still counts, including hidden or foreign-tenant frames.
  const providerFrame = (value: string) => {
    try { const host = new URL(value).hostname; return host === "as.me" || host.endsWith(".as.me"); }
    catch { return false; }
  };
  const mediaFrame = (value: string) => {
    // The observed empty frames carry no external destination. srcdoc and
    // form ancestry are still rejected separately on both evidence surfaces.
    if (value === "about:blank") return true;
    try {
      const url = new URL(value);
      if (url.protocol !== "https:" || url.username || url.password || url.port || url.hash) return false;
      if (["www.youtube.com", "www.youtube-nocookie.com"].includes(url.hostname))
        return /^\/embed\/[A-Za-z0-9_-]{3,80}$/u.test(url.pathname) &&
          (!url.search || /^\?si=[a-zA-Z0-9_-]{1,100}$/u.test(url.search));
      if (url.hostname === "player.vimeo.com") return /^\/video\/[1-9]\d{0,11}$/u.test(url.pathname) && !url.search;
      return url.hostname === "www.google.com" && url.pathname === "/maps/embed" &&
        [...url.searchParams.keys()].every(key => key === "pb") && url.searchParams.size <= 1;
    } catch { return false; }
  };
  // The venue can embed a hidden contact-form badge alongside its public
  // calendar. Never navigate it, interact with it or accept a visible challenge.
  const hiddenBadge=(src:string,visible:boolean)=>!visible &&
    /^https:\/\/www\.google\.com\/recaptcha\/api2\/anchor\?/.test(src);
  const providerFrames = frames?.rows.filter(row => providerFrame(row.src));
  if (!exactNames(visible.headings) || !visible.addressTexts.some(sameAddress) || visible.phoneTextsOmitted === true ||
      !visible.phoneTexts?.some(value => normalizePublicCoursePhone(value) === phone) ||
      !frames || frames.omitted !== false || !providerFrames || providerFrames.length !== 1 || providerFrames[0].src !== entryUrl ||
      !providerFrames[0].visible || providerFrames[0].srcdoc || providerFrames[0].inForm ||
      frames.rows.some(row => !providerFrame(row.src) && ((!mediaFrame(row.src) && !hiddenBadge(row.src,row.visible)) || row.srcdoc || row.inForm))) return fail();
  const headings: string[] = [], addresses: string[] = [], phones: string[] = [], providers: string[] = [];
  let count = 0;
  const blocked = (node: DefaultTreeAdapterMap["element"]) => ["script", "style", "template", "noscript", "form"].includes(node.tagName) ||
    node.attrs.some(row => ["hidden", "inert"].includes(row.name) || row.name === "aria-hidden" && row.value === "true" ||
      row.name === "style" && /display\s*:\s*none|visibility\s*:\s*hidden/iu.test(row.value));
  const text = (node: Node): string => "tagName" in node && blocked(node) ? "" : "value" in node ? node.value : "childNodes" in node
    ? node.childNodes.map(child => "tagName" in child && child.tagName === "br" ? ", " : text(child)).join(" ") : "";
  const visit = (node: Node, depth = 0, excluded = false) => {
    if (++count > 20_000 || depth > 64) return fail();
    if ("tagName" in node) {
      const attr = (key: string) => node.attrs.find(row => row.name === key)?.value;
      excluded ||= blocked(node);
      if (node.tagName === "iframe") {
        try { if (providerFrame(attr("src") ?? ""))
          providers.push(!excluded && attr("srcdoc") === undefined ? attr("src")! : "INVALID");
        else {
          const src=attr("src")??"";
          if ((!mediaFrame(src) && !frames.rows.some(row=>row.src===src && hiddenBadge(src,row.visible))) ||
              attr("srcdoc") !== undefined || excluded && src!=="about:blank" && !frames.rows.some(row=>row.src===src && hiddenBadge(src,row.visible)))
            providers.push("INVALID");
        }
        } catch { return fail(); }
      }
      if (!excluded && ["h1", "h2", "p", "address", "li", "div", "a"].includes(node.tagName)) {
        const value = clean(text(node));
        if (/^h[12]$/u.test(node.tagName)) headings.push(value);
        if (["p", "address", "li", "div"].includes(node.tagName) && value.length <= 1024) addresses.push(value);
        if (node.tagName === "a" && attr("href")?.startsWith("tel:") &&
            normalizePublicCoursePhone(attr("href")!.slice(4)) === phone && normalizePublicCoursePhone(value) === phone) phones.push(phone);
      }
    }
    if ("childNodes" in node) for (const child of node.childNodes) visit(child, depth + 1, excluded);
  };
  visit(parse(page.html));
  if (!exactNames(headings) || !addresses.some(sameAddress) || !phones.length || providers.length !== 1 || providers[0] !== entryUrl ||
      !isFreshNativeOfficialIdentityPage(page, officialUrl)) return fail();
  return { officialUrl, entryUrl, observedAt: observation.attestedAt,
    witness: createHash("sha256").update(JSON.stringify({ officialUrl, entryUrl, name: o.course.name, address: canonical, phone,
      observedAt: observation.attestedAt, markup: createHash("sha256").update(page.html).digest("hex") })).digest("hex") };
}
