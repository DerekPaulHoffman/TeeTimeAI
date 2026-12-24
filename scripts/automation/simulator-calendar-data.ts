import { z } from "zod";
import { calendars, hourStart, venueClock, type CalendarDay } from "../../src/lib/simulators/browser-calendar";

const local = z.string().regex(/^\d{4}-\d\d-\d\dT\d\d:\d\d:00$/);
export function requireProof(ok: unknown): asserts ok {
  if (!ok) throw new Error("CALENDAR");
}

const appointments = z.object({
  timeZone: z.literal(venueClock),
  cursorPagingMetadata: z.object({ hasNext: z.literal(false) }),
  timeSlots: z
    .array(
      z.object({
        serviceId: z.literal(calendars.mullys.service),
        localStartDate: local,
        localEndDate: local,
        bookable: z.boolean(),
        remainingCapacity: z.number().int().nonnegative(),
        bookingPolicyViolations: z
          .object({ tooEarlyToBook: z.boolean(), tooLateToBook: z.boolean(), bookOnlineDisabled: z.boolean() })
          .strict(),
      }),
    )
    .max(96),
});

export function readAppointments(date: string, payload: unknown): CalendarDay {
  const { timeSlots } = appointments.parse(payload);
  const starts = timeSlots.flatMap((t) => {
    const time = t.localStartDate.slice(11, 16);
    requireProof(
      t.localStartDate.startsWith(date + "T") &&
        t.localEndDate.startsWith(date + "T") &&
        +hourStart(date, t.localEndDate.slice(11, 16)) - +hourStart(date, time) === 3600000,
    );
    if (!t.bookable) return [];
    requireProof(t.remainingCapacity > 0 && !Object.values(t.bookingPolicyViolations).some(Boolean));
    return [{ resource: "ANY", time }];
  });
  return { date, starts };
}

const interval = z.object({
  resourceId: z.string(),
  start: z.iso.datetime({ offset: true }),
  end: z.iso.datetime({ offset: true }),
});
const publicBays = z.object({
  error: z.literal(false),
  data: z.object({
    booking_type: z.literal("booking"),
    limit_state: z.object({ reached: z.literal(false) }),
    policy: z.object({ earliestAllowedIso: z.iso.datetime({ offset: true }) }),
    bays: z
      .array(
        z.object({
          id: z.number().int(),
          franchises_id: z.number().int().positive().max(1_000_000_000),
          is_private: z.literal(0),
          memberships: z.null(),
          is_live: z.literal(1),
          is_active: z.literal(1),
          title: z.string(),
        }),
      )
      .min(2)
      .max(5),
    available: z.array(interval).max(400),
    booked: z.array(interval).max(400),
  }),
});
export function readReviewedBackNineFranchise(key: "concord" | "berlin", payload: unknown, requestFranchiseId?: number) {
  const { data } = publicBays.parse(payload);
  const { resources: ids, backNine: config } = calendars[key], excluded = config.excludedBay;
  const franchiseId = data.bays[0].franchises_id;
  requireProof(
    (config.franchiseId === null || franchiseId === config.franchiseId) &&
    (requestFranchiseId === undefined ? config.franchiseId !== null : requestFranchiseId === franchiseId) &&
    data.bays.every(b => b.franchises_id === franchiseId) &&
    data.bays.length >= ids.length && data.bays.length <= ids.length + Number(excluded !== null) &&
    new Set(data.bays.map(b => b.id)).size === data.bays.length &&
    ids.every((id, i) => data.bays.some((b) => String(b.id) === id && b.title.split(" - ")[0] === "Bay " + (i + config.firstPublicBay))) &&
    data.bays.every(b => ids.includes(String(b.id)) || excluded && String(b.id) === excluded.id && b.title === excluded.title),
  );
  return franchiseId;
}
export function readPublicBays(date: string, payload: unknown, key: "concord" | "berlin" = "concord", requestFranchiseId?: number): CalendarDay {
  const { data } = publicBays.parse(payload);
  readReviewedBackNineFranchise(key, payload, requestFranchiseId);
  const { resources: ids, backNine: config } = calendars[key], excluded = config.excludedBay;
  for (const t of [...data.available, ...data.booked]) {
    requireProof((ids.includes(t.resourceId) || excluded && t.resourceId === excluded.id && data.bays.some(b => String(b.id) === excluded.id)) && Date.parse(t.end) > Date.parse(t.start));
  }
  // Public start offers give the maximum available end on this specific bay.
  // Never derive starts from gaps or combine two different resources.
  const starts = data.available.flatMap((t) => {
    if (!ids.includes(t.resourceId)) return [];
    const time = t.start.slice(11, 16),
      at = Date.parse(t.start),
      end = at + 3600000;
    requireProof(t.start.startsWith(date + "T") && +hourStart(date, time) === at);
    if (config.publicHours && (time < config.publicHours.start || end > +hourStart(date, config.publicHours.end))) return [];
    if (at < Date.parse(data.policy.earliestAllowedIso) || end > Date.parse(t.end)) return [];
    requireProof(
      !data.booked.some((b) => b.resourceId === t.resourceId && Date.parse(b.start) < end && Date.parse(b.end) > at),
    );
    return [{ resource: t.resourceId, time }];
  });
  return { date, starts };
}

const sheet = z.object({
  success: z.literal(true),
  teeTimes: z.object({
    teeTimes: z
      .array(
        z.object({
          teeTime: local,
          sessionLength: z.literal(60),
          reservationIntervalMinutes: z.literal(60),
          teeOffSections: z
            .array(z.object({ isHeld: z.boolean(), bookings: z.array(z.unknown()).optional() }))
            .length(1),
        }),
      )
      .max(48),
  }),
});
export function readHourSheet(date: string, payload: unknown) {
  const rows = sheet.parse(payload).teeTimes.teeTimes;
  const possible = new Set<string>();
  for (const row of rows) {
    requireProof(row.teeTime.startsWith(date + "T"));
    if (!row.teeOffSections[0].isHeld && !row.teeOffSections[0].bookings?.length)
      possible.add(row.teeTime.slice(11, 16));
  }
  return possible;
}
