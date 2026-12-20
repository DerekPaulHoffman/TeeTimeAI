import {
  getUnavailableAlertCoverageCopy,
  resolveBookingAccessMode,
  type BookingAccessMode,
  type BookingMethod
} from "@/lib/courses/intelligence";

export function getCourseGuideTitle(name: string) {
  return /\bcourse$/i.test(name) ? `${name} Guide` : `${name} Course Guide`;
}

type BookingWindowCourse = {
  bookingWindowDaysAhead: number | null;
  bookingReleaseTimeLocal: string | null;
  bookingWindowEvidenceUrl: string | null;
  detectedBookingUrl: string | null;
  website: string | null;
};

export function getInPersonOrContactGuidance(
  course: Parameters<typeof resolveBookingAccessMode>[0] & Pick<BookingWindowCourse, "website" | "detectedBookingUrl">
) {
  const mode = resolveBookingAccessMode(course);
  if (mode !== "WALK_IN" && mode !== "PHONE_ONLY" && mode !== "CONTACT_COURSE") return null;

  const sourceUrl = course.detectedBookingUrl ?? course.website;
  const source = { sourceUrl, sourceLabel: sourceUrl ? "View official course details" : null };
  switch (mode) {
    case "WALK_IN":
      return { ...source, title: "Walk-in play", copy: "Check in at the course in person. Confirm hours and access requirements before you go." };
    case "PHONE_ONLY":
      return { ...source, title: "Call the course", copy: "Call the course to check available times and make a reservation." };
    case "CONTACT_COURSE":
      return { ...source, title: "Contact the course", copy: "Contact the course directly to check availability and ask how to arrange your round." };
  }
}

export function getBookingWindowPresentation(course: BookingWindowCourse) {
  const officialBookingUrl = course.detectedBookingUrl ?? course.website;
  if (course.bookingWindowDaysAhead === null) {
    return {
      title: "Advance booking schedule",
      copy: officialBookingUrl
        ? "Confirm on the official booking page."
        : "Confirm availability and booking rules directly with the course.",
      sourceUrl: officialBookingUrl,
      sourceLabel: officialBookingUrl ? "Open the official booking page" : null
    };
  }

  const time = course.bookingReleaseTimeLocal
    ? ` at ${formatCourseLocalTime(course.bookingReleaseTimeLocal)} course-local time`
    : "";
  const evidenceUrl = course.bookingWindowEvidenceUrl ?? officialBookingUrl;
  return {
    title: `${course.bookingWindowDaysAhead}-day booking window`,
    copy: `Public tee times open up to ${course.bookingWindowDaysAhead} ${course.bookingWindowDaysAhead === 1 ? "day" : "days"} ahead${time}. Check the official booking page for current availability and any player-specific rules.`,
    sourceUrl: evidenceUrl,
    sourceLabel: evidenceUrl ? "View official booking details" : null
  };
}

export function saturdayBookingExample(course: BookingWindowCourse) {
  const days = course.bookingWindowDaysAhead;
  if (days === null || !Number.isInteger(days) || days < 0) return null;
  const weekday = ["Saturday", "Friday", "Thursday", "Wednesday", "Tuesday", "Monday", "Sunday"][days % 7];
  const weeks = Math.floor(days / 7);
  const when = days === 0 ? "on the day of play"
    : days % 7 === 0 ? `on Saturday, ${weeks} ${weeks === 1 ? "week" : "weeks"} earlier`
    : `on ${weekday}, ${days} ${days === 1 ? "day" : "days"} before your round`;
  const time = course.bookingReleaseTimeLocal ? ` at ${formatCourseLocalTime(course.bookingReleaseTimeLocal)} local time` : "";
  return `For a Saturday round, check the official booking page ${when}${time}.`;
}

function formatCourseLocalTime(value: string) {
  const match = value.match(/^(\d{2}):(\d{2})$/);
  if (!match) return value;
  const hour = Number(match[1]);
  const minute = match[2];
  if (hour > 23) return value;
  const displayHour = hour % 12 || 12;
  const meridiem = hour < 12 ? "a.m." : "p.m.";
  return `${displayHour}:${minute} ${meridiem}`;
}

export function getPublicFacilityFacts(facts: string[]) {
  return facts
    .filter((fact) => !/tee times?.*(?:days? ahead|reserved .* days|advance-booking)/i.test(fact))
    .map((fact) => {
      const directFact = fact
        .replace(/^The official site describes the course as /i, "The course is ")
        .replace(/^The official course policy describes (.+) as (.+)$/i, "$1 is $2")
        .replace(/^The course describes itself as /i, "The course is ")
        .replace(/^(.+?) identifies itself as /i, "$1 is ");
      return `${directFact.charAt(0).toUpperCase()}${directFact.slice(1)}`;
    });
}

export function getUnsupportedAlertCopy(
  reason: string,
  bookingAccessMode?: BookingAccessMode | string | null,
  bookingMethod?: BookingMethod | null
) {
  if (reason === "TEMPORARILY_UNAVAILABLE") {
    return "Tee Time Spot cannot check this course right now. Check with the course for current availability.";
  }
  return getUnavailableAlertCoverageCopy({
    automationReason: reason,
    bookingAccessMode,
    bookingMethod
  });
}
