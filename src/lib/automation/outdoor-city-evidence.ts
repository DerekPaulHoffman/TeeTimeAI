import { z } from "zod";

// Older receipts only describe the two-player search. A missing reason must
// never become an assertion that the provider returned an empty calendar.
export const cityNoMatch = z.enum(["NO_TIMES", "OTHER_PARTIES", "OUTSIDE_HOURS"]);
export type CityNoMatch = z.infer<typeof cityNoMatch>;

export const cityCalendarObservation = z.object({
  day: z.iso.date(),
  emptyDay: z.iso.date().optional(),
  status: z.enum(["IDENTITY_UNCONFIRMED", "UNCONFIRMED", "NO_OPENINGS", "OPENINGS"]),
  reason: cityNoMatch.optional(),
  firstReason: cityNoMatch.optional(),
}).strict().refine(c =>
  (!c.reason || c.status === "NO_OPENINGS") &&
  (!c.firstReason || !!c.emptyDay) &&
  (!c.emptyDay || ((c.status === "NO_OPENINGS" || c.status === "OPENINGS") &&
    Date.parse(c.day) - Date.parse(c.emptyDay) === 86400000)));
export type CityCalendarObservation = z.infer<typeof cityCalendarObservation>;

function noMatchMessage(dates: string, reason?: CityNoMatch) {
  switch (reason) {
    case "NO_TIMES": return "No tee times listed on " + dates + ".";
    case "OTHER_PARTIES": return "No times for two players. Times listed for other party sizes on " + dates + ".";
    case "OUTSIDE_HOURS": return "Two-player times only outside 6 a.m. to 5 p.m. local time on " + dates + ".";
    default: return "No two-player openings from 6 a.m. to 5 p.m. local time on " + dates + ".";
  }
}

export function cityCalendarMessage({day, status, emptyDay, reason, firstReason}: CityCalendarObservation) {
  if (status === "IDENTITY_UNCONFIRMED") return "The provider listing could not be matched to this course.";
  if (status === "UNCONFIRMED") return "The provider could not confirm a calendar for " + day + ".";
  if (status === "NO_OPENINGS" && emptyDay && reason === firstReason)
    return noMatchMessage(emptyDay + (reason === "OTHER_PARTIES" || reason === "OUTSIDE_HOURS" ? " and " : " or ") + day, reason);
  const first = emptyDay ? noMatchMessage(emptyDay, firstReason) + " " : "";
  return first + (status === "NO_OPENINGS" ? noMatchMessage(day, reason)
    : "The provider listed openings for " + day + ". Monitoring still needs verification.");
}
