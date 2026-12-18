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
function inspect(html: string) {
  const elements: Element[] = [];
  function visit(node: DefaultTreeAdapterMap["node"]) {
    if ("tagName" in node) elements.push(node);
    if ("childNodes" in node) node.childNodes.forEach(visit);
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
  const label = elements.find(
    (el) => el.tagName === "label" && attr(el, "for") === attr(selected, "id"),
  );
  const text = label?.childNodes
    .map((n) => ("value" in n ? n.value : ""))
    .join("")
    .trim();
  return {
    elements,
    sheet: attr(selected, "value"),
    holes: Number(attr(choice("selectedHoles"), "value")),
    label: text,
  };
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
  const { sheet, label, holes } = inspect(html);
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
  const street = (s: string) =>
    s
      .toLowerCase()
      .replace(/\bdrive\b/g, "dr")
      .replace(/\broad\b/g, "rd")
      .replace(/[^a-z0-9]/g, "");
  const target = street(address.replace(/, USA$/, ""));
  if (
    normalized(metadata.label.split(" - ")[0]) !== normalized(name) ||
    !/\d{5}$/.test(target) ||
    !street(html.replace(/<[^>]*>/g, " ")).includes(target)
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
    !html.includes("Booking as Public") ||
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
