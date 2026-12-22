import { membersOnlyTeeTimeLabel } from "./browser-discovery";
import { unrelatedBookingLink } from "./search-monitoring-discovery";

// Research hints from the public collector only. No inferred links, navigation,
// provider configuration, promotion or customer-facing data.
export function outdoorSourceHints(evidence: {
  linkCandidates?: { url: string; label: string }[];
  visibleText?: string;
  observedUrls: string[];
}) {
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
          /\b(?:member[s]? only|indoor|simulator|lesson|outing|tournament|cancel|waitlist|league|gift card)\b/i.test(
            x.label,
          ),
      )
      .map((x) => x.url),
  );
  for (const link of links) {
    if (
      excluded.has(link.url) ||
      !URL.canParse(link.url) ||
      unrelatedBookingLink(link)
    )
      continue;
    const u = new URL(link.url);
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
      !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(u.hostname) ||
      /(?:^|\.)(?:facebook|instagram|youtube|google|noteefy|uschedule)\./i.test(
        u.hostname,
      ) ||
      !/^\/[a-z0-9/_.-]*$/i.test(u.pathname) ||
      /[a-z0-9_-]{48,}|\.(?:pdf|png|jpg|css|js|svg|gif|ico|webp|woff2?|json|xml|webmanifest|map)$/i.test(
        u.pathname,
      )
    )
      continue;
    const description = (link.label + " " + u.pathname).replace(/[-_]/g, " ");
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
      !webTimes && [...u.searchParams].some(
        ([k, v]) =>
          !/^utm_(?:source|medium|campaign|content)$/i.test(k) &&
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
  const reason = urls.length
    ? "CHECK_COURSE_IDENTITY"
    : account
      ? "SIGN_IN_LINK"
      : /(?:don't|do not|does not) (?:take|accept) tee times|first come,? first served/i.test(
            text,
          )
        ? "CHECK_WALK_IN"
        : /call.{0,35}tee times?|contact us for tee times/i.test(text)
          ? "CHECK_PHONE"
          : "NEEDS_RENDERED_REVIEW";
  return { reason, urls };
}
