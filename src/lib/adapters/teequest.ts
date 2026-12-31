import { parse, type DefaultTreeAdapterMap } from "parse5";
import {
  fetchWithProviderTimeout,
  providerHttpError,
} from "./fetch-with-timeout";
import type { TeeTimeSlot } from "@/lib/tee-times/matching";

export type TeeQuestMetadata = {
  provider: "TEEQUEST";
  bookingBaseUrl: string;
  sheet: string;
  label: string;
  holes: 9 | 18;
};
const root = "https://bookateetime.teequest.com";
export function isTeeQuestMetadata(value: unknown): value is TeeQuestMetadata {
  if (!value || typeof value !== "object") return false;
  const m = value as Partial<TeeQuestMetadata>;
  return (
    m.provider === "TEEQUEST" &&
    typeof m.sheet === "string" &&
    /^[1-9]\d{0,8}-1$/.test(m.sheet) &&
    m.bookingBaseUrl === root + "/course/" + m.sheet.split("-")[0] &&
    typeof m.label === "string" &&
    /^[a-z0-9 .'&-]{3,90}$/i.test(m.label) &&
    !/\b(?:indoor|simulator|member|lesson|range)\b/i.test(m.label) &&
    (m.holes === 9 || m.holes === 18)
  );
}
type Element = DefaultTreeAdapterMap["element"];
const attr = (e: Element, k: string) =>
  e.attrs.find((x) => x.name === k)?.value;

function hiddenEvidence(el: Element) {
  return ["head", "script", "style", "template", "noscript", "iframe", "textarea", "select", "object"].includes(el.tagName) ||
    attr(el, "hidden") !== undefined || attr(el, "inert") !== undefined ||
    attr(el, "aria-hidden")?.trim().toLowerCase() === "true" ||
    /(?:^|\s)(?:hidden|d-none|invisible|visually-hidden|sr-only|screen-reader-only)(?:\s|$)/i.test(attr(el, "class") ?? "") ||
    /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*(?:hidden|collapse)|opacity\s*:\s*0(?:\.0*)?(?:\s|;|!|$))/i.test(attr(el, "style") ?? "");
}

function inspect(html: string) {
  const elements: Element[] = [];
  const visibleLabels = new Set<Element>();
  const text: string[] = [];
  function visit(node: DefaultTreeAdapterMap["node"], visible = true) {
    if ("value" in node) {
      if (visible) text.push(node.value);
      return;
    }
    let block = false;
    if ("tagName" in node) {
      // Form fields are still needed to validate the selected sheet. Their
      // values and non-rendered subtrees are never physical-address evidence.
      elements.push(node);
      if (visible && hiddenEvidence(node)) visible = false;
      if (visible && node.tagName === "label") visibleLabels.add(node);
      // Preserve adjacent inline digits. Splitting a house number across
      // spans must not turn its suffix into a different venue's address.
      block = visible && /^(?:address|article|br|div|footer|h[1-6]|header|li|p|section|td|tr)$/.test(node.tagName);
    }
    if (block) text.push(" ");
    if ("childNodes" in node) node.childNodes.forEach(child => visit(child, visible));
    if (block) text.push(" ");
  }
  visit(parse(html));
  function choice(name: string) {
    const fields = elements.filter(
      (el) =>
        el.tagName === "input" &&
        attr(el, "name") === name &&
        attr(el, "checked") !== undefined,
    );
    if (fields.length !== 1) throw Error("TeeQuest selection unavailable");
    return fields[0];
  }
  const selected = choice("selectedCourse");
  const labels = elements.filter(
    (el) => el.tagName === "label" && attr(el, "for") === attr(selected, "id"),
  );
  const [label] = labels;
  const labelText = label?.childNodes
    .map((n) => ("value" in n ? n.value : ""))
    .join("")
    .trim();
  return {
    elements,
    sheet: attr(selected, "value"),
    holes: Number(attr(choice("selectedHoles"), "value")),
    label: labelText,
    visibleText: text.join("").replace(/\s+/g, " "),
    singleCourse: !!attr(selected, "id") && labels.length === 1 && visibleLabels.has(label) &&
      !label.childNodes.some(node => "tagName" in node) &&
      elements.filter(el => el.tagName === "input" && attr(el, "name") === "selectedCourse").length === 1,
  };
}

function matchesPublicAddress(text: string, address: string) {
  // The complete numbered street, locality, state and ZIP must appear as
  // whole words in one public address. A shared directory cannot supply the
  // street for a different selected course.
  if (!/^\d{1,7}[a-z]? [^,]{2,135},\s*[a-z .'-]{2,80},\s*[a-z]{2} \d{5}(?:, USA)?$/i.test(address)) return false;
  const normalize = (s: string) => s.normalize("NFKC").toLowerCase()
    .replace(/\bdrive\b/g, "dr").replace(/\broad\b/g, "rd")
    .replace(/\bavenue\b/g, "ave").replace(/\bstreet\b/g, "st")
    .replace(/[.,\s]+/g, " ").trim();
  // A street direction follows the house number. Leave the rest of the
  // street, town and any other addresses untouched.
  const target = " " + normalize(address.replace(/, USA$/i, "")) + " ";
  const spelled = target.replace(/^ (\d{1,7}[a-z]?) ([nesw]) (?=\S+ )/,
    (_,number:string,dir:string)=>" "+number+" "+({n:"north",e:"east",s:"south",w:"west"}[dir])+" ");
  const visible = (" " + normalize(text).replace(/\b([a-z]{2} \d{5})-\d{4}(?= |$)/g, "$1") + " ")
    .replaceAll(spelled,target);
  return visible.includes(target) && !/ [a-z]{2} \d{5}\b/.test(visible.replaceAll(target, " "));
}

async function publicPage(url: string, transport: typeof fetch) {
  const res = await fetchWithProviderTimeout(
    url,
    { redirect: "error", cache: "no-store", headers: { Accept: "text/html" } },
    transport,
  );
  if (!res.ok) throw providerHttpError("TeeQuest public calendar", res);
  const body = await res.text();
  if (body.length > 1500000) throw Error("Oversized TeeQuest calendar");
  return body;
}
export async function identifyTeeQuest(
  bookingBaseUrl: string,
  name: string,
  address: string,
  transport: typeof fetch = fetch,
) {
  if (
    !/^https:\/\/bookateetime\.teequest\.com\/course\/[1-9]\d{0,8}$/.test(
      bookingBaseUrl,
    )
  )
    return;
  const html = await publicPage(bookingBaseUrl, transport);
  const { sheet, label, holes, visibleText, singleCourse } = inspect(html);
  const metadata = {
    provider: "TEEQUEST",
    bookingBaseUrl,
    sheet,
    label,
    holes,
  };
  if (!isTeeQuestMetadata(metadata)) return;
  const normalized = (s: string) =>
    s
      .toLowerCase()
      .replace(/\bgolf course$/, "")
      .trim();
  if (
    !singleCourse || normalized(metadata.label.split(" - ")[0]) !== normalized(name) ||
    !matchesPublicAddress(visibleText, address)
  )
    return;
  return metadata;
}
export async function fetchTeeQuest(
  input: {
    courseId: string;
    date: Date;
    players: number;
    metadata: TeeQuestMetadata;
  },
  transport: typeof fetch = fetch,
) {
  const { courseId, metadata: m, players } = input;
  if (!isTeeQuestMetadata(m) || ![1, 2, 3, 4].includes(players))
    throw Error("Invalid public TeeQuest request");
  const day = input.date.toISOString().slice(0, 10);
  const url =
    root +
    "/search/" +
    m.sheet +
    "/" +
    day +
    "?selectedPlayers=" +
    players +
    "&selectedHoles=" +
    m.holes +
    "&resetMember=true";
  const html = await publicPage(url, transport);
  const page = inspect(html);
  const { elements } = page;
  const date = elements.find((el) => attr(el, "id") === "teeDate");
  const search = elements.find((el) => attr(el, "id") === "search");
  if (
    page.sheet !== m.sheet ||
    page.label !== m.label ||
    page.holes !== m.holes ||
    !date ||
    !search ||
    attr(date, "value") !==
      day.slice(5, 7) + "/" + day.slice(8) + "/" + day.slice(0, 4) ||
    attr(search, "data-initial-players") !== String(players) ||
    !page.visibleText.includes("Booking as Public") ||
    !elements.some((el) => attr(el, "id") === "teeTimes")
  )
    throw Error("TeeQuest returned a different public search");
  const cards = elements.filter((el) => attr(el, "class") === "tee-time");
  const slots: TeeTimeSlot[] = [];
  for (const card of cards) {
    const stamp = attr(card, "data-date-time") ?? "";
    const spots = attr(card, "data-available") ?? "";
    if (
      !/^\d{8}(?:[01]\d|2[0-3])[0-5]\d$/.test(stamp) ||
      !stamp.startsWith(day.replaceAll("-", "")) ||
      !/^[0-4]$/.test(spots)
    )
      throw Error("Invalid TeeQuest time");
    if (Number(spots) < players) continue;
    slots.push({
      courseId,
      sourceId: "teequest-" + m.sheet + "-" + stamp + "-" + m.holes,
      startsAt: day + "T" + stamp.slice(8, 10) + ":" + stamp.slice(10),
      availableSpots: Number(spots),
      holes: m.holes,
      bookableHoleCounts: [m.holes],
      bookingUrl: m.bookingBaseUrl,
      evidenceUrl: url,
    });
  }
  return {
    slots,
    targetDateStatus: cards.length ? ("OPEN" as const) : ("UNKNOWN" as const),
    bookingWindowEvidence: null,
  };
}
