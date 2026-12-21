import {
  fetchAgilysysTeeSheet,
  isAgilysysMetadata
} from "@/lib/adapters/agilysys";
import { fetchCpsTeeSheet, isCpsMetadata } from "@/lib/adapters/cps";
import { fetchChelseaTeeSheet, isChelseaMetadata } from "@/lib/adapters/chelsea";
import {
  fetchChronogolfSlots,
  isChronogolfMetadata
} from "@/lib/adapters/chronogolf";
import {
  fetchClubCaddieTeeSheet,
  isClubCaddieMetadata
} from "@/lib/adapters/clubcaddie";
import { fetchForeupTeeSheet, isForeupMetadata } from "@/lib/adapters/foreup";
import { readForeupStandardPublicSchedule } from "@/lib/automation/foreup-public-configuration";
import { fetchGolfBackTeeSheet, isGolfBackMetadata } from "@/lib/adapters/golfback";
import { fetchGolfGeekTeeSheet, isGolfGeekMetadata } from "@/lib/adapters/golf-geek";
import { fetchGolfNowTeeSheet, isGolfNowMetadata } from "@/lib/adapters/golfnow";
import { fetchQuick18TeeSheet, isQuick18Metadata } from "@/lib/adapters/quick18";
import {
  fetchGolfWithAccessTeeSheet,
  isGolfWithAccessMetadata
} from "@/lib/adapters/golf-with-access";
import { fetchTeeItUpTeeSheet, isTeeItUpMetadata } from "@/lib/adapters/teeitup";
import { fetchTeesnapTeeSheet, isTeesnapMetadata } from "@/lib/adapters/teesnap";
import { fetchWebTracTeeSheet, isWebTracMetadata } from "@/lib/adapters/webtrac";
import { fetchTeeQuest, isTeeQuestMetadata } from "@/lib/adapters/teequest";
import { fetchWhooshTeeSheet, isWhooshMetadata } from "@/lib/adapters/whoosh";
import {
  fetchSupremeGolfTeeSheet,
  isSupremeGolfMetadata
} from "@/lib/adapters/supreme-golf";
import {
  resolveProviderCapability,
  type ExternalDetectedPlatform
} from "@/lib/automation/provider-capabilities";
import {
  getBookingWindowFromEvidence,
  type BookingWindowEvidence,
} from "@/lib/courses/booking-window";
import type { TeeTimeSlot } from "@/lib/tee-times/matching";
import type { CourseCandidate } from "@/lib/places/google";
import { detectAndSaveFacilityCourses } from "@/lib/courses/detect-and-save-facility";
import type { DetectedFacility } from "@/lib/courses/shared-facility-detection";
import { readSharedFacilityScope } from "@/lib/courses/shared-facility-scope";

export type AutomationCourseProviderRead = {
  id: string;
  name: string;
  address?: string | null;
  timeZone: string;
  website: string | null;
  detectedBookingUrl: string | null;
  providerFamilyKey: string;
  detectedPlatform: ExternalDetectedPlatform;
  bookingMetadata: unknown;
  bookingWindowEvidenceUrl: string | null;
};

export type CourseTeeSheetResult = {
  reservationsPaused?: boolean;
  facilityCourses?: CourseCandidate[];
  slots: TeeTimeSlot[];
  targetDateStatus: "OPEN" | "NOT_OPEN" | "UNKNOWN";
  bookingWindowEvidence: BookingWindowEvidence | null;
};

export async function fetchCourseTeeSheet(
  course: AutomationCourseProviderRead,
  date: Date,
  players: number,
  discoverBookingWindow: boolean,
  options: { onSharedFacilityDetected?: (courseId: string, detection: DetectedFacility) => void } = {}
): Promise<CourseTeeSheetResult> {
  const result = await readCourseTeeSheet(course, date, players, discoverBookingWindow, options);
  if (result.targetDateStatus === "OPEN") return result;

  const bookingWindow = result.bookingWindowEvidence
    ? getBookingWindowFromEvidence(date, course.timeZone, result.bookingWindowEvidence)
    : null;
  if (bookingWindow && bookingWindow.opensAt.getTime() > Date.now()) {
    return { ...result, targetDateStatus: "NOT_OPEN" };
  }
  throw new Error("Provider returned an invalid response for confirming availability on the requested date");
}

async function readCourseTeeSheet(
  course: AutomationCourseProviderRead,
  date: Date,
  players: number,
  discoverBookingWindow: boolean,
  options: { onSharedFacilityDetected?: (courseId: string, detection: DetectedFacility) => void },
): Promise<CourseTeeSheetResult> {
  const providerFamily = resolveProviderCapability(course).providerFamilyKey;
  if (providerFamily === "FOREUP" && isForeupMetadata(course.bookingMetadata)) {
    if (!course.name) throw new Error("ForeUP course identity could not be verified");
    const metadata = course.bookingWindowEvidenceUrl
      ? {
          ...course.bookingMetadata,
          bookingWindowEvidenceUrl: course.bookingWindowEvidenceUrl
        }
      : course.bookingMetadata;
    const publicSchedule = await readForeupStandardPublicSchedule({
      bookingUrl: metadata.bookingBaseUrl,
      courseName: course.name,
      scheduleId: metadata.scheduleId,
      bookingClassId: metadata.bookingClassId,
      timeZone: course.timeZone,
      date,
    });
    if (!publicSchedule) throw new Error("ForeUP Standard Public class could not be verified");
    const result = await fetchForeupTeeSheet({
      courseId: course.id,
      date,
      players,
      metadata: { ...metadata, bookingClassId: publicSchedule.bookingClassId,
        bookingBaseUrl: publicSchedule.bookingBaseUrl },
      discoverBookingWindow: discoverBookingWindow && !publicSchedule.calendarOnly && !publicSchedule.groupedPublic,
      requireMatchingIds: true,
    });
    if (publicSchedule.groupedPublic && publicSchedule.pairedCalendar) {
      const other = await fetchForeupTeeSheet({
        courseId: course.id, date, players, metadata: { ...metadata, ...publicSchedule.pairedCalendar },
        discoverBookingWindow: false, requireMatchingIds: true,
      });
      return { ...result, slots: [...result.slots, ...other.slots].sort((a,b) => a.startsAt.localeCompare(b.startsAt)) };
    }
    if (publicSchedule.calendarOnly) {
      if (publicSchedule.pairedCalendar) {
        await fetchForeupTeeSheet({
          courseId: course.id, date, players, metadata: { ...metadata, ...publicSchedule.pairedCalendar },
          discoverBookingWindow: false, requireMatchingIds: true,
        });
      }
      return { ...result, slots: [], reservationsPaused: true };
    }
    const detection = publicSchedule.detectedFacility;
    if (!detection || detection.courses.length < 2 && !readSharedFacilityScope(course.bookingMetadata, course.id)?.detectionMethod) return result;
    if (options.onSharedFacilityDetected) {
      options.onSharedFacilityDetected(course.id, detection);
      return result;
    }
    const members = await detectAndSaveFacilityCourses(course.id, detection);
    return members === undefined ? result : { ...result, facilityCourses: members };
  }
  if (providerFamily === "TEEITUP" && isTeeItUpMetadata(course.bookingMetadata)) {
    return fetchTeeItUpTeeSheet({
      courseId: course.id,
      date,
      players,
      timeZone: course.timeZone,
      metadata: course.bookingMetadata
    });
  }
  if (
    providerFamily === "CHRONOGOLF" &&
    isChronogolfMetadata(course.bookingMetadata)
  ) {
    return fetchChronogolfSlots({
      courseId: course.id,
      date,
      players,
      metadata: course.bookingMetadata
    }).then((slots) => ({
      slots,
      targetDateStatus: "OPEN" as const,
      bookingWindowEvidence: null
    }));
  }
  if (providerFamily === "CPS" && isCpsMetadata(course.bookingMetadata)) {
    return fetchCpsTeeSheet({
      courseId: course.id,
      date,
      players,
      timeZone: course.timeZone,
      metadata: course.bookingMetadata,
      discoverBookingWindow
    });
  }
  if (providerFamily === "CHELSEA" && isChelseaMetadata(course.bookingMetadata)) {
    return fetchChelseaTeeSheet({
      courseId: course.id,
      date,
      players,
      timeZone: course.timeZone,
      metadata: course.bookingMetadata
    });
  }
  if (providerFamily === "GOLFBACK" && isGolfBackMetadata(course.bookingMetadata)) {
    return fetchGolfBackTeeSheet({
      courseId: course.id,
      date,
      players,
      timeZone: course.timeZone,
      metadata: course.bookingMetadata,
      discoverBookingWindow
    });
  }
  if (providerFamily === "GOLF_GEEK" && isGolfGeekMetadata(course.bookingMetadata)) {
    return fetchGolfGeekTeeSheet({
      courseId: course.id,
      date,
      players,
      metadata: course.bookingMetadata,
      discoverBookingWindow
    });
  }
  if (providerFamily === "GOLFNOW" && isGolfNowMetadata(course.bookingMetadata)) {
    return fetchGolfNowTeeSheet({
      courseId: course.id,
      date,
      players,
      metadata: course.bookingMetadata
    });
  }
  if (providerFamily === "QUICK18" && isQuick18Metadata(course.bookingMetadata)) {
    return fetchQuick18TeeSheet({
      courseId: course.id,
      date,
      players,
      metadata: course.bookingMetadata
    });
  }
  if (
    providerFamily === "AGILYSYS" &&
    isAgilysysMetadata(course.bookingMetadata)
  ) {
    return fetchAgilysysTeeSheet({
      courseId: course.id,
      date,
      players,
      metadata: course.bookingMetadata
    });
  }
  if (providerFamily==="TEEQUEST" && isTeeQuestMetadata(course.bookingMetadata)) {
    if(course.detectedBookingUrl!==course.bookingMetadata.bookingBaseUrl ||
      course.name?.toLowerCase().replace(/ golf course$/,"")!==course.bookingMetadata.label.split(" - ")[0].toLowerCase())
      throw Error("TeeQuest course mismatch");
    return fetchTeeQuest({courseId:course.id,date,players,metadata:course.bookingMetadata});
  }
  if (
    providerFamily === "GOLF_WITH_ACCESS" &&
    isGolfWithAccessMetadata(course.bookingMetadata)
  ) {
    return fetchGolfWithAccessTeeSheet({
      courseId: course.id,
      date,
      players,
      metadata: course.bookingMetadata
    });
  }
  if (providerFamily === "WEBTRAC" && isWebTracMetadata(course.bookingMetadata)) {
    return fetchWebTracTeeSheet({
      courseId: course.id,
      date,
      players,
      metadata: course.bookingMetadata,
      discoverBookingWindow
    });
  }
  if (
    providerFamily === "CLUB_CADDIE" &&
    isClubCaddieMetadata(course.bookingMetadata)
  ) {
    return fetchClubCaddieTeeSheet({
      courseId: course.id,
      date,
      players,
      metadata: course.bookingMetadata
    });
  }
  if (providerFamily === "TEESNAP" && isTeesnapMetadata(course.bookingMetadata)) {
    return fetchTeesnapTeeSheet({
      courseId: course.id,
      date,
      players,
      metadata: course.bookingMetadata,
      ...(course.address && course.detectedBookingUrl === course.bookingMetadata.bookingBaseUrl
        ? { savedCourse: { address: course.address, timeZone: course.timeZone } }
        : {}),
      discoverBookingWindow
    });
  }
  if (providerFamily === "WHOOSH" && isWhooshMetadata(course.bookingMetadata)) {
    return fetchWhooshTeeSheet({
      courseId: course.id,
      date,
      players,
      timeZone: course.timeZone,
      metadata: course.bookingMetadata,
      discoverBookingWindow
    });
  }
  if (
    providerFamily === "SUPREME_GOLF" &&
    isSupremeGolfMetadata(course.bookingMetadata)
  ) {
    return fetchSupremeGolfTeeSheet({
      courseId: course.id,
      date,
      players,
      metadata: course.bookingMetadata
    });
  }
  return Promise.resolve({
    slots: [],
    targetDateStatus: "UNKNOWN",
    bookingWindowEvidence: null
  });
}
