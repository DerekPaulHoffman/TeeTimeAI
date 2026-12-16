import { parse, type DefaultTreeAdapterMap } from "parse5";
import { z } from "zod";
import { fetchWithProviderTimeout } from "@/lib/adapters/fetch-with-timeout";
import { zonedDateTimeToDate } from "@/lib/timezones";
import { SimulatorAvailabilityError, type SimulatorAvailabilityInput, type SimulatorAvailabilityResult } from "./types";

const origin = "https://www.pgatoursuperstore.com";
const path = origin + "/on/demandware.store/Sites-pgatss-sfra-Site/default/BookingTool-";
const service = "60-Minute Practice Session";
const sourceSchema = z.object({ locationId: z.string().regex(/^\d{4}$/u), location: z.string().min(4).max(100),
  serviceId: z.string().regex(/^\d{1,8}$/u), timeZone: z.string().min(3) }).strict();
const slot = z.object({ startTime: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00$/u),
  employeeID: z.literal(0), resourceUnitID: z.number().int().positive(), displayTime: z.string() });
const schedule = z.object({ action: z.literal("BookingTool-GetAvailability"), error: z.literal(false), date: z.iso.date(),
  slots: z.number().int().min(0).max(500), morning: z.array(slot).max(500), afternoon: z.array(slot).max(500), evening: z.array(slot).max(500) });

function changed(): never {
  throw new SimulatorAvailabilityError("SCHEMA_CHANGED", "The public practice bay calendar changed");
}

type Node = DefaultTreeAdapterMap["node"];
type Element = DefaultTreeAdapterMap["element"];
function elements(node: Node): Element[] {
  return [...("tagName" in node ? [node] : []), ...("childNodes" in node ? node.childNodes.flatMap(elements) : [])];
}
function attr(el: Element, key: string) {
  return el.attrs.find(a => a.name === key)?.value ?? "";
}
function one(nodes: Element[]) {
  if (nodes.length !== 1) return changed();
  return nodes[0];
}

function page(html: string, meta: z.infer<typeof sourceSchema>, step: "selection" | "dateTime") {
  const nodes = elements(parse(html));
  const nav = one(nodes.filter(n => n.tagName === "form" && attr(n, "id") === "bookingNav"));
  const summary = nodes.filter(n => attr(n, "class") === "booking-summary-drawer__item-data")
    .map(n => n.childNodes.flatMap(c => "value" in c ? c.value : []).join("").trim());
  if (attr(nav,"data-step") !== step || attr(nav,"data-flow-type") !== "practiceBay" || summary[0] !== meta.location ||
      step === "dateTime" && !summary[1]?.startsWith(service + " - $")) return changed();
  return { nodes, nav };
}

// This session can only select a duration, then read the date grid. There is
// no time selection, customer input, waitlist, booking or payment operation.
async function calendar(input: SimulatorAvailabilityInput, meta: z.infer<typeof sourceSchema>, fetchImpl: typeof fetch) {
  const jar = new Map<string,string>();
  const url = input.offering.bookingUrl;
  const deadline = AbortSignal.timeout(24000);
  async function request(target: string, stage: "html" | "selection" | "json", form?: URLSearchParams) {
    const res = await fetchWithProviderTimeout(target, {
      signal: deadline, method: form ? "POST" : "GET", body: form, credentials: "omit", redirect: "manual", cache: "no-store",
      headers: { ...(form && { origin, referer: url }), ...(jar.size && { cookie: [...jar].map(([k,v]) => k + "=" + v).join("; ") }) }
    }, fetchImpl, 8500);
    for (const cookie of res.headers.getSetCookie()) {
      const value = /^(dwsid|sid)=([!-:<-~]{1,1024});/u.exec(cookie);
      if (value) jar.set(value[1], value[2]);
    }
    if (stage === "selection") {
      await res.body?.cancel();
      const destination = new URL(res.headers.get("location") ?? "", origin);
      if (res.status !== 302 || destination.origin !== origin || destination.username || destination.password || destination.hash ||
          destination.pathname !== "/bookingtool" || [...destination.searchParams.keys()].sort().join(",") !== "step,type" ||
          destination.searchParams.get("type") !== "practiceBay" || destination.searchParams.get("step") !== "dateTime") return changed();
      return destination.href;
    }
    if (res.status !== 200) {
      await res.body?.cancel();
      throw new SimulatorAvailabilityError("HTTP_ERROR", "The practice calendar was unavailable", res.status === 429 || res.status >= 500, res.status);
    }
    const limit = stage === "json" ? 128000 : 750000;
    const mime = res.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
    if (mime !== (stage === "json" ? "application/json" : "text/html") || !res.body) return changed();
    const reader = res.body.getReader();
    let bytes = 0, body = "";
    const decoder = new TextDecoder();
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > limit) { await reader.cancel(); return changed(); }
      body += decoder.decode(chunk.value, { stream: true });
    }
    return body + decoder.decode();
  }
  const { nodes, nav } = page(await request(url, "html"), meta, "selection");
  if (attr(nav, "method") !== "POST" || attr(nav, "action") !== path + "Submit" || !jar.size) return changed();
  const fields = elements(nav).filter(n => n.tagName === "input");
  const hidden = (name: string) => attr(one(fields.filter(n => attr(n,"type") === "hidden" && attr(n,"name") === name)), "value");
  const nonce = hidden("csrf_token");
  if (fields.length !== 3 || hidden("flowType") !== "practiceBay" || hidden("step") !== "selection" ||
      !nonce || nonce.length > 2048) return changed();
  const card = one(nodes.filter(n => n.tagName === "li" && attr(n, "class") === "service-selection__service-card"));
  const radio = one(elements(card).filter(n => n.tagName === "input" && attr(n,"type") === "radio"));
  const fee = attr(card,"data-fee");
  if (attr(card,"data-service-id") !== meta.serviceId || attr(card,"data-service-name") !== service ||
      attr(card,"data-service-length") !== "60.0" || !/^\d{1,3}\.\d{2}$/u.test(fee) ||
      attr(radio,"value") !== meta.serviceId || radio.attrs.some(a => a.name === "disabled")) return changed();
  const calendarUrl = await request(path + "Submit", "selection", new URLSearchParams({
    csrf_token: nonce, flowType: "practiceBay", step: "selection", action: "continue",
    serviceId: meta.serviceId, serviceName: service, serviceLength: "60.0", fee
  }));
  page(await request(calendarUrl, "html"), meta, "dateTime");
  const json = await request(path + "GetAvailability?type=practiceBay&date=" + input.date + "&bookingMode=booked", "json");
  const result = schedule.safeParse(JSON.parse(json));
  if (!result.success || result.data.date !== input.date) return changed();
  const { morning, afternoon, evening, slots } = result.data;
  const times = [...morning, ...afternoon, ...evening];
  if (slots !== times.length) return changed();
  return times;
}

export async function fetchPracticeBay(input: SimulatorAvailabilityInput, fetchImpl: typeof fetch): Promise<SimulatorAvailabilityResult> {
  const { offering, date, timeZone } = input;
  const meta = sourceSchema.safeParse(offering.providerMetadata);
  if (!meta.success || offering.providerFamilyKey !== "PGA_PRACTICE_BAY" || offering.maxPartySize !== 1 || offering.active === false ||
      offering.publicAccessStatus && offering.publicAccessStatus !== "PUBLIC" || timeZone !== meta.data.timeZone ||
      offering.bookingUrl !== origin + "/bookingtool?isBookingToolDirectLink=true&type=practiceBay&locationID=" + meta.data.locationId)
    throw new SimulatorAvailabilityError("INVALID_SOURCE", "The reviewed practice location does not match");
  if (!z.iso.date().safeParse(date)) throw new SimulatorAvailabilityError("INVALID_REQUEST", "Invalid date");
  if (input.partySize !== 1) throw new SimulatorAvailabilityError("PARTY_TOO_LARGE", "Only individual practice sessions are verified");
  if (input.durationMinutes !== 60 || !offering.supportedDurationsMinutes.includes(60))
    throw new SimulatorAvailabilityError("UNSUPPORTED_DURATION", "Only one-hour practice sessions are verified");
  try {
    const times = await calendar(input, meta.data, fetchImpl);
    const seen = new Set<string>();
    const display = new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", minute: "2-digit", hour12: true });
    const slots = times.map(time => {
      const startsAt = zonedDateTimeToDate(time.startTime, timeZone);
      const resourceId = String(time.resourceUnitID);
      const sourceId = ["practice", meta.data.locationId, resourceId, time.startTime].join(":");
      if (seen.has(sourceId) || !time.startTime.startsWith(date + "T") || display.format(startsAt) !== time.displayTime) return changed();
      seen.add(sourceId);
      return { sourceId, resourceId, productId: meta.data.serviceId, offeringId: offering.id, startsAt,
        endsAt: new Date(startsAt.getTime() + 3600000), maxPartySize: 1, bookingUrl: offering.bookingUrl };
    });
    const observedAt = new Date();
    return { complete: true, observedAt, evidenceUrl: offering.bookingUrl, slots: slots.filter(s => s.startsAt > observedAt) };
  } catch (error) {
    if (error instanceof SimulatorAvailabilityError) throw error;
    if (error instanceof SyntaxError) return changed();
    throw new SimulatorAvailabilityError("HTTP_ERROR", "The public practice calendar was unavailable", true);
  }
}
