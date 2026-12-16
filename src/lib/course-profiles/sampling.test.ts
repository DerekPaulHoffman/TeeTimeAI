import { describe, expect, it } from "vitest";
import { summarizeScheduledHistory } from "./history";
import { minute, samplingDates, updateOpenings } from "./sampling";

const course = { id: "local", timeZone: "America/New_York", countryCode: "US" };
const date = "2026-11-07";
const now = new Date(date + "T11:00:00Z");
const context = { ...course, courseId: course.id, family: "FOREUP", date, now };
const slot = {
  courseId: course.id, startsAt: date + "T10:00", availableSpots: 4, holes: 18,
  priceCents: 6000, bookingUrl: "https://example.org/", sourceId: "private-source"
};

describe("scheduled outdoor sampling", () => {
  it("uses local release times, caps unknown horizons and slows down overnight", () => {
    const published = { ...course, bookingWindowDaysAhead: 7, bookingReleaseTimeLocal: "06:00" };
    expect(samplingDates(published, now).map(d => d.interval)).toEqual([10, 15, 30, 30, 120, 120, 120, 120]);
    expect(samplingDates(published, new Date(+now - minute))).toHaveLength(7);
    expect(samplingDates(course, now)).toHaveLength(8);
    expect(samplingDates({ ...course, bookingWindowDaysAhead: 30 }, now).at(-1)?.interval).toBe(360);
    expect(samplingDates(course, new Date("2026-11-07T06:01:00Z"))[0].interval).toBe(120);
    expect(samplingDates({ ...course, timeZone: "Pacific/Honolulu" }, new Date("2026-11-07T05:30:00Z"))[0].date)
      .toBe("2026-11-06");
  });

  it("deduplicates rates, retains spot evidence and distinguishes reappearances from continuity", () => {
    const first = updateOpenings([], [slot, { ...slot, priceCents: 5000 }], context);
    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({ first: +now, four: +now, eighteen: { cents: 5000 } });
    expect(JSON.stringify(first)).not.toMatch(/private-source|https/);
    const gone = updateOpenings(first, [], { ...context, now: new Date(+now + 11 * minute) });
    const back = updateOpenings(gone, [{ ...slot, availableSpots: 2 }], {
      ...context, now: new Date(+now + 20 * minute)
    });
    expect(back[0]).toMatchObject({ first: +now, four: +now, returns: 1, recheck: { visible: false } });
    expect(back[0].missingSince).toBeUndefined();
    expect(updateOpenings(first, [slot], { ...context, now: new Date(+now + 16 * minute) })[0].recheck)
      .toBeUndefined();
  });

  it("never invents four spots from party size, or a green fee from a bundled rate", () => {
    for (const family of ["GOLFNOW", "CHELSEA", "CPS"]) {
      const [item] = updateOpenings([], [slot], { ...context, family });
      expect(item.four).toBeUndefined();
      expect(item.eighteen).toBeUndefined();
    }
    const [teeItUp] = updateOpenings([], [slot], { ...context, family: "TEEITUP" });
    expect(teeItUp.four).toBe(+now);
    expect(teeItUp.eighteen).toMatchObject({ basis: "listed", cents: 6000 });
    expect(() => updateOpenings([], [{ ...slot, courseId: "other" }], context)).toThrow();
    expect(() => updateOpenings([], [slot], { ...context, date: "2026-11-08" })).toThrow();
  });

  it("can publish a complete course summary with zero customer demand", () => {
    const days = [7, 14, 21].map(d => {
      const date = "2026-11-" + String(d).padStart(2, "0");
      const now = new Date(date + "T11:00Z");
      const slots = ["09", "10"].map(h => ({ ...slot, startsAt: date + "T" + h + ":00" }));
      const first = updateOpenings([], slots, { ...context, now, date });
      return { playDate: new Date(date), successfulReads: 2, observations:
        updateOpenings(first, slots.slice(0, 1), { ...context, date, now: new Date(+now + 12 * minute) }) };
    });
    expect(summarizeScheduledHistory(days, course, new Date("2026-12-01"))).toMatchObject({
      status: "ready", scheduled: { checks: 6, playDates: 3 }, eighteen: { typical: 6000 },
      foursomes: { count: 6 }, repeats: { total: 3, count: 6 }, firstSeen: { count: 6 }
    });
  });
});
