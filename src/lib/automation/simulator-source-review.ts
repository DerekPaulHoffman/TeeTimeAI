import { createHash } from "node:crypto";
import { isIP } from "node:net";
import { inspectPage } from "./outdoor-calendar-verification";
import { readOfficialOutdoorPage } from "./search-monitoring-discovery";

type Source = { name: string; website: string | null; bookingUrl: string | null };
type Report = { reason: string; urls: string[]; fingerprint: string };
const simulator = /\b(?:simulators?|indoor golf|golf bays?|bay rentals?)\b/i;
const booking = /\b(?:book(?:ing)?|reservations?|rentals?|availability|calendar|schedule)\b/i;
const unsafe = /(?:^|[\W_])(?:accounts?|sign[-_]?in|log[-_]?in|checkout|cart|payments?|purchase|orders?|confirm(?:ation)?|cancel|delete|register|session|token|secret|auth|callback|api|graphql)(?:$|[\W_])/i;
const trackers = /^(?:utm_[a-z0-9_]+|fbclid|gclid|dclid|msclkid|_ga|mc_cid|mc_eid)$/i;
const normalize = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

function publicUrl(value: string | null): URL | null {
  if (!value || value.length > 2000 || /[\x00-\x20\\#]/.test(value)) return null;
  try {
    const url = new URL(value);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.port || url.hash ||
        isIP(url.hostname.replace(/^\[|\]$/g, "")) || !url.hostname.includes(".") ||
        /(?:^|\.)(?:localhost|local|internal|test|invalid)$/i.test(url.hostname) ||
        !/^\/[a-z0-9/_.-]*$/i.test(url.pathname) || unsafe.test(url.pathname) ||
        /\.(?:pdf|json|xml|js|css|png|jpe?g|svg|zip)$/i.test(url.pathname)) return null;
    for (const key of [...url.searchParams.keys()]) {
      if (!trackers.test(key)) return null;
      url.searchParams.delete(key);
    }
    url.protocol = "https:";
    return url;
  } catch { return null; }
}

/** Diagnostic leads only. No provider fetch, source binding, availability
 * claim or durable mutation. Only the known official host may be read. */
export async function inspectSimulatorSource(source: Source): Promise<Report> {
  const home = publicUrl(source.website);
  const prior = publicUrl(source.bookingUrl)?.href ?? null;
  const evidence: { page: string; identity: boolean; simulator: boolean; phone: boolean; signIn: boolean; urls: string[] }[] = [];
  const finish = (reason: string, urls: string[] = []): Report => {
    urls = [...new Set(urls)].sort().slice(0, 4);
    return { reason, urls, fingerprint: createHash("sha256").update(JSON.stringify({ version: 1,
      name: normalize(source.name), home: home?.href ?? null, prior, reason, urls, evidence })).digest("hex") };
  };
  if (!source.website) return finish("NO_OFFICIAL_WEBSITE");
  if (!home || !normalize(source.name)) return finish("UNSAFE_OFFICIAL_WEBSITE");
  if (!/^\/(?:local|locations?)\//i.test(home.pathname)) home.pathname = "/";
  const host = (url: URL) => url.hostname.replace(/^www\./, "");
  let next = home.href;
  const candidates = new Set<string>();
  let hasSimulator = false, hasIdentity = false, phone = false, signIn = false;
  for (let depth = 0; depth < 2; depth++) {
    let page;
    try { page = await readOfficialOutdoorPage(next, home.href); }
    catch { return finish(depth ? "SIMULATOR_DETAILS_UNAVAILABLE" : "OFFICIAL_SITE_UNAVAILABLE", [...candidates]); }
    const final = publicUrl(page.finalUrl);
    if (!final || host(final) !== host(home)) return finish("OFFICIAL_REDIRECT_REJECTED");
    const facts = inspectPage(page.html, final.href, source.name);
    const identity = facts.headings.length > 0 || (` ${normalize(facts.text)} `).includes(` ${normalize(source.name)} `);
    const sim = simulator.test(facts.text);
    const phoneOnly = /\b(?:call|phone|contact us).{0,60}(?:book|reserv|rent)/i.test(facts.text);
    const login = /\b(?:sign in|log in|account required|members only)\b/i.test(facts.text);
    hasIdentity ||= identity; hasSimulator ||= sim; phone ||= phoneOnly; signIn ||= login;
    const links = facts.links.flatMap(link => {
      const url = publicUrl(link.url);
      return url ? [{ url, label: link.label.trim().slice(0, 200) }] : [];
    });
    // Booking language must refer to a simulator surface, not dining/events.
    const eligible = links.filter(({ url, label }) =>
      !/\b(?:dining|restaurant|table|party|events?|lessons?|leagues?|memberships?|gifts?|camps?|demo|pass|passes|escape|party|rooms?)\b/i.test(label+" "+url.pathname) &&
      (simulator.test(`${label} ${url.pathname.replace(/[-_]/g, " ")}`) || sim && booking.test(label)));
    if (hasIdentity) for (const { url } of eligible) candidates.add(url.href);
    evidence.push({ page: final.href, identity, simulator: sim, phone: phoneOnly, signIn: login,
      urls: [...new Set(eligible.map(link => link.url.href))].sort() });
    const details = [...new Set(eligible.filter(({ url, label }) => host(url) === host(home) && url.href !== final.href &&
      simulator.test(`${label} ${url.pathname.replace(/[-_]/g, " ")}`)).map(link => link.url.href))].sort();
    if (depth || details.length !== 1) break;
    next = details[0];
  }
  if (!hasIdentity) return finish("VERIFY_SIMULATOR_IDENTITY");
  if (!hasSimulator) return finish("NO_PUBLIC_SIMULATOR_DETAILS");
  const urls = [...candidates];
  if (urls.length) return finish(urls.some(url => url !== prior) ? "CHECK_PUBLIC_SIMULATOR_LINKS" : "KNOWN_PUBLIC_SIMULATOR_LINK", urls);
  return finish(signIn ? "CHECK_SIMULATOR_SIGN_IN" : phone ? "CHECK_SIMULATOR_PHONE_BOOKING" : "SIMULATOR_DETAILS_WITHOUT_BOOKING_LINK");
}
