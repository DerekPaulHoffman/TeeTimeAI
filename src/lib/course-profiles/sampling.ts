import { z } from "zod";
import type { TeeTimeSlot } from "@/lib/tee-times/matching";
import { zonedDateTimeToDate } from "@/lib/timezones";
import { getActionableBookingWindowForTargetDate } from "@/lib/courses/booking-window";
import { addIsoDateDays, getCourseLocalDate } from "@/lib/courses/inventory-horizon";

const instant = z.number().int().positive();
const fee = z.object({ cents: z.number().int().positive(), at: instant, basis: z.enum(["green", "listed"]) });
const opening = z.object({
  start: instant, first: instant, last: instant,
  four: instant.optional(), nine: fee.optional(), eighteen: fee.optional(),
  recheck: z.object({ at: instant, visible: z.boolean() }).optional(),
  missingSince: instant.optional(), returns: z.number().int().nonnegative()
});
export const observations = z.array(opening).max(2000);
export type Opening = z.infer<typeof opening>;
export const minute = 60_000;

type Schedule = Parameters<typeof getActionableBookingWindowForTargetDate>[1] & { timeZone: string };

export function samplingDates(course: Schedule, now: Date) {
  const today = getCourseLocalDate(now, course.timeZone);
  const localHour = Number(new Intl.DateTimeFormat("en-US", {
    timeZone: course.timeZone, hourCycle: "h23", hour: "2-digit"
  }).format(now));
  const dates = [];
  // For unknown release windows sample through the next weekend, treating
  // empty responses only as observations of what this request returned.
  for (let ahead = 0; ahead <= 14; ahead++) {
    const date = addIsoDateDays(today, ahead);
    const release = getActionableBookingWindowForTargetDate(date, course);
    if (release ? release.opensAt > now : ahead > 7) break;
    if (ahead === 0 && localHour >= 21) continue;
    const interval = ahead === 0 ? 10 : ahead === 1 ? 15 : ahead <= 3 ? 30 : ahead <= 7 ? 120 : 360;
    const overnight = localHour < 5 || localHour >= 22;
    dates.push({ date, interval: overnight ? Math.max(interval, 120) : interval });
  }
  return dates;
}

// Every read uses the same two-player query. Preserve the provider's distinction
// between an available time and explicit support for a foursome.
export function updateOpenings(previous: Opening[], slots: TeeTimeSlot[], context: {
  courseId: string; family: string; timeZone: string; date: string; now: Date;
}) {
  const { courseId, family, timeZone, date, now } = context;
  const byStart = new Map(previous.map(item => [item.start, { ...item }]));
  const current = new Map<number, { four: boolean; nine?: number; eighteen?: number }>();
  const localDate = new Intl.DateTimeFormat("sv-SE", { timeZone });
  for (const slot of slots) {
    const start = +zonedDateTimeToDate(slot.startsAt, timeZone);
    if (slot.courseId !== courseId || !Number.isFinite(start) || localDate.format(start) !== date ||
        !Number.isSafeInteger(slot.availableSpots) || slot.availableSpots < 1) {
      throw new Error("Invalid course history observation");
    }
    if (start <= +now) continue;
    const item = current.get(start) ?? { four: false };
    // Direct spot counts, or a rate explicitly allowing four on TeeItUp.
    if (["FOREUP", "WHOOSH", "TEEITUP"].includes(family) &&
        slot.availableSpots === 4) item.four = true;
    // TeeItUp's greenFeeCart and Teesnap's displayed prices can include extras.
    // Never merge them with a green-fee-only series.
    if (["FOREUP", "CHRONOGOLF", "TEEITUP", "TEESNAP"].includes(family)) {
      for (const rate of slot.priceOptions?.length ? slot.priceOptions : [slot]) {
        if ((rate.holes !== 9 && rate.holes !== 18) || !rate.priceCents ||
            !Number.isSafeInteger(rate.priceCents) || rate.priceCents <= 0) continue;
        const key = rate.holes === 9 ? "nine" : "eighteen";
        item[key] = Math.min(item[key] ?? Infinity, rate.priceCents);
      }
    }
    current.set(start, item);
  }
  for (const [start, item] of byStart) {
    if (start <= +now) continue;
    const elapsed = (+now - item.first) / minute;
    if (!item.recheck && elapsed >= 10 && elapsed <= 15) {
      item.recheck = { at: +now, visible: current.has(start) };
    }
    if (!current.has(start)) item.missingSince ??= +now;
  }
  for (const [start, slot] of current) {
    const item: Opening = byStart.get(start) ?? { start, first: +now, last: +now, returns: 0 };
    if (item.missingSince) item.returns++;
    delete item.missingSince;
    item.last = +now;
    if (slot.four) item.four = +now;
    const basis = family === "TEEITUP" || family === "TEESNAP" ? "listed" : "green";
    if (slot.nine) item.nine = { at: +now, cents: slot.nine, basis };
    if (slot.eighteen) item.eighteen = { at: +now, cents: slot.eighteen, basis };
    byStart.set(start, item);
  }
  return observations.parse([...byStart.values()]);
}
