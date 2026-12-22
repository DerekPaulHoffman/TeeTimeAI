"use client";

import type { SearchMode } from "@/lib/searches/search-mode";
import { getFacilityCourses, courseSelectionKey } from "@/lib/courses/shared-facility";
import { FacilityCourseRows } from "@/components/facility-course-rows";
import { CourseNameWithFavorite, FavoriteCourses, FavoriteCoursesProvider, RankedAlertCourses } from "@/components/favorite-courses";
import { CourseCheckSpinner } from "@/components/course-check-spinner";

import Image from "next/image";
import Link from "next/link";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode
} from "react";
import type * as Leaflet from "leaflet";
import {
  Bell,
  BookOpenText,
  Check,
  CircleAlert,
  CircleCheck,
  CircleDollarSign,
  ExternalLink,
  Flag,
  LogIn,
  MapPin,
  MapPinned,
  Plus,
  Search,
  Star,
  X
} from "lucide-react";

import {
  getMinimumSearchDateInputValue,
  getNextSearchDateRolloverAt,
  getNextSaturdayDateInputValue,
  reconcileFutureSearchDateInputValue
} from "@/lib/dates/local-date";
import {
  getAlertSupportDescription,
  getAlertSupportLabel,
  isManualOnlyAlertSupport
} from "@/lib/courses/intelligence";
import {
  getCourseHeadlineHoleCount,
  getCourseLayoutCompatibility,
  getCourseLayoutLabel,
  type CourseLayoutHoleCount
} from "@/lib/courses/course-layout";
import { InviteGolfBuddy } from "@/components/invite-golf-buddy";
import { recordSignInReturn, trackWebsiteEvent } from "@/lib/engagement/client";
import { referralHeaders } from "@/lib/engagement/discovery-source";
import { fireAlertCreatedConfetti } from "@/lib/celebration/alert-confetti";
import {
  detectSyntheticMultiCycle,
  detectWebsiteTrafficClass,
  WEBSITE_SYNTHETIC_MULTI_CYCLE_HEADER,
  WEBSITE_TRAFFIC_CLASS_HEADER
} from "@/lib/engagement/traffic-class";
import { getGoogleMapsSearchUrl } from "@/lib/maps";
import { CURRENT_LOCATION_LABEL } from "@/lib/places/location-input";
import type { CourseCandidate } from "@/lib/places/google";
import { formatAlertDates } from "@/lib/searches/alert-dates";
import { KnownTeeTimes, SimulatorSessions, filterVisibleTeeTimes, useKnownTeeTimes, useCourseTimeChecks, CourseTimeCheckStatus, type CourseTimeCheck } from "@/components/known-tee-times";
import { filterVisibleSimulatorSessions } from "@/lib/simulators/public-sessions";
import { CourseStatusEmoji } from "@/components/course-status-emoji";
import { SearchPageHeader } from "@/components/search-page-header";
import { getDashboardCourseAction } from "@/lib/searches/dashboard-course-action";
import type { KnownTeeTime } from "@/lib/courses/known-tee-times";
import {
  DEFAULT_COURSE_SEARCH_RADIUS_MILES,
  MAX_COURSE_SEARCH_RADIUS_MILES,
  MAX_SIMULATOR_SEARCH_RADIUS_MILES,
  milesToMeters
} from "@/lib/places/radius";
import {
  getHeadlineCoursePrice,
  type CoursePriceEstimate,
  type CoursePriceRange
} from "@/lib/pricing/course-prices";
import {
  DEFAULT_SEARCH_CADENCE_MINUTES,
  MAX_ADDITIONAL_ALERT_EMAILS,
  MAX_QUEUED_SEARCHES_PER_USER
} from "@/lib/validation/search-constraints";
import { buildSearchSavedMessage } from "@/lib/searches/monitoring-copy";
import { clearCourseMonitoringEvidence, hasReadyAutomaticMonitoring } from "@/lib/places/course-monitoring-evidence";
import {
  isAdditionalAlertEmailValid,
  normalizeAdditionalAlertEmails
} from "@/lib/searches/additional-emails";
import {
  clearSearchDraft,
  readSearchDraft,
  storeSearchDraft
} from "@/lib/searches/search-draft";
import {
  consumeSearchPrefill,
  readSearchPrefillFromUrl
} from "@/lib/searches/search-prefill";
import {
  DEFAULT_COURSE_LAYOUT_FILTER,
  TeeTimeSearchControls,
  formatCompactTimeWindow,
  type CourseLayoutFilter
} from "@/components/tee-time-search-controls";
import { DeferredSignInButton } from "@/components/deferred-sign-in-button";
import { openFeedback } from "@/components/open-feedback-button";

type Notice = {
  type: "info" | "success" | "error";
  message: string;
};

const LOCATION_SEARCH_UNAVAILABLE_MESSAGE =
  "We couldn't search that location right now. Please wait a moment and try again.";
const COURSE_DISCOVERY_UNAVAILABLE_MESSAGE =
  "We couldn't load nearby courses right now. Please wait a moment and try again.";
const COURSE_LOOKUP_UNAVAILABLE_MESSAGE =
  "We couldn't look up that course right now. Please wait a moment and try again.";

declare global {
  interface Window {
    gm_authFailure?: () => void;
    google?: GoogleMapsWindow;
    initTeeTimeSpotGoogleMaps?: () => void;
  }
}

type GoogleMapsWindow = {
  maps: GoogleMapsNamespace;
};

type GoogleMapsLatLng = { lat: number; lng: number };

type GoogleMapInstance = {
  fitBounds(bounds: unknown): void;
};

type GoogleMapsNamespace = {
  importLibrary?: (libraryName: "maps" | "marker" | "places") => Promise<unknown>;
  LatLngBounds: new () => {
    extend(position: GoogleMapsLatLng): void;
  };
  Map: new (
    element: HTMLElement,
    options: {
      center: GoogleMapsLatLng;
      clickableIcons?: boolean;
      fullscreenControl?: boolean;
      mapId?: string;
      mapTypeControl?: boolean;
      streetViewControl?: boolean;
      zoom: number;
    }
  ) => GoogleMapInstance;
  Marker: new (options: {
    icon?: {
      fillColor: string;
      fillOpacity: number;
      path: unknown;
      scale: number;
      strokeColor: string;
      strokeWeight: number;
    };
    map: GoogleMapInstance;
    position: GoogleMapsLatLng;
    title: string;
  }) => GoogleMapsClassicMarker;
  InfoWindow: new (options: {
    ariaLabel?: string;
    content?: Node | string;
    maxWidth?: number;
  }) => {
    close(): void;
    open(options: {
      anchor?: GoogleMapsMarker;
      map: GoogleMapInstance;
      shouldFocus?: boolean;
    }): void;
    setContent(content: Node | string): void;
    addListener?: (eventName: string, handler: () => void) => { remove?: () => void };
  };
  SymbolPath?: {
    CIRCLE: unknown;
  };
  marker?: {
    AdvancedMarkerElement: new (options: {
      collisionBehavior?: string;
      gmpClickable?: boolean;
      map: GoogleMapInstance;
      position: GoogleMapsLatLng;
      title: string;
      zIndex?: number;
    }) => GoogleMapsAdvancedMarker;
  };
};

type GoogleMapsAdvancedMarker = {
  append?: (child: Node) => void;
  addListener?: (eventName: string, handler: () => void) => { remove?: () => void };
  map?: GoogleMapInstance | null;
};

type GoogleMapsClassicMarker = {
  addListener?: (eventName: string, handler: () => void) => { remove?: () => void };
  setIcon?: (icon: {
    fillColor: string;
    fillOpacity: number;
    path: unknown;
    scale: number;
    strokeColor: string;
    strokeWeight: number;
  }) => void;
  setMap(map: GoogleMapInstance | null): void;
};

type GoogleMapsMarker = GoogleMapsAdvancedMarker | GoogleMapsClassicMarker;

function formatAlertDate(value: string) {
  const [year, month, day] = value.split("-").map(Number);
  if (!year || !month || !day) {
    return "your selected date";
  }

  return new Intl.DateTimeFormat("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric"
  }).format(new Date(year, month - 1, day, 12));
}

const INITIAL_VISIBLE_COURSE_COUNT = 6;
const COURSE_REVEAL_INCREMENT = 6;
const GOOGLE_MAPS_SCRIPT_CALLBACK = "initTeeTimeSpotGoogleMaps";
const LOCATION_SEARCH_ERROR_ID = "location-search-error";
let googleMapsLoaderPromise: Promise<GoogleMapsNamespace> | null = null;

type SearchCoordinates = { latitude: number; longitude: number };
type AdditionalEmailField = { id: string; value: string };

export type TeeTimeIntakeInitialValues = {
  mode?: SearchMode;
  durationMinutes?: number | null;
  location?: string;
  players?: number;
  date?: string;
  startTime?: string;
  endTime?: string;
  holes?: CourseLayoutFilter;
  radius?: number;
  coordinates?: SearchCoordinates;
};

type IntakeAccountState =
  | { status: "loading" | "signed-out" | "unavailable" | "missing-email" }
  | { status: "signed-in"; email: string };

export function TeeTimeIntake({
  initialValues = {},
  accountEnabled,
  accountEmail,
  accountSignedIn = false,
  clerkPublishableKey,
  simulatorEnabled = false,
  showPageHeader = false
}: {
  initialValues?: TeeTimeIntakeInitialValues;
  accountEnabled: boolean;
  accountEmail?: string;
  accountSignedIn?: boolean;
  clerkPublishableKey?: string;
  simulatorEnabled?: boolean;
  showPageHeader?: boolean;
}) {
  return (
    <FavoriteCoursesProvider
      enabled={Boolean(accountEnabled && accountSignedIn && accountEmail)}
      key={accountSignedIn && accountEnabled ? accountEmail : undefined}
    >
      <TeeTimeIntakeContent
        initialValues={initialValues}
        simulatorEnabled={simulatorEnabled}
        showPageHeader={showPageHeader}
        accountState={
          !accountEnabled
            ? { status: "unavailable" }
            : !accountSignedIn
              ? { status: "signed-out" }
              : accountEmail
                ? { status: "signed-in", email: accountEmail }
                : { status: "missing-email" }
        }
        clerkPublishableKey={clerkPublishableKey}
      />
    </FavoriteCoursesProvider>
  );
}

function TeeTimeIntakeContent({
  initialValues,
  accountState,
  clerkPublishableKey,
  simulatorEnabled = false,
  showPageHeader = false
}: {
  initialValues: TeeTimeIntakeInitialValues;
  accountState: IntakeAccountState;
  clerkPublishableKey?: string;
  simulatorEnabled?: boolean;
  showPageHeader?: boolean;
}) {
  const [mode, setMode] = useState<SearchMode>(simulatorEnabled && initialValues.mode === "SIMULATOR" ? "SIMULATOR" : "OUTDOOR");
  const [durationMinutes, setDurationMinutes] = useState<number | null>(initialValues.durationMinutes ?? null);
  const [locationText, setLocationText] = useState(initialValues.location ?? "");
  const maxRadiusMiles = mode === "SIMULATOR" ? MAX_SIMULATOR_SEARCH_RADIUS_MILES : MAX_COURSE_SEARCH_RADIUS_MILES;
  const [searchRadiusMiles, setSearchRadiusMiles] = useState(
    initialValues.radius ?? DEFAULT_COURSE_SEARCH_RADIUS_MILES
  );
  const accountEmail = accountState.status === "signed-in" ? accountState.email : "";
  useEffect(() => {
    if (accountState.status === "signed-in") recordSignInReturn();
  }, [accountState.status]);
  const locationRecorded = useRef(false);
  const alertEmail = accountEmail;
  const [date, setDate] = useState(
    () => initialValues.date ?? (simulatorEnabled && initialValues.mode === "SIMULATOR"
      ? getMinimumSearchDateInputValue()
      : getNextSaturdayDateInputValue())
  );
  const [dates, setDates] = useState<string[]>();
  const dateSummary = dates ? formatAlertDates(dates) : formatAlertDate(date);
  const [minSearchDate, setMinSearchDate] = useState(() =>
    getMinimumSearchDateInputValue()
  );
  const [startTime, setStartTime] = useState(initialValues.startTime ?? "09:00");
  const [endTime, setEndTime] = useState(
    initialValues.endTime === "24:00" && mode === "OUTDOOR" ? "23:59" : initialValues.endTime ?? "18:00"
  );
  const [players, setPlayers] = useState(initialValues.players ?? 4);
  const [additionalEmailFields, setAdditionalEmailFields] = useState<AdditionalEmailField[]>([
    { id: "additional-recipient-1", value: "" }
  ]);
  const [holeFilter, setHoleFilter] = useState<CourseLayoutFilter>(
    initialValues.holes ?? DEFAULT_COURSE_LAYOUT_FILTER
  );
  const [courses, setCourses] = useState<CourseCandidate[]>([]);
  const [searchCoordinates, setSearchCoordinates] = useState<SearchCoordinates | null>(
    initialValues.coordinates ?? null
  );
  const [visibleCourseCount, setVisibleCourseCount] = useState(INITIAL_VISIBLE_COURSE_COUNT);
  const [selected, setSelected] = useState<CourseCandidate[]>([]);
  // Browser drafts are shared across sign-ins. Never restore a private shortlist there.
  const [usingFavorites, setUsingFavorites] = useState(false);
  const selectedTimeZones = useMemo(
    () => selected.map((course) => course.timeZone),
    [selected]
  );
  const [courseLookupQuery, setCourseLookupQuery] = useState("");
  const [submittedCourseLookupQuery, setSubmittedCourseLookupQuery] = useState("");
  const [courseLookupResults, setCourseLookupResults] = useState<CourseCandidate[]>([]);
  const [checkRevision, setCheckRevision] = useState(0);
  const updateDetectedFacility = useCallback((id: string, members: CourseCandidate[]) => {
    const update = (previous: CourseCandidate[]) => {
      let changed = false;
      const next = previous.map(course => {
        if (course.courseId !== id) return course;
        const enriched = members.map(member => ({ ...member, photoReference: course.photoReference,
          photoAttributions: course.photoAttributions, distanceMeters: course.distanceMeters }));
        if (JSON.stringify(course.facilityCourses ?? []) === JSON.stringify(enriched)) return course;
        changed = true;
        const updated = { ...course };
        if (enriched.length) updated.facilityCourses = enriched; else delete updated.facilityCourses;
        return updated;
      });
      return changed ? next : previous;
    };
    setCourses(update);
    setCourseLookupResults(update);
  }, []);
  const sessionChecks = useCourseTimeChecks(
    mode === "SIMULATOR" ? [...courses, ...courseLookupResults].flatMap(course =>
      course.offeringId && course.monitoringSupport !== "MANUAL_ONLY" ? [course.offeringId] : []) : [],
    date, 1, checkRevision, undefined, { startTime, endTime, durationMinutes },
  );
  const knownTimes = useKnownTeeTimes(
    mode === "SIMULATOR" ? [] : [...courses, ...courseLookupResults].flatMap((course) => course.courseId ? [course.courseId] : []),
    date
  );
  const [courseLookupState, setCourseLookupState] = useState<
    "idle" | "loading" | "success" | "error"
  >("idle");
  const [courseLookupMessage, setCourseLookupMessage] = useState("");
  const [notice, setNotice] = useState<Notice>({
    type: "info",
    message: "Enter a city and state, ZIP code, or street address, or use your current location."
  });
  const [locationInputInvalid, setLocationInputInvalid] = useState(false);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveFailureVisible, setSaveFailureVisible] = useState(false);
  const [venueVerificationUnavailable, setVenueVerificationUnavailable] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [alertLimitReached, setAlertLimitReached] = useState(false);
  const [savedSignature, setSavedSignature] = useState<string | null>(null);
  const [mobileTimeEditorOpen, setMobileTimeEditorOpen] = useState(false);
  const [notificationOpen, setNotificationOpen] = useState(false);
  const [createdAlert, setCreatedAlert] = useState<{
    href: "/dashboard" | `/dashboard?created=${string}`;
    receipt: string;
    message: string;
  } | null>(null);
  const notificationDialogRef = useRef<HTMLDialogElement | null>(null);
  const createdAlertRef = useRef<HTMLDivElement | null>(null);
  const [draftReady, setDraftReady] = useState(false);
  const resultsRef = useRef<HTMLDivElement | null>(null);
  const shouldScrollToResultsRef = useRef(false);
  const nextAdditionalEmailIdRef = useRef(1);
  const reportedCourseLookupMissesRef = useRef(new Set<string>());
  const reportedCourseLookupCandidatesRef = useRef(new Set<string>());
  const shouldRefreshRestoredCoursesRef = useRef(false);
  const dateWasEditedRef = useRef(false);
  const restoreInitial = useRef({ initialValues, mode });
  const transferredPrefillRef = useRef<{ value: ReturnType<typeof consumeSearchPrefill> } | null>(null);
  const discoveryRequestRef = useRef<AbortController | null>(null);
  const lookupRequestRef = useRef<AbortController | null>(null);
  const modeRef = useRef(mode);
  modeRef.current = mode;

  function reconcileDateFromControl(value: string) {
    dateWasEditedRef.current = true;
    setDates(undefined);
    setDate(value);
  }

  function applyAlertDates(values: string[]) {
    dateWasEditedRef.current = true;
    setDate(values[0]);
    setDates(values.length > 1 ? values : undefined);
  }

  useEffect(() => {
    const { mode: initialMode } = restoreInitial.current;
    // Effect replay cancels the first frame; retain its single-use transfer for the next frame.
    if (transferredPrefillRef.current === null) {
      transferredPrefillRef.current = { value: consumeSearchPrefill() ?? readSearchPrefillFromUrl() };
    }
    const transferred = transferredPrefillRef.current.value;
    const transferredHasDetails = transferred && Object.keys(transferred).some(key => key !== "mode");
    const draft = transferredHasDetails ? undefined : readSearchDraft(initialMode);
    const animationFrame = window.requestAnimationFrame(() => {
      if (transferredHasDetails && transferred) {
        if (transferred.location !== undefined) setLocationText(transferred.location);
        if (transferred.radius !== undefined) setSearchRadiusMiles(transferred.radius);
        if (transferred.date !== undefined) setDate(transferred.date);
        if (transferred.startTime !== undefined) setStartTime(transferred.startTime);
        if (transferred.endTime !== undefined) setEndTime(initialMode === "OUTDOOR" && transferred.endTime === "24:00" ? "23:59" : transferred.endTime);
        if (transferred.players !== undefined) setPlayers(transferred.players);
        if (transferred.durationMinutes !== undefined) setDurationMinutes(transferred.durationMinutes);
        if (transferred.holes !== undefined) setHoleFilter(transferred.holes);
        if (transferred.coordinates !== undefined) setSearchCoordinates(transferred.coordinates);
        if (transferred.selectedCourse !== undefined) {
          const restoredCourse = clearCourseMonitoringEvidence(transferred.selectedCourse);
          setSelected([restoredCourse]);
          setNotificationOpen(true);
          setCourses([restoredCourse]);
          shouldRefreshRestoredCoursesRef.current =
            transferred.coordinates !== undefined;
        }
      } else if (draft) {
        if (draft.location !== undefined) setLocationText(draft.location);
        if (draft.radius !== undefined) setSearchRadiusMiles(draft.radius);
        if (draft.dates?.length) applyAlertDates(draft.dates);
        else if (draft.date !== undefined) setDate(draft.date);
        if (draft.startTime !== undefined) setStartTime(draft.startTime);
        if (draft.endTime !== undefined) setEndTime(initialMode === "OUTDOOR" && draft.endTime === "24:00" ? "23:59" : draft.endTime);
        if (draft.players !== undefined) setPlayers(draft.players);
        if (draft.durationMinutes !== undefined) setDurationMinutes(draft.durationMinutes);
        if (draft.holes !== undefined) setHoleFilter(draft.holes);
        if (draft.coordinates !== undefined) setSearchCoordinates(draft.coordinates);
        setCourses(draft.courses.map(clearCourseMonitoringEvidence));
        setSelected(draft.selectedCourses.map(clearCourseMonitoringEvidence));
        setNotificationOpen(draft.selectedCourses.length > 0);
        shouldRefreshRestoredCoursesRef.current =
          draft.coordinates !== undefined && draft.courses.length > 0;
      }

      setDraftReady(true);
    });

    return () => window.cancelAnimationFrame(animationFrame);
  }, []);

  useEffect(() => {
    if (!draftReady || createdAlert) {
      return;
    }

    storeSearchDraft({
      durationMinutes,
      location: locationText,
      radius: searchRadiusMiles,
      date,
      dates,
      startTime,
      endTime,
      players,
      holes: holeFilter,
      coordinates: searchCoordinates ?? undefined,
      courses,
      selectedCourses: usingFavorites ? [] : selected
    }, mode);
  }, [
    courses,
    createdAlert,
    date,
    dates,
    draftReady,
    durationMinutes,
    endTime,
    holeFilter,
    locationText,
    mode,
    players,
    searchCoordinates,
    searchRadiusMiles,
    selected,
    usingFavorites,
    startTime
  ]);

  useEffect(() => {
    if (!draftReady) {
      return;
    }

    let rolloverTimer: number | undefined;

    const synchronizeLocalDate = () => {
      const now = new Date();
      const allowToday = modeRef.current === "SIMULATOR";
      const nextMinimum = getMinimumSearchDateInputValue(now, selectedTimeZones, allowToday);
      setMinSearchDate(nextMinimum);
      if (!dateWasEditedRef.current) {
        setDate((current) =>
          reconcileFutureSearchDateInputValue(current, now, selectedTimeZones, allowToday)
        );
      }
    };

    const scheduleNextRollover = () => {
      const now = new Date();
      const nextLocalDay = getNextSearchDateRolloverAt(now, selectedTimeZones);
      rolloverTimer = window.setTimeout(() => {
        synchronizeLocalDate();
        scheduleNextRollover();
      }, nextLocalDay.getTime() - now.getTime());
    };

    const synchronizeWhenVisible = () => {
      if (document.visibilityState === "visible") {
        synchronizeLocalDate();
      }
    };

    synchronizeLocalDate();
    scheduleNextRollover();
    window.addEventListener("focus", synchronizeLocalDate);
    document.addEventListener("visibilitychange", synchronizeWhenVisible);

    return () => {
      if (rolloverTimer !== undefined) {
        window.clearTimeout(rolloverTimer);
      }
      window.removeEventListener("focus", synchronizeLocalDate);
      document.removeEventListener("visibilitychange", synchronizeWhenVisible);
    };
  }, [draftReady, mode, selectedTimeZones]);

  useEffect(() => {
    const dialog = notificationDialogRef.current;
    if (!dialog) return;
    if (notificationOpen && selected.length > 0 && accountState.status !== "signed-out") {
      if (!dialog.open) {
        if (dialog.showModal) dialog.showModal();
        else dialog.setAttribute("open", "");
      }
    } else if (dialog.open) {
      if (dialog.close) dialog.close();
      else dialog.removeAttribute("open");
    }
  }, [notificationOpen, selected.length, accountState.status]);

  useEffect(() => {
    if (createdAlert) {
      createdAlertRef.current?.focus({ preventScroll: true });
      createdAlertRef.current?.scrollIntoView?.({ block: "nearest" });
    }
  }, [createdAlert]);

  const normalizedAdditionalEmails = useMemo(
    () => normalizeAdditionalAlertEmails(
      additionalEmailFields.map((field) => field.value),
      alertEmail
    ),
    [additionalEmailFields, alertEmail]
  );
  const hasInvalidAdditionalEmail = additionalEmailFields.some(
    (field) => !isAdditionalAlertEmailValid(field.value)
  );
  const hasInvalidAlertEmail =
    accountState.status === "signed-in" &&
    (!alertEmail.trim() || !isAdditionalAlertEmailValid(alertEmail));
  const requestedLayoutHoles: CourseLayoutHoleCount | null =
    mode === "SIMULATOR" ? null : holeFilter === "9" ? 9 : holeFilter === "18" ? 18 : null;
  const { filteredCourses, incompatibleCourseCount } = useMemo(() => {
    const radiusMeters = milesToMeters(searchRadiusMiles);
    const withinRadius = courses.filter(
      (course) => course.distanceMeters === undefined || course.distanceMeters <= radiusMeters
    );
    const compatibleOrUnknown = withinRadius.filter(
      (course) =>
        getFacilityCourses(course).some(member => getCourseLayoutCompatibility(member.layoutHoleCounts, requestedLayoutHoles) !== "incompatible")
    );

    const sortedCourses = [...compatibleOrUnknown].sort((a, b) => {
      const aCompatibility = getCourseLayoutCompatibility(
        a.layoutHoleCounts,
        requestedLayoutHoles
      );
      const bCompatibility = getCourseLayoutCompatibility(
        b.layoutHoleCounts,
        requestedLayoutHoles
      );
      const aCompatibilityRank = aCompatibility === "unknown" ? 1 : 0;
      const bCompatibilityRank = bCompatibility === "unknown" ? 1 : 0;
      return (
        aCompatibilityRank - bCompatibilityRank ||
        (mode === "OUTDOOR" ? Number(getFacilityCourses(b).some(hasReadyAutomaticMonitoring)) -
          Number(getFacilityCourses(a).some(hasReadyAutomaticMonitoring)) : 0) ||
        (a.distanceMeters ?? Number.MAX_SAFE_INTEGER) -
          (b.distanceMeters ?? Number.MAX_SAFE_INTEGER)
      );
    });

    return {
      filteredCourses: sortedCourses,
      incompatibleCourseCount: withinRadius.length - compatibleOrUnknown.length
    };
  }, [courses, mode, requestedLayoutHoles, searchRadiusMiles]);
  const courseLookupResultIds = useMemo(
    () => new Set(courseLookupResults.map((course) => course.googlePlaceId)),
    [courseLookupResults]
  );
  const nearbyCourses = useMemo(
    () => filteredCourses.filter((course) => !courseLookupResultIds.has(course.googlePlaceId)),
    [courseLookupResultIds, filteredCourses]
  );
  const displayedCourses = useMemo(
    () => [...courseLookupResults, ...nearbyCourses],
    [courseLookupResults, nearbyCourses]
  );
  const visibleNearbyCourses = useMemo(
    () => nearbyCourses.slice(0, visibleCourseCount),
    [nearbyCourses, visibleCourseCount]
  );
  const hiddenCourseCount = Math.max(nearbyCourses.length - visibleNearbyCourses.length, 0);
  const displayedCourseCount = displayedCourses.length;
  const liveChecks = useCourseTimeChecks(
    mode === "SIMULATOR" ? [] : displayedCourses.flatMap(getFacilityCourses).flatMap(course => course.courseId ? [course.courseId] : []),
    date, players, checkRevision, updateDetectedFacility,
  );
  const searchSignature = useMemo(
    () =>
      JSON.stringify({
        mode,
        durationMinutes: mode === "SIMULATOR" ? durationMinutes : null,
        alertEmail: alertEmail.trim().toLowerCase(),
        date,
        dates,
        startTime,
        endTime,
        players,
        additionalEmails: normalizedAdditionalEmails,
        requestedLayoutHoles,
        courses: selected.map((course, index) => ({
          placeId: course.googlePlaceId,
          offeringId: course.offeringId,
          rank: index + 1
        }))
      }),
    [
      alertEmail,
      durationMinutes,
      date,
      dates,
      endTime,
      normalizedAdditionalEmails,
      mode,
      players,
      requestedLayoutHoles,
      selected,
      startTime
    ]
  );
  const isCurrentSearchSaved = savedSignature === searchSignature;
  const isDateFuture = date >= getMinimumSearchDateInputValue(new Date(), selectedTimeZones, mode === "SIMULATOR");
  const windowMinutes = (Number(endTime.slice(0, 2)) * 60 + Number(endTime.slice(3))) -
    (Number(startTime.slice(0, 2)) * 60 + Number(startTime.slice(3)));
  const isTimeWindowValid = endTime > startTime && (mode === "OUTDOOR" ? endTime !== "24:00" : windowMinutes >= (durationMinutes ?? 30));
  const hasMonitorableCourse = mode === "SIMULATOR" || selected.some(
    (course) => !isManualOnlyAlertSupport(course.alertSupport)
  );
  const incompatibleSelectedCourse = selected.find(
    (course) =>
      getCourseLayoutCompatibility(course.layoutHoleCounts, requestedLayoutHoles) ===
      "incompatible"
  );
  const accessReviewSelectedCourse = selected.find(
    (course) => course.publicAccessStatus === "REVIEW_REQUIRED"
  );
  const saveBlocker = !isDateFuture
    ? "Choose a future date for alerts."
    : !isTimeWindowValid
      ? mode === "SIMULATOR" ? "Choose a window long enough for your simulator session." : "Choose an end time after the start time."
      : hasInvalidAlertEmail
        ? "Enter a valid email for this alert."
      : hasInvalidAdditionalEmail
        ? "Enter a valid email for each additional recipient."
      : incompatibleSelectedCourse && requestedLayoutHoles
        ? `${incompatibleSelectedCourse.name} is verified as ${getCourseLayoutLabel(incompatibleSelectedCourse.layoutHoleCounts)} and cannot be used for an ${requestedLayoutHoles}-hole course search.`
      : accessReviewSelectedCourse
        ? `${accessReviewSelectedCourse.name} needs a course-access review before it can be added to an alert.`
      : selected.length > 0 && !hasMonitorableCourse
        ? "Choose at least one course Tee Time Spot can check automatically."
        : null;

  function selectCurrentLocation() {
    trackWebsiteEvent({ name: "search_step", metadata: { step: "location_requested", mode } });
    setLocationInputInvalid(false);
    if (!navigator.geolocation) {
      setNotice({ type: "error", message: "This browser does not support geolocation." });
      return;
    }

    setLoading(true);
    navigator.geolocation.getCurrentPosition(
      (position) => {
        const coordinates = {
          latitude: position.coords.latitude,
          longitude: position.coords.longitude
        };
        setLocationText(CURRENT_LOCATION_LABEL);
        setSearchCoordinates(coordinates);
        setCourses([]);
        setLoading(false);
        setNotice({
          type: "info",
          message: "Current location selected. Adjust your search details, then select Search."
        });
      },
      () => {
        shouldScrollToResultsRef.current = false;
        setLoading(false);
        setNotice({
          type: "error",
          message:
            "Location access was blocked. Enter a city and state, ZIP code, or street address instead."
        });
      },
      { enableHighAccuracy: true, timeout: 10000 }
    );
  }

  async function discoverFromSearchControls() {
    setSaveFailureVisible(false);
    setVenueVerificationUnavailable(false);
    const validationError = !locationText.trim()
      ? "Enter a city and state, ZIP code, or street address, or use your current location."
      : !isDateFuture
        ? "Choose a future date for your search."
        : !isTimeWindowValid
          ? mode === "SIMULATOR"
            ? "Choose a window long enough for your simulator session."
            : "Choose an end time after the start time."
          : null;
    if (validationError) {
      trackWebsiteEvent({ name: "search_step", metadata: { step: "invalid_search", mode } });
      setSearchError(validationError);
      setLocationInputInvalid(!locationText.trim());
      return;
    }
    setSearchError(null);
    discoveryRequestRef.current?.abort();
    trackWebsiteEvent({ name: "search_step", metadata: { step: "search_started", mode } });
    const controller = new AbortController();
    discoveryRequestRef.current = controller;
    const requestedMode = mode;
    setLoading(true);
    shouldScrollToResultsRef.current = true;

    if (locationText.trim() === CURRENT_LOCATION_LABEL && searchCoordinates) {
      setLocationInputInvalid(false);
      await discoverCourses(searchCoordinates, searchRadiusMiles, requestedMode);
      return;
    }

    let responseStatus: number | undefined;
    try {
      const geocode = await fetch(
        `/api/location/geocode?q=${encodeURIComponent(locationText.trim())}`,
        { signal: controller.signal }
      );
      responseStatus = geocode.status;
      if (!geocode.ok) {
        throw new Error(
          await readApiError(
            geocode,
            LOCATION_SEARCH_UNAVAILABLE_MESSAGE
          )
        );
      }
      const coordinates = (await geocode.json()) as { latitude: number; longitude: number };
      if (controller.signal.aborted || modeRef.current !== requestedMode) return;
      setLocationInputInvalid(false);
      await discoverCourses(coordinates, searchRadiusMiles, requestedMode);
    } catch (error) {
      if (controller.signal.aborted || modeRef.current !== requestedMode) return;
      trackWebsiteEvent({
        name: "course_discovery_failed",
        metadata: {
          radiusMiles: searchRadiusMiles,
          stage: "GEOCODE",
          responseStatus,
          mode: requestedMode
        }
      });
      shouldScrollToResultsRef.current = false;
      setLocationInputInvalid(responseStatus === 400 || responseStatus === 404);
      setNotice({
        type: "error",
        message:
          (responseStatus === 400 || responseStatus === 404) && error instanceof Error
            ? error.message
            : LOCATION_SEARCH_UNAVAILABLE_MESSAGE
      });
      setLoading(false);
    }
  }

  const discoverCourses = useCallback(async (
    coordinates: SearchCoordinates,
    radiusMiles = searchRadiusMiles,
    requestedMode = mode
  ) => {
    discoveryRequestRef.current?.abort();
    const controller = new AbortController();
    discoveryRequestRef.current = controller;
    let responseStatus: number | undefined;
    try {
      const params = new URLSearchParams({
        latitude: String(coordinates.latitude),
        longitude: String(coordinates.longitude),
        radiusMeters: String(milesToMeters(radiusMiles))
      });
      if (requestedMode === "SIMULATOR") params.set("mode", "SIMULATOR");
      const response = await fetch(`/api/courses/discover?${params}`, {
        cache: "no-store", signal: controller.signal
      });
      responseStatus = response.status;
      if (!response.ok) {
        throw new Error(
          await readApiError(
            response,
            COURSE_DISCOVERY_UNAVAILABLE_MESSAGE
          )
        );
      }

      const data = (await response.json()) as { courses: CourseCandidate[]; demo?: boolean };
      if (controller.signal.aborted || modeRef.current !== requestedMode) return;
      data.courses = data.courses.filter(course => requestedMode === "SIMULATOR" ? course.mode === "SIMULATOR" : course.mode !== "SIMULATOR");
      trackWebsiteEvent({
        name: "course_discovery_completed",
        metadata: {
          radiusMiles,
          resultCount: data.courses.length,
          demo: data.demo === true,
          mode: requestedMode
        }
      });
      if (data.courses.length === 0) {
        shouldScrollToResultsRef.current = false;
      }
      setSearchCoordinates(coordinates);
      const freshCourses = sortCoursesByDistance(data.courses);
      const freshCourseByPlaceId = new Map(
        freshCourses.flatMap(course => [[course.googlePlaceId, course] as const, [courseSelectionKey(course), course] as const,
          ...(course.facilityCourses ?? []).map(member => [courseSelectionKey(member), member] as const)])
      );
      setCourses(freshCourses);
      setCheckRevision(value => value + 1);
      setSelected((current) =>
        current
          .map(
            (course) => freshCourseByPlaceId.get(courseSelectionKey(course)) ?? course
          )
          .filter((course) => course.publicAccessStatus !== "REVIEW_REQUIRED")
      );
      setCourseLookupResults((current) =>
        current.map(
          (course) => freshCourses.find(fresh => fresh.googlePlaceId === course.googlePlaceId) ?? course
        )
      );
      setVisibleCourseCount(INITIAL_VISIBLE_COURSE_COUNT);
      setNotice({
        type: "success",
        message: data.demo
          ? "Loaded demo courses. Add Google Places keys for live discovery."
          : `Found ${data.courses.length} ${requestedMode === "SIMULATOR" ? "simulator venues" : "public golf courses"} within ${radiusMiles} miles.`
      });
    } catch {
      if (controller.signal.aborted || modeRef.current !== requestedMode) return;
      trackWebsiteEvent({
        name: "course_discovery_failed",
        metadata: {
          radiusMiles,
          stage: "DISCOVERY",
          responseStatus,
          mode: requestedMode
        }
      });
      shouldScrollToResultsRef.current = false;
      setNotice({
        type: "error",
        message: COURSE_DISCOVERY_UNAVAILABLE_MESSAGE
      });
    } finally {
      if (!controller.signal.aborted && modeRef.current === requestedMode) setLoading(false);
    }
  }, [mode, searchRadiusMiles]);

  function selectMode(nextMode: SearchMode) {
    if (nextMode === mode) return;
    shouldScrollToResultsRef.current = false;
    discoveryRequestRef.current?.abort();
    lookupRequestRef.current?.abort();
    storeSearchDraft({ location: locationText, radius: searchRadiusMiles, date, dates, startTime, endTime, players, durationMinutes,
      holes: holeFilter, coordinates: searchCoordinates ?? undefined, courses, selectedCourses: usingFavorites ? [] : selected }, mode);
    setUsingFavorites(false);
    const nextDraft = readSearchDraft(nextMode);
    const sameLocation = nextDraft?.location === locationText;
    modeRef.current = nextMode;
    setMode(nextMode);
    trackWebsiteEvent({ name: "search_step", metadata: { step: "mode_changed", mode: nextMode } });
    const nextRadius = nextMode === "OUTDOOR" ? Math.min(searchRadiusMiles, MAX_COURSE_SEARCH_RADIUS_MILES) : searchRadiusMiles;
    setSearchRadiusMiles(nextRadius);
    if (nextMode === "SIMULATOR") setDurationMinutes(nextDraft?.durationMinutes ?? null);
    if (nextMode === "OUTDOOR" && nextDraft?.holes !== undefined) setHoleFilter(nextDraft.holes);
    if (nextMode === "OUTDOOR" && endTime === "24:00") setEndTime("23:59");
    const nextUrl = new URL(window.location.href);
    if (nextMode === "SIMULATOR") nextUrl.searchParams.set("mode", "SIMULATOR");
    else nextUrl.searchParams.delete("mode");
    window.history.replaceState(window.history.state, "", nextUrl);
    setCourses(sameLocation && nextDraft ? nextDraft.courses.map(clearCourseMonitoringEvidence) : []);
    setSelected(sameLocation && nextDraft ? nextDraft.selectedCourses.map(clearCourseMonitoringEvidence) : []);
    setCourseLookupResults([]);
    setCourseLookupState("idle");
    setCourseLookupMessage("");
    setVisibleCourseCount(INITIAL_VISIBLE_COURSE_COUNT);
    setNotificationOpen(false);
    setCreatedAlert(null);
    setSavedSignature(null);
    setLoading(false);
    setNotice({ type: "info", message: "Select Search to find nearby locations." });
    if (searchCoordinates) {
      setLoading(true);
      void discoverCourses(searchCoordinates, nextRadius, nextMode);
    }
  }

  useEffect(() => () => { discoveryRequestRef.current?.abort(); lookupRequestRef.current?.abort(); }, []);

  useEffect(() => {
    if (
      !draftReady ||
      !shouldRefreshRestoredCoursesRef.current ||
      !searchCoordinates
    ) {
      return;
    }

    shouldRefreshRestoredCoursesRef.current = false;
    setLoading(true);
    void discoverCourses(searchCoordinates);
  }, [discoverCourses, draftReady, searchCoordinates]);

  function expandEmptySearch() {
    if (!searchCoordinates || searchRadiusMiles >= maxRadiusMiles) {
      return;
    }

    setSearchRadiusMiles(maxRadiusMiles);
    setLoading(true);
    void discoverCourses(searchCoordinates, maxRadiusMiles);
  }

  useEffect(() => {
    if (!shouldScrollToResultsRef.current || courses.length === 0) {
      return;
    }

    shouldScrollToResultsRef.current = false;
    const animationFrame = window.requestAnimationFrame(() => {
      resultsRef.current?.scrollIntoView({
        behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches
          ? "auto"
          : "smooth",
        block: "start"
      });
    });

    return () => window.cancelAnimationFrame(animationFrame);
  }, [courses]);

  async function reportMissingCourseLookup(normalizedQuery: string) {
    const reportKey = `${mode}|${normalizedQuery.toLowerCase()}|${locationText.trim().toLowerCase()}`;
    if (reportedCourseLookupMissesRef.current.has(reportKey)) {
      return true;
    }

    try {
      const response = await fetch("/api/feedback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sentiment: "broken",
          message: `[COURSE_LOOKUP_MISS] ${JSON.stringify({
            mode,
            query: normalizedQuery,
            location: locationText.trim() || undefined,
            latitude: searchCoordinates?.latitude,
            longitude: searchCoordinates?.longitude
          })}`,
          page: "/search#missing-course",
          contactEmail: alertEmail || undefined,
          trafficClass: detectWebsiteTrafficClass()
        })
      });

      if (response.ok) {
        reportedCourseLookupMissesRef.current.add(reportKey);
        return true;
      }
    } catch {
      // The user still gets a useful recovery path when reporting is unavailable.
    }

    return false;
  }

  async function reportCourseLookupCandidate(course: CourseCandidate) {
    if (reportedCourseLookupCandidatesRef.current.has(course.googlePlaceId)) {
      return true;
    }

    try {
      const response = await fetch("/api/feedback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sentiment: "broken",
          message: `[COURSE_LOOKUP_CANDIDATE] Missing course requested for public-course review ${JSON.stringify({
            query: submittedCourseLookupQuery || courseLookupQuery.trim(),
            googlePlaceId: course.googlePlaceId,
            name: course.name,
            address: course.address,
            website: course.website,
            location: locationText.trim() || undefined
          })}`,
          page: "/search#missing-course",
          contactEmail: alertEmail || undefined,
          trafficClass: detectWebsiteTrafficClass()
        })
      });

      if (response.ok) {
        reportedCourseLookupCandidatesRef.current.add(course.googlePlaceId);
        return true;
      }
    } catch {
      // The shortlist still remains in this browser if the review request is unavailable.
    }

    return false;
  }

  async function lookupCourse() {
    lookupRequestRef.current?.abort();
    const controller = new AbortController();
    lookupRequestRef.current = controller;
    const requestedMode = mode;
    const normalizedQuery = courseLookupQuery.trim();
    if (normalizedQuery.length < 2) {
      setCourseLookupState("error");
      setCourseLookupMessage("Enter at least 2 characters from the course name.");
      return;
    }

    setSubmittedCourseLookupQuery(normalizedQuery);
    setCourseLookupResults([]);
    setCourseLookupState("loading");
    setCourseLookupMessage(mode === "SIMULATOR" ? "Looking for matching simulators..." : "Looking for matching golf courses...");

    let responseStatus: number | undefined;
    try {
      const params = new URLSearchParams({ q: normalizedQuery });
      if (requestedMode === "SIMULATOR") params.set("mode", "SIMULATOR");
      if (searchCoordinates) {
        params.set("latitude", String(searchCoordinates.latitude));
        params.set("longitude", String(searchCoordinates.longitude));
      }

      const response = await fetch(`/api/courses/lookup?${params}`, {
        cache: "no-store", signal: controller.signal
      });
      responseStatus = response.status;
      if (!response.ok) {
        throw new Error(
          await readApiError(
            response,
            COURSE_LOOKUP_UNAVAILABLE_MESSAGE
          )
        );
      }
      const data = (await response.json()) as { courses?: CourseCandidate[] };
      if (controller.signal.aborted || modeRef.current !== requestedMode) return;

      const matches = (data.courses ?? []).filter(course => requestedMode === "SIMULATOR" ? course.mode === "SIMULATOR" : course.mode !== "SIMULATOR");
      setCourseLookupResults(matches);
      setCourseLookupState("success");
      const missWasReported = matches.length === 0
        ? await reportMissingCourseLookup(normalizedQuery)
        : false;
      if (controller.signal.aborted || modeRef.current !== requestedMode) return;
      setCourseLookupMessage(
        matches.length === 0
          ? missWasReported
            ? `We couldn't find “${normalizedQuery}” yet. We've logged it for review. Try the full name with the town and state.`
            : `We couldn't find “${normalizedQuery}” yet. Try the full name with the town and state, or use Feedback to let us know.`
          : `${matches.length} ${matches.length === 1 ? "match" : "matches"} found.`
      );
    } catch (error) {
      if (controller.signal.aborted || modeRef.current !== requestedMode) return;
      setCourseLookupResults([]);
      setCourseLookupState("error");
      setCourseLookupMessage(
        responseStatus !== undefined &&
          responseStatus >= 400 &&
          responseStatus < 500 &&
          error instanceof Error
          ? error.message
          : COURSE_LOOKUP_UNAVAILABLE_MESSAGE
      );
    }
  }

  function notifyForCourse(course: CourseCandidate, fromFavorites = false) {
    if (course.publicAccessStatus === "REVIEW_REQUIRED") {
      reportCourseInaccuracy(course);
      return;
    }
    if (getCourseLayoutCompatibility(course.layoutHoleCounts, requestedLayoutHoles) === "incompatible") return;
    setCreatedAlert(null);
    setSavedSignature(null);
    setUsingFavorites(fromFavorites);
    setSelected([course]);
    setAlertLimitReached(false);
    setNotificationOpen(true);
    trackWebsiteEvent({
      name: "course_selection_started",
      metadata: { selectedCourseCount: 1, players, requestedLayoutHoles, mode }
    });
    if (accountState.status === "signed-out") {
      trackWebsiteEvent({
        name: "alert_sign_in_clicked",
        metadata: { selectedCourseCount: 1, players, requestedLayoutHoles, mode }
      });
    }
    if (mode === "OUTDOOR" && course.publicAccessStatus === "UNVERIFIED") {
      void reportCourseLookupCandidate(course);
    }
  }

  function showMoreCourses() {
    setVisibleCourseCount((current) =>
      Math.min(current + COURSE_REVEAL_INCREMENT, nearbyCourses.length)
    );
  }

  function updateAdditionalEmail(id: string, value: string) {
    setAdditionalEmailFields((current) =>
      current.map((field) => (field.id === id ? { ...field, value } : field))
    );
  }

  function addAdditionalEmailField() {
    setAdditionalEmailFields((current) => {
      if (current.length >= MAX_ADDITIONAL_ALERT_EMAILS) {
        return current;
      }

      nextAdditionalEmailIdRef.current += 1;
      return [
        ...current,
        { id: `additional-recipient-${nextAdditionalEmailIdRef.current}`, value: "" }
      ];
    });
  }

  function removeAdditionalEmailField(id: string) {
    setAdditionalEmailFields((current) => {
      const next = current.filter((field) => field.id !== id);
      return next.length > 0
        ? next
        : [{ id: `additional-recipient-${nextAdditionalEmailIdRef.current}`, value: "" }];
    });
  }

  async function saveSearch() {
    if (accountState.status !== "signed-in") {
      setNotice({
        type: "error",
        message: "Sign in or create an account before starting alerts."
      });
      return;
    }

    if (saveBlocker) {
      setNotice({ type: "error", message: saveBlocker });
      return;
    }

    // A background tab's rollover timer may be delayed until after course midnight.
    const saveNow = new Date();
    const currentMinimum = getMinimumSearchDateInputValue(saveNow, selectedTimeZones, mode === "SIMULATOR");
    if (date < currentMinimum) {
      setMinSearchDate(currentMinimum);
      if (!dateWasEditedRef.current) {
        setDate((current) =>
          reconcileFutureSearchDateInputValue(current, saveNow, selectedTimeZones, mode === "SIMULATOR")
        );
      }
      setNotice({ type: "error", message: "Choose a future date for alerts." });
      return;
    }

    if (!alertEmail.trim()) {
      setNotice({ type: "error", message: "Enter the email that should receive tee time alerts." });
      return;
    }

    setSaveFailureVisible(false);
    setVenueVerificationUnavailable(false);
    setAlertLimitReached(false);
    setSaving(true);
    trackWebsiteEvent({ name: "search_step", metadata: { step: "save_started", mode } });
    try {
      const userTimeZone =
        Intl.DateTimeFormat().resolvedOptions().timeZone || "America/New_York";
      const trafficClass = detectWebsiteTrafficClass();
      const syntheticMultiCycle = detectSyntheticMultiCycle(trafficClass);
      const response = await fetch("/api/searches", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          [WEBSITE_TRAFFIC_CLASS_HEADER]: trafficClass,
          ...referralHeaders(),
          ...(syntheticMultiCycle
            ? { [WEBSITE_SYNTHETIC_MULTI_CYCLE_HEADER]: "true" }
            : {})
        },
        body: JSON.stringify({
          mode,
          ...(mode === "SIMULATOR" ? { durationMinutes } : {}),
          date,
          dates,
          startTime,
          endTime,
          userTimeZone,
          players,
          alertEmail: alertEmail.trim().toLowerCase(),
          additionalEmails: normalizedAdditionalEmails,
          requestedLayoutHoles,
          cadenceMinutes: DEFAULT_SEARCH_CADENCE_MINUTES,
          courses: selected.map((course, index) => ({
            ...course,
            rank: index + 1
          }))
        })
      });

      if (!response.ok) {
        const responseBody = (await response.json().catch(() => null)) as { error?: string; retryable?: boolean } | null;
        trackWebsiteEvent({
          name: "search_submission_failed",
          metadata: {
            responseStatus: response.status,
            selectedCourseCount: selected.length,
            players,
            requestedLayoutHoles,
            mode
          }
        });
        if (response.status === 400 && responseBody?.error === `You can keep up to ${MAX_QUEUED_SEARCHES_PER_USER} active or paused searches in the queue.`) {
          setAlertLimitReached(true);
          return;
        }
        if (response.status === 503 && responseBody?.retryable === true) {
          setVenueVerificationUnavailable(true);
        }
        throw new Error(responseBody?.error ?? "Could not save this search. Try again in a moment.");
      }

      trackWebsiteEvent({
        name: "search_submitted",
        metadata: {
          selectedCourseCount: selected.length,
          players,
          requestedLayoutHoles,
          mode
        }
      });
      setSavedSignature(searchSignature);
      const responseBody = (await response.json().catch(() => null)) as {
        search?: { id?: string };
        schedule?: unknown;
      } | null;
      const createdSearchId = responseBody?.search?.id;
      if (createdSearchId) {
        fireAlertCreatedConfetti();
      }
      clearSearchDraft(mode);
      setNotificationOpen(false);
      setCreatedAlert({
        href: createdSearchId
          ? `/dashboard?created=${encodeURIComponent(createdSearchId)}`
          : "/dashboard",
        receipt: `${selected.map(course => course.name).join(", ")} · ${dateSummary} · ${formatCompactTimeWindow(startTime, endTime)} local to each course · ${players} ${players === 1 ? "player" : "players"} · ${alertEmail}`,
        message: responseBody?.schedule === null
          ? "Your alert is saved. The first check is delayed. Follow its progress on your dashboard or check the official site now. You don’t need to save it again."
          : buildSearchSavedMessage(selected)
      });
      setSelected([]);
      setAdditionalEmailFields([{ id: "additional-recipient-1", value: "" }]);
    } catch {
      trackWebsiteEvent({ name: "search_step", metadata: { step: "save_failed", mode } });
      setNotificationOpen(false);
      setSaveFailureVisible(true);
    } finally {
      setSaving(false);
    }
  }

  function reportCourseInaccuracy(course: CourseCandidate) {
    const location = course.address ? ` at ${course.address}` : "";
    openFeedback({
      sentiment: "broken",
      message: `I think ${course.name}${location} is a public golf course because:\n\n`
    });
  }

  return (
    <>
    {showPageHeader ? <SearchPageHeader mode={mode} /> : null}
    <div className="figma-search-experience">
      {searchError ? (
        <div className="alert-failure-toast" id="search-validation-error" role="alert" aria-live="assertive">
          <CircleAlert aria-hidden="true" size={20} />
          <div>
            <strong>Check your search details</strong>
            <p>{searchError}</p>
          </div>
          <button
            aria-label="Dismiss search error"
            className="alert-failure-toast-close"
            onClick={() => {
              setSearchError(null);
              setLocationInputInvalid(false);
            }}
            type="button"
          >
            <X aria-hidden="true" size={16} />
          </button>
        </div>
      ) : null}
      {saveFailureVisible ? (
        <AlertFailureToast
          venueVerificationUnavailable={venueVerificationUnavailable}
          onClose={() => setSaveFailureVisible(false)}
          onSendFeedback={() =>
            openFeedback({
              sentiment: "broken",
              message: `I tried to start an alert for ${selected.map((course) => course.name).join(", ")}, but it did not save.\n\nWhat looked incorrect:\n\n`
            })
          }
        />
      ) : null}
      <TeeTimeSearchControls
        mode={mode}
        simulatorEnabled={simulatorEnabled}
        onModeChange={selectMode}
        durationMinutes={durationMinutes}
        onDurationChange={setDurationMinutes}
        date={date}
        dates={dates}
        onDatesChange={(values) => {
          trackWebsiteEvent({ name: "search_step", metadata: { step: "dates_changed", mode } });
          applyAlertDates(values);
        }}
        endTime={endTime}
        holeFilter={holeFilter}
        isDateFuture={isDateFuture}
        isTimeWindowValid={isTimeWindowValid}
        loading={loading}
        locationErrorId={searchError ? "search-validation-error" : LOCATION_SEARCH_ERROR_ID}
        locationInputInvalid={locationInputInvalid}
        locationText={locationText}
        minSearchDate={minSearchDate}
        mobileTimeEditorOpen={mobileTimeEditorOpen}
        onDateChange={(value) => {
          trackWebsiteEvent({ name: "search_step", metadata: { step: "dates_changed", mode } });
          reconcileDateFromControl(value);
        }}
        onEndTimeChange={(value) => {
          trackWebsiteEvent({ name: "search_step", metadata: { step: "time_changed", mode } });
          setEndTime(value);
        }}
        onHoleFilterChange={value => { selectMode("OUTDOOR"); setHoleFilter(value); }}
        onLocationChange={(value) => {
          if (!locationRecorded.current && value.trim()) {
            locationRecorded.current = true;
            trackWebsiteEvent({ name: "search_step", metadata: { step: "location_entered", mode } });
          }
          setLocationText(value);
          setSearchCoordinates(null);
          setLocationInputInvalid(false);
        }}
        onPlayersChange={setPlayers}
        onRadiusChange={setSearchRadiusMiles}
        onResetFilters={() => {
          setDurationMinutes(null);
          setHoleFilter(DEFAULT_COURSE_LAYOUT_FILTER);
          setSearchRadiusMiles(DEFAULT_COURSE_SEARCH_RADIUS_MILES);
        }}
        onSelectCurrentLocation={selectCurrentLocation}
        onStartTimeChange={(value) => {
          trackWebsiteEvent({ name: "search_step", metadata: { step: "time_changed", mode } });
          setStartTime(value);
        }}
        onSubmit={() => void discoverFromSearchControls()}
        onTimeEditorOpenChange={setMobileTimeEditorOpen}
        players={players}
        searchRadiusMiles={searchRadiusMiles}
        startTime={startTime}
      />

      {dates && <p className="meta" aria-live="polite">
        <strong>{dates.length} dates</strong> · {dateSummary}. Results preview {formatAlertDate(date)}. Your alert checks every selected date.
      </p>}

      {mode === "OUTDOOR" && <FavoriteCourses holes={requestedLayoutHoles}
        onNotify={course => notifyForCourse(course, true)} />}
      <MissingCourseLookup
        mode={mode}
        lookupMessage={courseLookupMessage}
        lookupState={courseLookupState}
        onQueryChange={setCourseLookupQuery}
        onSubmit={() => void lookupCourse()}
        query={courseLookupQuery}
        showVisibleMessage={
          courseLookupState === "error" ||
          courseLookupResults.length === 0 ||
          !courseLookupMessage.endsWith("found.")
        }
      />

      <div className={mode === "SIMULATOR" ? "figma-results-layout is-simulator" : "figma-results-layout"} ref={resultsRef}>
        <div className="figma-results-column">
          {createdAlert ? (
            <div className="alert-created-confirmation" ref={createdAlertRef} role="status" tabIndex={-1}>
              <CircleCheck aria-hidden="true" size={22} />
              <div>
                <strong>Your alert is created</strong>
                <p>{createdAlert.receipt}</p>
                <p>{createdAlert.message}</p>
                <div className="alert-created-actions">
                  <Link href={createdAlert.href} prefetch={false}>View my alerts</Link>
                  <button type="button" onClick={() => {
                    setCreatedAlert(null);
                    const nextCourse = resultsRef.current?.querySelector<HTMLButtonElement>(".figma-add-button");
                    nextCourse?.focus();
                    nextCourse?.scrollIntoView?.({ block: "nearest" });
                  }}>Select more courses</button>
                  <InviteGolfBuddy />
                </div>
              </div>
            </div>
          ) : null}
          {loading ? (
            <div className="figma-results-banner course-search-loading" role="status" aria-atomic="true">
              <CourseCheckSpinner />
              <span><strong>{mode === "SIMULATOR" ? "Searching simulators" : "Searching public courses"}</strong> within {searchRadiusMiles} miles…</span>
            </div>
          ) : mode === "SIMULATOR" && displayedCourseCount === 0 &&
            (courses.length > 0 || courseLookupResults.length > 0 || notice.type === "success") ? (
            <div className="figma-empty-results" role="status" aria-atomic="true">
              <h3>No simulators found within {searchRadiusMiles} miles.</h3>
              <p>
                {searchRadiusMiles < maxRadiusMiles
                  ? `Widen the search to ${maxRadiusMiles} miles, or look up a simulator by name.`
                  : `You searched the full ${maxRadiusMiles}-mile range. Look up a simulator by name and we'll review any miss.`}
              </p>
              {searchCoordinates && searchRadiusMiles < maxRadiusMiles ? (
                <button className="button button-ghost" disabled={loading} onClick={expandEmptySearch} type="button">
                  {loading ? "Searching" : `Search ${maxRadiusMiles} miles`}
                </button>
              ) : null}
            </div>
          ) : courses.length > 0 ? (
            <div className="figma-results-banner" role="status" aria-atomic="true">
              <strong>
                {displayedCourseCount} {mode === "SIMULATOR" ? displayedCourseCount === 1 ? "simulator" : "simulators" : displayedCourseCount === 1 ? "course" : "courses"}
              </strong>{" "}
              near {locationText.trim() || "your location"}{mode === "SIMULATOR"
                ? <>. Can’t find your time? Choose <strong>Notify me</strong> for a free email when a matching bay opens at a supported venue.</>
                : " — choose a course to get notified about openings."}{" "}
              <a className="figma-results-map-link" href="#course-results-map-section">
                Scroll to Google Map
              </a>
              .
            </div>
          ) : courseLookupResults.length > 0 ? (
            <div className="figma-results-banner" role="status" aria-atomic="true">
              <strong>
                {courseLookupResults.length}{" "}
                {mode === "SIMULATOR" ? courseLookupResults.length === 1 ? "simulator" : "simulators" : courseLookupResults.length === 1 ? "course" : "courses"}
              </strong>{" "}
              found by name{mode === "SIMULATOR"
                ? <>. Choose <strong>Notify me</strong> for free email alerts at supported venues.</>
                : " — choose a course to get notified about openings."}
            </div>
          ) : notice.type === "success" ? (
            <div className="figma-empty-results" role="status" aria-atomic="true">
              <h3>No public courses found within {searchRadiusMiles} miles.</h3>
              <p>
                {searchRadiusMiles < maxRadiusMiles
                  ? `Widen the search to ${maxRadiusMiles} miles, or look up a course by name below.`
                  : `You searched the full ${maxRadiusMiles}-mile range. Look up a course by name below and we'll review any miss.`}
              </p>
              {searchRadiusMiles < maxRadiusMiles ? (
                <button
                  className="button button-ghost"
                  disabled={loading}
                  onClick={expandEmptySearch}
                  type="button"
                >
                  {loading ? "Searching" : `Search ${maxRadiusMiles} miles`}
                </button>
              ) : null}
            </div>
          ) : (
            <Notice
              id={locationInputInvalid ? LOCATION_SEARCH_ERROR_ID : undefined}
              notice={notice}
            />
          )}
          {courses.length > 0 && notice.type === "error" ? (
            <Notice
              id={locationInputInvalid ? LOCATION_SEARCH_ERROR_ID : undefined}
              notice={notice}
            />
          ) : null}
          {mode === "OUTDOOR" && courses.length > 0 &&
          filteredCourses.length === 0 &&
          courseLookupResults.length === 0 ? (
            <div className="figma-empty-results">
              <h3>No courses match these filters.</h3>
              <p>Show all nearby courses or expand the distance to keep looking.</p>
              <button
                className="button button-ghost"
                onClick={() => {
                  setHoleFilter("any");
                  setSearchRadiusMiles(50);
                }}
                type="button"
              >
                Expand search
              </button>
            </div>
          ) : null}
          {courseLookupResults.length > 0 ? (
            <>
              <CourseResultsDivider>
                Direct search · &quot;{submittedCourseLookupQuery}&quot;
              </CourseResultsDivider>
              <div
                className="course-list figma-course-list"
                role="list"
                aria-label={mode === "SIMULATOR" ? "Direct simulator matches" : "Direct course matches"}
              >
                {courseLookupResults.map((course) => (
                  <CourseResultCard
                    facilityChecks={liveChecks}
                    course={course}
                    knownTimes={mode === "OUTDOOR" && course.courseId ? knownTimes[course.courseId] ?? [] : []}
                    liveCheck={mode === "SIMULATOR" ? course.offeringId ? sessionChecks[course.offeringId] : { status: "UNAVAILABLE", times: [] } : course.courseId ? liveChecks[course.courseId] : undefined}
                    timeFilters={{ date, startTime, endTime, players, durationMinutes }}
                    key={course.googlePlaceId}
                    onReportInaccuracy={reportCourseInaccuracy}
                    onToggle={notifyForCourse}
                    signInKey={accountState.status === "signed-out" ? clerkPublishableKey : undefined}
                    requestedLayoutHoles={requestedLayoutHoles}
                    selectedIndex={selected.findIndex(
                      (selectedCourse) =>
                        selectedCourse.googlePlaceId === course.googlePlaceId
                    )}
                  />
                ))}
              </div>
            </>
          ) : null}

          {courseLookupResults.length > 0 && nearbyCourses.length > 0 ? (
            <CourseResultsDivider>{mode === "SIMULATOR" ? "Simulators near you" : "Courses near you"}</CourseResultsDivider>
          ) : null}

          {visibleNearbyCourses.length > 0 ? (
            <div className="course-list figma-course-list" role="list" aria-label={mode === "SIMULATOR" ? "Nearby simulators" : "Nearby courses"}>
              {visibleNearbyCourses.map((course) => (
                <CourseResultCard
                  facilityChecks={liveChecks}
                  course={course}
                  knownTimes={mode === "OUTDOOR" && course.courseId ? knownTimes[course.courseId] ?? [] : []}
                  liveCheck={mode === "SIMULATOR" ? course.offeringId ? sessionChecks[course.offeringId] : { status: "UNAVAILABLE", times: [] } : course.courseId ? liveChecks[course.courseId] : undefined}
                  timeFilters={{ date, startTime, endTime, players, durationMinutes }}
                  key={course.googlePlaceId}
                  onReportInaccuracy={reportCourseInaccuracy}
                  onToggle={notifyForCourse}
                  signInKey={accountState.status === "signed-out" ? clerkPublishableKey : undefined}
                  requestedLayoutHoles={requestedLayoutHoles}
                  selectedIndex={selected.findIndex(
                    (selectedCourse) =>
                      selectedCourse.googlePlaceId === course.googlePlaceId
                  )}
                />
              ))}
            </div>
          ) : null}

        {nearbyCourses.length > INITIAL_VISIBLE_COURSE_COUNT ? (
          <div className="course-list-footer">
            <span>
              Showing {visibleNearbyCourses.length} of {nearbyCourses.length} locations
            </span>
            {hiddenCourseCount > 0 ? (
              <button className="button button-ghost" type="button" onClick={showMoreCourses}>
                <Plus size={16} />
                See more locations
              </button>
            ) : null}
          </div>
        ) : null}
        {mode === "OUTDOOR" && courses.length > 0 ? (
          <p className="course-pricing-note">
            <CircleDollarSign size={14} aria-hidden="true" />
            Estimates use last-observed official tee-sheet rates. Hover or focus a price
            for its observation date. Final rates can vary.
          </p>
        ) : null}
        {requestedLayoutHoles && incompatibleCourseCount > 0 ? (
          <p className="course-pricing-note" role="status">
            <Flag size={14} aria-hidden="true" />
            Hiding {incompatibleCourseCount} verified{" "}
            {incompatibleCourseCount === 1 ? "course" : "courses"} without an{" "}
            {requestedLayoutHoles}-hole layout. Unverified courses follow verified matches.
          </p>
        ) : null}
        </div>

      <dialog
        className="notify-alert-dialog"
        ref={notificationDialogRef}
        aria-labelledby="notify-alert-title"
        onCancel={() => setNotificationOpen(false)}
        onClose={() => setNotificationOpen(false)}
      >
        <div className="figma-selected-scroll-content">
          <div className="notify-alert-heading">
            <h2 id="notify-alert-title"><Bell aria-hidden="true" size={20} /> Notify me</h2>
            <button type="button" aria-label="Close notification setup" onClick={() => setNotificationOpen(false)}><X size={20} /></button>
          </div>
          {mode === "OUTDOOR" ? (
            <RankedAlertCourses selected={selected} saving={saving} holes={requestedLayoutHoles}
              onChange={courses => {
                setUsingFavorites(true);
                setSelected(courses);
              }} />
          ) : <p className="notify-course-name">{selected.map(course => course.name).join(", ")}</p>}
        {selected.length > 0 ? (
          <section className="figma-alert-preview" aria-labelledby="alert-preview-title">
            <p id="alert-preview-title">
              {dateSummary} · {formatCompactTimeWindow(startTime, endTime)} ·{" "}
              {players} {players === 1 ? "player" : "players"}
              {mode === "SIMULATOR" ? ` · ${durationMinutes ? `${durationMinutes} min` : "Any session length"}` : ""}.
            </p>
            <small>{mode === "SIMULATOR"
              ? "We’ll email you a link when we find a matching bay at a supported venue. You book directly with the venue."
              : "Matching openings link to the official site. You book direct."}</small>
          </section>
        ) : null}
        {selected.length > 0 ? (
          <label className="figma-alert-email" htmlFor="alertEmail">
            <span>Primary alert email</span>
            <input
              aria-describedby="search-form-guidance"
              aria-invalid={hasInvalidAlertEmail}
              autoComplete="email"
              disabled={accountState.status !== "signed-in"}
              id="alertEmail"
              readOnly
              type="email"
              value={alertEmail}
              placeholder={
                accountState.status === "signed-out"
                  ? "Sign in to use your account email"
                  : "Account email unavailable"
              }
            />
          </label>
        ) : null}
        {selected.length > 0 ? (
          <fieldset className="figma-group-recipients">
            <legend className="sr-only">Alert your group too</legend>
            <div className="figma-group-recipients-heading" aria-hidden="true">
              <strong>Alert your group too</strong>
              <span>
                {normalizedAdditionalEmails.length > 0
                  ? `${normalizedAdditionalEmails.length} added`
                  : "Optional"}
              </span>
            </div>
            <p id="additional-recipient-help">
              Add up to 3 people to receive the same alerts.
            </p>
            <div className="figma-recipient-fields">
              {additionalEmailFields.map((field, index) => (
                <div className="figma-recipient-row" key={field.id}>
                  <input
                    aria-describedby="additional-recipient-help"
                    aria-invalid={!isAdditionalAlertEmailValid(field.value)}
                    aria-label={`Additional recipient ${index + 1}`}
                    autoComplete="email"
                    onChange={(event) => updateAdditionalEmail(field.id, event.target.value)}
                    placeholder="friend@example.com"
                    type="email"
                    value={field.value}
                  />
                  {(additionalEmailFields.length > 1 || field.value.trim()) ? (
                    <button
                      aria-label={`Remove additional recipient ${index + 1}`}
                      onClick={() => removeAdditionalEmailField(field.id)}
                      type="button"
                    >
                      <X size={15} />
                    </button>
                  ) : null}
                </div>
              ))}
            </div>
            <div className="figma-recipient-footer">
              {additionalEmailFields.length < MAX_ADDITIONAL_ALERT_EMAILS ? (
                <button
                  className="figma-add-recipient"
                  onClick={addAdditionalEmailField}
                  type="button"
                >
                  <Plus size={14} />
                  Add another recipient
                </button>
              ) : null}
              <span>
                {normalizedAdditionalEmails.length}/{MAX_ADDITIONAL_ALERT_EMAILS} added
              </span>
            </div>
          </fieldset>
        ) : null}
        </div>
        <div className="figma-alert-action">
          {alertLimitReached ? (
            <p className="alert alert-info" role="alert">
              You already have {MAX_QUEUED_SEARCHES_PER_USER} active or paused alerts. Remove an old alert to make room for this course. <Link href="/dashboard">Manage my alerts</Link>
            </p>
          ) : null}
          {accountState.status === "signed-out" && clerkPublishableKey ? (
            <DeferredSignInButton
              className="button button-primary"
              disabled={Boolean(saveBlocker) || selected.length === 0}
              onClick={() => {
                trackWebsiteEvent({
                  name: "alert_sign_in_clicked",
                  metadata: {
                    selectedCourseCount: selected.length,
                    players,
                    requestedLayoutHoles,
                    mode
                  }
                });
              }}
              publishableKey={clerkPublishableKey}
              returnTo={mode === "SIMULATOR" ? "/search?mode=SIMULATOR" : "/search"}
              style={{ width: "100%" }}
            >
              <LogIn size={17} />
              Sign in to start sending alerts
            </DeferredSignInButton>
          ) : (
            <button
              className="button button-primary"
              type="button"
              onClick={saveSearch}
              disabled={
                accountState.status !== "signed-in" ||
                saving ||
                isCurrentSearchSaved ||
                Boolean(saveBlocker) ||
                selected.length === 0 ||
                !alertEmail.trim()
              }
              style={{ width: "100%" }}
            >
              {saving ? (
                <Bell size={17} />
              ) : isCurrentSearchSaved ? (
                <Check size={17} />
              ) : (
                <Bell size={17} />
              )}
              {accountState.status === "loading"
                ? "Checking your account"
                : accountState.status === "missing-email"
                  ? "Account email required"
                  : accountState.status === "unavailable"
                    ? "Account access unavailable"
                    : saving
                      ? "Starting alerts"
                      : isCurrentSearchSaved
                        ? "Search saved"
                        : "Start getting alerts"}
            </button>
          )}
          <p className="helper" id="search-form-guidance">
            {saveBlocker ??
              (accountState.status === "signed-out"
                ? "Sign in or create an account so you can change, pause, or stop your alerts later."
                : accountState.status === "loading"
                  ? "Checking your account before alerts can be created."
                  : accountState.status === "missing-email"
                    ? "Add a primary email to your account before creating alerts."
                    : accountState.status === "unavailable"
                      ? "Account access is temporarily unavailable, so alerts cannot be created."
                      : "We'll email matching openings. You can manage this alert from My alerts.")}
          </p>
        </div>
      </dialog>
      </div>
      <CourseResultsMap courses={displayedCourses} origin={searchCoordinates} mode={mode} />
    </div>
    </>
  );
}

function AlertFailureToast({
  onClose,
  onSendFeedback,
  venueVerificationUnavailable
}: {
  onClose: () => void;
  onSendFeedback: () => void;
  venueVerificationUnavailable: boolean;
}) {
  return (
    <div className="alert-failure-toast" role="alert" aria-live="assertive">
      <CircleAlert aria-hidden="true" size={20} />
      <div>
        <strong>We couldn&apos;t start your alert</strong>
        <p>
          {venueVerificationUnavailable
            ? "We can't verify this venue right now. Your alert wasn't saved. Please try again later."
            : "Something went wrong, and we're working on it. If anything here looks incorrect, send us feedback."}
        </p>
        <button type="button" onClick={onSendFeedback}>
          <Flag aria-hidden="true" size={14} />
          Send feedback
        </button>
      </div>
      <button
        aria-label="Dismiss alert error"
        className="alert-failure-toast-close"
        onClick={onClose}
        type="button"
      >
        <X aria-hidden="true" size={16} />
      </button>
    </div>
  );
}

function CourseResultsDivider({ children }: { children: ReactNode }) {
  return (
    <div className="course-results-divider">
      <span aria-hidden="true" />
      <p>{children}</p>
      <span aria-hidden="true" />
    </div>
  );
}

function CourseResultCard({
  facilityChecks,
  course,
  knownTimes,
  liveCheck,
  timeFilters,
  onReportInaccuracy,
  onToggle,
  signInKey,
  requestedLayoutHoles,
  selectedIndex
}: {
  facilityChecks: Record<string, CourseTimeCheck>;
  course: CourseCandidate;
  knownTimes: KnownTeeTime[];
  liveCheck?: CourseTimeCheck;
  timeFilters: { date: string; startTime: string; endTime: string; players: number; durationMinutes: number | null };
  onReportInaccuracy: (course: CourseCandidate) => void;
  onToggle: (course: CourseCandidate) => void;
  signInKey?: string;
  requestedLayoutHoles: CourseLayoutHoleCount | null;
  selectedIndex: number;
}) {
  const isSelected = selectedIndex >= 0;
  const isSimulator = course.mode === "SIMULATOR";
  const layoutCompatibility = getCourseLayoutCompatibility(
    course.layoutHoleCounts,
    requestedLayoutHoles
  );
  const isIncompatible = !isSimulator && layoutCompatibility === "incompatible";
  const hasFacilityCourses = !isSimulator && (course.facilityCourses?.length ?? 0) > 1;
  const cardHoleCount = isSimulator || hasFacilityCourses ? null : getCourseHeadlineHoleCount(
    course.layoutHoleCounts,
    course.bookableHoleCounts
  );
  const manualOnly = isSimulator ? course.monitoringSupport === "MANUAL_ONLY" : isManualOnlyAlertSupport(course.alertSupport);
  const contactPhone = isSimulator && manualOnly && course.publicAccessStatus === "PUBLIC" &&
    course.phone?.match(/^\+1([2-9]\d{2})([2-9]\d{2})(\d{4})$/u);
  const ready = hasReadyAutomaticMonitoring(course) && course.publicAccessStatus !== "UNVERIFIED";
  const visibleTimes = !isSimulator && liveCheck?.status === "CHECKED"
    ? filterVisibleTeeTimes(liveCheck.times, course.timeZone, timeFilters.startTime, timeFilters.endTime, timeFilters.players)
    : [];
  const noCurrentTimes = (liveCheck?.status === "CHECKED" && (isSimulator
    ? filterVisibleSimulatorSessions(liveCheck.sessions ?? [], course.timeZone, timeFilters.date, timeFilters.startTime, timeFilters.endTime, timeFilters.durationMinutes).length === 0
    : visibleTimes.length === 0)) || liveCheck?.status === "NOT_OPEN";
  const notifyLabel = noCurrentTimes ? "Notify me when new times become available" : "Notify me";
  const isPublicAccessUnverified = course.publicAccessStatus === "UNVERIFIED";
  const requiresPublicAccessReview =
    course.publicAccessStatus === "REVIEW_REQUIRED";
  const notifyButtonContent = (
    <>
      <Bell aria-hidden="true" size={isSimulator ? 16 : 12} />
      {isIncompatible ? "Doesn’t match" : (
        <>
          Notify me
          {noCurrentTimes ? (
            <span className="course-notify-empty-times"> when new times become available</span>
          ) : null}
        </>
      )}
    </>
  );

  return (
    <div
      className={isSelected ? "course-row course-row-selected" : "course-row"}
      role="listitem"
    >
      <CourseThumbnail course={course} />

      <div className="course-copy">
        <div className="figma-course-badges">
          {!requiresPublicAccessReview ? (
            <span
              className={
                isPublicAccessUnverified
                  ? "figma-course-pill is-unverified"
                  : "figma-course-pill is-public"
              }
            >
              {isSimulator ? "Simulator" : isPublicAccessUnverified ? "Possible course" : "Public"}
            </span>
          ) : null}
          {course.rating ? (
            <span
              className="figma-course-pill is-rating"
              title={
                course.ratingObservedAt
                  ? `Rating last observed ${formatObservationDate(course.ratingObservedAt)}`
                  : "Current course rating"
              }
            >
              <Star aria-hidden="true" fill="currentColor" size={10} />
              {course.rating.toFixed(1)}
            </span>
          ) : null}
          {course.distanceMeters !== undefined ? (
            <span className="figma-course-pill is-detail">
              <span aria-hidden="true">·</span> {formatDistance(course.distanceMeters)}
            </span>
          ) : null}
          {cardHoleCount ? (
            <span
              className="figma-course-pill is-detail"
              title={
                course.layoutHoleCounts?.length
                  ? "Verified physical course layout"
                  : course.bookableHoleCountsObservedAt
                    ? `Official booking options last observed ${formatObservationDate(course.bookableHoleCountsObservedAt)}`
                    : "Last observed official booking options"
              }
            >
              <span aria-hidden="true">·</span> {cardHoleCount}H
            </span>
          ) : null}
          {!isSimulator && !hasFacilityCourses && course.par ? (
            <span className="figma-course-pill is-detail">
              <span aria-hidden="true">·</span> Par {course.par}
            </span>
          ) : null}
          {!hasFacilityCourses && requestedLayoutHoles && layoutCompatibility === "unknown" ? (
            <span className="figma-course-pill is-detail">
              <span aria-hidden="true">·</span> Layout unverified
            </span>
          ) : null}
          {!isSimulator && !hasFacilityCourses ? <CourseHeadlinePrice
            estimate={liveCheck?.status === "CHECKED" ? undefined : course.priceEstimate}
            livePrices={visibleTimes.flatMap(time => time.priceCents == null ? [] : [time.priceCents])}
            preferredHoleCounts={cardHoleCount ? [cardHoleCount] : undefined}
          /> : null}
        </div>
        <CourseNameWithFavorite course={course} showFavorite={!isSimulator && !hasFacilityCourses}>
          <h3>
            {!isSimulator && course.profileUrl ? (
              <Link href={course.profileUrl as `/courses/${string}`}><span>{course.name}</span></Link>
            ) : (
              course.name
            )}
          </h3>
        </CourseNameWithFavorite>
        <CourseAddressLink course={course} />
        {hasFacilityCourses ? <FacilityCourseRows courses={course.facilityCourses!} checks={facilityChecks} timeFilters={timeFilters} onNotify={onToggle} signInKey={signInKey} requestedLayoutHoles={requestedLayoutHoles} /> : <>
          {isSimulator && manualOnly ? <p className="course-time-check course-time-check-detail">
            {contactPhone && "Automatic alerts unavailable. "}Contact the venue directly for simulator availability.
          </p>
            : isSimulator ? <CourseTimeCheckStatus check={liveCheck} simulator alertsReady={ready && !requiresPublicAccessReview} />
            : course.courseId ? <CourseTimeCheckStatus check={liveCheck} alertSupport={course.alertSupport}
              alertsReady={ready && !manualOnly && !isIncompatible && !requiresPublicAccessReview} />
            : <CourseMonitoringStatus course={course} />}
          {!isSimulator && course.courseId && !manualOnly && !isIncompatible && !requiresPublicAccessReview ? (
            <p className={ready ? "course-coverage is-ready" : "course-coverage"}>
              <strong>{ready ? "Automatic alerts supported" :
                course.monitoringReadiness === "UNAVAILABLE" || course.monitoringReadiness === "TEMPORARILY_UNAVAILABLE"
                  ? "Check directly with the course" : "Automatic alerts unconfirmed"}</strong>
              {ready ? "We’ll check your date when you save." :
                course.monitoringReadiness === "UNAVAILABLE" || course.monitoringReadiness === "TEMPORARILY_UNAVAILABLE"
                  ? "We can’t confirm alerts right now. Use the official site for current times."
                  : "Save to verify this course. Check your dashboard within 15 minutes for the result."}
            </p>
          ) : null}
          {isSimulator ? !manualOnly && liveCheck?.status === "CHECKED" && <SimulatorSessions sessions={liveCheck.sessions ?? []} timeZone={course.timeZone} {...timeFilters} /> : course.courseId ? liveCheck?.status === "CHECKED" && <KnownTeeTimes times={liveCheck.times} timeZone={course.timeZone} {...timeFilters} showEmpty /> : <KnownTeeTimes times={knownTimes} timeZone={course.timeZone} {...timeFilters} />}
        </>}
        {!hasFacilityCourses && isIncompatible && requestedLayoutHoles ? (
          <p className="course-alert-support-note">
            Does not match an {requestedLayoutHoles}-hole course search
          </p>
        ) : null}
      </div>
      <div className="course-actions">
        {!isSimulator && course.profileUrl ? (
          <Link
            aria-label={`View course guide for ${course.name}`}
            className="button button-ghost course-profile-button"
            href={course.profileUrl as `/courses/${string}`}
          >
            <BookOpenText aria-hidden="true" size={10} />
            Course Guide
          </Link>
        ) : null}
        {course.website ? (
          <a
            className="button button-ghost"
            href={course.website}
            aria-label={`Open official site for ${course.name}`}
            rel="noreferrer"
            target="_blank"
          >
            <ExternalLink aria-hidden="true" size={10} />
            Official site
          </a>
        ) : null}
        {hasFacilityCourses ? null : requiresPublicAccessReview && !isSelected ? (
          <button
            aria-label={`Report inaccuracy for ${course.name}`}
            className="figma-report-button"
            onClick={() => onReportInaccuracy(course)}
            type="button"
          >
            <Flag aria-hidden="true" size={12} />
            Report inaccuracy
          </button>
        ) : contactPhone ? (
          <a className="button button-ghost" href={`tel:${contactPhone[0]}`} aria-label={`Call ${course.name} at ${contactPhone[0]}`}>
            Call {contactPhone[1]}-{contactPhone[2]}-{contactPhone[3]}
          </a>
        ) : manualOnly ? (
          <span className="course-time-check-detail">Automatic alerts unavailable</span>
        ) : (
          signInKey ? (
            <DeferredSignInButton
              ariaLabel={`${notifyLabel} for ${course.name}`}
              className="figma-add-button"
              disabled={isIncompatible}
              onClick={() => onToggle(course)}
              publishableKey={signInKey}
              returnTo={isSimulator ? "/search?mode=SIMULATOR" : "/search"}
            >
              {notifyButtonContent}
            </DeferredSignInButton>
          ) : (
            <button
              aria-label={`${notifyLabel} for ${course.name}`}
              className="figma-add-button"
              disabled={isIncompatible}
              onClick={() => onToggle(course)}
              type="button"
            >
              {notifyButtonContent}
            </button>
          )
        )}
        {!hasFacilityCourses && !isIncompatible && !manualOnly && !(requiresPublicAccessReview && !isSelected) ? (
          <span className="course-notify-caption">
            {isSimulator
              ? liveCheck?.status === "UNSUPPORTED_DURATION"
                ? "Change your hours to find a matching bay."
                : !ready
                  ? "Save for free. We’ll confirm if we can email you openings."
                  : noCurrentTimes
                    ? "Get a free email when a matching bay opens."
                    : "Free email alerts for new bay times."
              : !ready ? "if we can verify automatic checks" : <>when new tee times <br />become available</>}
          </span>
        ) : null}
      </div>
    </div>
  );
}

function MissingCourseLookup({
  mode = "OUTDOOR",
  lookupMessage,
  lookupState,
  onQueryChange,
  onSubmit,
  query,
  showVisibleMessage
}: {
  mode?: SearchMode;
  lookupMessage: string;
  lookupState: "idle" | "loading" | "success" | "error";
  onQueryChange: (query: string) => void;
  onSubmit: () => void;
  query: string;
  showVisibleMessage: boolean;
}) {
  return (
    <section className={mode === "SIMULATOR" ? "missing-course-lookup is-simulator" : "missing-course-lookup"} aria-labelledby="missing-course-heading" id="missing-course">
      <div className="missing-course-heading">
        <h2 id="missing-course-heading">Looking for a specific {mode === "SIMULATOR" ? "simulator" : "course"}?</h2>
        <p>Can&apos;t find it in the list? Search by name and town.</p>
      </div>
      <form
        className="missing-course-form"
        onSubmit={(event) => {
          event.preventDefault();
          onSubmit();
        }}
      >
        <label className="sr-only" htmlFor="missingCourseQuery">
          {mode === "SIMULATOR" ? "Simulator" : "Course"} name and town
        </label>
        <div className="missing-course-controls">
          <div className="missing-course-input">
            <Search aria-hidden="true" size={15} />
            <input
              autoComplete="off"
              id="missingCourseQuery"
              maxLength={120}
              onChange={(event) => onQueryChange(event.target.value)}
              placeholder={mode === "SIMULATOR" ? "e.g. Golf Oasis, Monroe CT" : "e.g. Bethpage Black, Farmingdale NY"}
              type="search"
              value={query}
            />
          </div>
          <button className={lookupState === "loading" ? "course-lookup-loading" : undefined} disabled={lookupState === "loading"} type="submit">
            {lookupState === "loading" ? <><CourseCheckSpinner /><span>Looking…</span></> : mode === "SIMULATOR" ? "Find simulator" : "Find course"}
          </button>
        </div>
      </form>
      {lookupMessage ? (
        <p
          className={
            showVisibleMessage
              ? `missing-course-status ${lookupState === "error" ? "is-error" : ""}`
              : "sr-only"
          }
          role={lookupState === "error" ? "alert" : "status"}
        >
          {lookupMessage}
        </p>
      ) : null}
    </section>
  );
}

function CourseThumbnail({
  course,
  emptyLabel,
  variant = "default"
}: {
  course: CourseCandidate;
  emptyLabel?: string;
  variant?: "default" | "compact";
}) {
  const className =
    variant === "compact" ? "course-thumbnail course-thumbnail-compact" : "course-thumbnail";
  const [failedPhotoReference, setFailedPhotoReference] = useState<string | null>(null);
  const photoReference =
    course.photoReference && course.photoReference !== failedPhotoReference
      ? course.photoReference
      : null;

  if (!photoReference) {
    return (
      <div className={`${className} course-thumbnail-empty`} aria-hidden="true">
        <MapPinned size={22} />
        {emptyLabel ? <span className="course-thumbnail-empty-label">{emptyLabel}</span> : null}
      </div>
    );
  }

  return (
    <Image
      alt={`${course.name} course photo`}
      className={className}
      height={variant === "compact" ? 72 : 90}
      loading="lazy"
      onError={() => setFailedPhotoReference(photoReference)}
      src={`/api/courses/photo?ref=${encodeURIComponent(photoReference)}`}
      unoptimized
      width={variant === "compact" ? 96 : 120}
    />
  );
}

function CourseAddressLink({
  course,
  unavailableText = "Address unavailable"
}: {
  course: CourseCandidate;
  unavailableText?: string;
}) {
  if (!course.address) {
    return <p className="meta">{unavailableText}</p>;
  }

  return (
    <p className="meta">
      <a
        className="course-address-link"
        href={getGoogleMapsSearchUrl(course)}
        rel="noreferrer"
        target="_blank"
      >
        <MapPin size={14} />
        {course.address}
      </a>
    </p>
  );
}

function CourseMonitoringStatus({
  course,
  compact = false
}: {
  course: CourseCandidate;
  compact?: boolean;
}) {
  if (course.mode === "SIMULATOR") {
    const supported = Boolean(course.offeringId && course.publicAccessStatus === "PUBLIC" &&
      course.supportedDurationsMinutes?.length && !isManualOnlyAlertSupport(course.alertSupport));
    return <p className={`course-monitoring-status${supported ? "" : " is-unconfirmed"}${compact ? " is-compact" : ""}`}>
      <CourseStatusEmoji emoji={supported ? "✅" : "⏳"} />
      <span><strong>{supported ? "Session alerts supported" : "We’ll check this venue when you set up an alert."}</strong>
        {!compact && supported ? <small>We check your date and email matching session openings.</small> : null}
      </span>
    </p>;
  }
  const isIdentityReviewRequired =
    course.publicAccessStatus === "REVIEW_REQUIRED";
  const isPublicAccessUnverified = course.publicAccessStatus === "UNVERIFIED";
  const isManualOnly = isManualOnlyAlertSupport(course.alertSupport);
  const isTemporarilyUnavailable =
    course.monitoringReadiness === "TEMPORARILY_UNAVAILABLE";
  const isUnavailable = course.monitoringReadiness === "UNAVAILABLE";
  const isAutomatic = hasReadyAutomaticMonitoring(course);
  const isUnconfirmed =
    !isIdentityReviewRequired &&
    (isPublicAccessUnverified ||
      (!isManualOnly &&
        !isAutomatic &&
        !isTemporarilyUnavailable &&
        !isUnavailable));
  const isDirectOnly =
    isIdentityReviewRequired ||
    isManualOnly ||
    isTemporarilyUnavailable ||
    isUnavailable;

  return (
    <p
      className={`course-monitoring-status${isDirectOnly ? " is-manual" : ""}${isUnconfirmed ? " is-unconfirmed" : ""}${compact ? " is-compact" : ""}`}
    >
      <CourseStatusEmoji emoji={
        isIdentityReviewRequired ? "⚠️" :
        isPublicAccessUnverified ? "⏳" :
        isManualOnly && course.alertSupport ? getDashboardCourseAction(course.alertSupport).emoji :
        isTemporarilyUnavailable || isUnavailable ? "⚠️" :
        isAutomatic ? "✅" : "⏳"
      } />
      <span>
        <strong>
          {isIdentityReviewRequired
            ? "Private or invalid course record"
            : isPublicAccessUnverified
            ? "Verified after the alert starts"
            : isManualOnly && course.alertSupport
            ? course.alertSupport === "PHONE_ONLY" ? "Call the course for tee times." : getAlertSupportLabel(course.alertSupport)
            : isTemporarilyUnavailable
              ? "Automatic alerts temporarily unavailable"
              : isUnavailable
                ? "Automatic alerts unavailable"
            : isAutomatic
              ? "Tee-time alerts available"
              : course.monitoringReadinessObservedAt
                ? "Previously checked course"
                : "Alert availability after first check"}
        </strong>
        {!compact || course.alertSupport === "DIRECT_ONLINE" ? (
          <small>
            {isIdentityReviewRequired
              ? "Current exact identity evidence shows that this is private, not a playable public course, or no longer a valid course record."
              : isPublicAccessUnverified
              ? "Start an alert and we'll verify the official course before treating any tee times as real."
              : isManualOnly && course.alertSupport
              ? `${getAlertSupportDescription(course.alertSupport)} Tee-time alerts are not available for this course yet.`
              : isTemporarilyUnavailable
                ? "The latest automatic check did not finish. Use the official site while Tee Time Spot retries in the background."
                : isUnavailable
                  ? "Tee Time Spot could not confirm tee-time alerts for this course. Use the official site for current availability."
              : isAutomatic
                ? "Tee Time Spot checks the public booking page without entering checkout."
                : course.monitoringReadinessObservedAt
                  ? `Last checked ${new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: course.timeZone ?? "America/New_York" }).format(new Date(course.monitoringReadinessObservedAt))}. Start an alert to check the official booking page again.`
                : course.firstTimeLookup
                  ? "Tee Time Spot hasn't checked this course's booking page before. Check your dashboard for a setup result within 15 minutes."
                  : "Check your dashboard for a setup result within 15 minutes."}
          </small>
        ) : null}
      </span>
    </p>
  );
}

function CourseResultsMap({
  courses,
  origin,
  mode = "OUTDOOR"
}: {
  courses: CourseCandidate[];
  origin: SearchCoordinates | null;
  mode?: SearchMode;
}) {
  const mapsApiKey = normalizeBrowserGoogleMapsApiKey(
    process.env.NEXT_PUBLIC_GOOGLE_MAPS_BROWSER_API_KEY
  );
  const mapsMapId = process.env.NEXT_PUBLIC_GOOGLE_MAPS_MAP_ID?.trim();
  const mapElementId = "course-results-map";
  const [mapLoadError, setMapLoadError] = useState(false);
  const mapCenter = useMemo(() => getCourseMapCenter(courses, origin), [courses, origin]);
  const courseSignature = useMemo(
    () =>
      courses
        .map((course) => `${course.googlePlaceId}:${course.latitude}:${course.longitude}`)
        .join("|"),
    [courses]
  );

  useEffect(() => {
    if (!mapsApiKey || courses.length === 0) {
      return;
    }

    const apiKey = mapsApiKey;
    let isCancelled = false;
    let cleanupMarkers: (() => void) | undefined;
    const handleAuthFailure = () => {
      setMapLoadError(true);
    };
    window.gm_authFailure = handleAuthFailure;

    async function initializeMap() {
      const googleMaps = await loadGoogleMapsApi(apiKey);
      const advancedMarkers = googleMaps.marker;
      const element = document.getElementById(mapElementId);

      if (isCancelled || !element) {
        return;
      }

      const center = { lat: mapCenter.latitude, lng: mapCenter.longitude };
      const mapOptions = {
        center,
        clickableIcons: true,
        fullscreenControl: true,
        mapTypeControl: false,
        streetViewControl: false,
        zoom: 10,
        ...(mapsMapId ? { mapId: mapsMapId } : {})
      };
      const map = new googleMaps.Map(element, {
        ...mapOptions
      });
      const bounds = new googleMaps.LatLngBounds();
      const infoWindow = new googleMaps.InfoWindow({
        ariaLabel: "Course details",
        maxWidth: 320
      });
      const markers: GoogleMapsMarker[] = [];
      let clearSelectedMarker: (() => void) | undefined;
      const advancedMarkerApi =
        mapsMapId && advancedMarkers?.AdvancedMarkerElement
          ? advancedMarkers
          : null;

      courses.forEach((course, index) => {
        const position = { lat: course.latitude, lng: course.longitude };
        bounds.extend(position);
        const advancedMarker = advancedMarkerApi
          ? createAdvancedCourseMarker(advancedMarkerApi, map, position, course.name, index)
          : null;
        const marker =
          advancedMarker?.marker ??
          new googleMaps.Marker({
            ...(googleMaps.SymbolPath
              ? { icon: createClassicCourseMarkerIcon(googleMaps.SymbolPath.CIRCLE, false) }
              : {}),
            map,
            position,
            title: course.name
          });
        const setSelected = advancedMarker
          ? advancedMarker.setSelected
          : (selected: boolean) => {
              if (googleMaps.SymbolPath) {
                (marker as GoogleMapsClassicMarker).setIcon?.(
                  createClassicCourseMarkerIcon(googleMaps.SymbolPath.CIRCLE, selected)
                );
              }
            };
        const openCourseDetails = () => {
          clearSelectedMarker?.();
          setSelected(true);
          clearSelectedMarker = () => setSelected(false);
          infoWindow.setContent(createGooglePlaceDetailsContent(course));
          infoWindow.open({ anchor: marker, map, shouldFocus: false });
        };

        if (advancedMarkerApi) {
          marker.addListener?.("gmp-click", openCourseDetails);
        } else {
          marker.addListener?.("click", openCourseDetails);
        }
        markers.push(marker);
      });
      infoWindow.addListener?.("closeclick", () => {
        clearSelectedMarker?.();
        clearSelectedMarker = undefined;
      });

      if (courses.length > 1) {
        map.fitBounds(bounds);
      }

      cleanupMarkers = () => {
        infoWindow.close();
        clearSelectedMarker?.();
        markers.forEach((marker) => {
          if ("setMap" in marker) {
            marker.setMap(null);
            return;
          }
          marker.map = null;
        });
      };
    }

    initializeMap().catch(() => {
      // The course list remains usable if Google Maps JS cannot initialize.
      setMapLoadError(true);
    });

    return () => {
      isCancelled = true;
      if (window.gm_authFailure === handleAuthFailure) {
        window.gm_authFailure = undefined;
      }
      cleanupMarkers?.();
    }
  }, [
    courses,
    courseSignature,
    mapCenter.latitude,
    mapCenter.longitude,
    mapsApiKey,
    mapsMapId
  ]);

  if (courses.length === 0) {
    return null;
  }

  return (
    <div className="course-results-map-shell" id="course-results-map-section">
      {mapsApiKey && !mapLoadError ? (
        <div
          aria-label={`${courses.length} nearby ${mode === "SIMULATOR" ? "simulator locations" : "course locations"} on Google Maps`}
          className="course-results-map"
          id={mapElementId}
          role="region"
        />
      ) : (
        <CourseFallbackMap
          courses={courses}
          origin={origin}
          mode={mode}
          reason={
            mapsApiKey
              ? "Google Maps could not load, so this interactive map uses OpenStreetMap."
              : "Google Maps needs a browser API key, so this interactive map uses OpenStreetMap."
          }
        />
      )}
      <div className={mode === "SIMULATOR" ? "course-results-map-count is-simulator" : "course-results-map-count"}>
        <MapPinned size={16} />
        {courses.length} {mode === "SIMULATOR" ? `simulator location${courses.length === 1 ? "" : "s"} found` : "course locations found"}
      </div>
    </div>
  );
}

function createAdvancedCourseMarker(
  advancedMarkers: NonNullable<GoogleMapsNamespace["marker"]>,
  map: GoogleMapInstance,
  position: GoogleMapsLatLng,
  courseName: string,
  index: number
) {
  const markerVisual = document.createElement("span");
  markerVisual.className = "course-map-marker";
  markerVisual.setAttribute("aria-hidden", "true");
  const marker = new advancedMarkers.AdvancedMarkerElement({
    collisionBehavior: "OPTIONAL_AND_HIDES_LOWER_PRIORITY",
    gmpClickable: true,
    map,
    position,
    title: courseName,
    zIndex: 1000 - index
  });

  marker.append?.(markerVisual);
  return {
    marker,
    setSelected(selected: boolean) {
      markerVisual.classList.toggle("is-selected", selected);
    }
  };
}

function createClassicCourseMarkerIcon(path: unknown, selected: boolean) {
  return {
    fillColor: "#ea4335",
    fillOpacity: 1,
    path,
    scale: selected ? 9 : 6,
    strokeColor: "#ffffff",
    strokeWeight: selected ? 3 : 2
  };
}

function CourseFallbackMap({
  courses,
  origin,
  reason,
  mode = "OUTDOOR"
}: {
  courses: CourseCandidate[];
  origin: SearchCoordinates | null;
  reason: string;
  mode?: SearchMode;
}) {
  const mapElementRef = useRef<HTMLDivElement | null>(null);
  const mapInstanceRef = useRef<Leaflet.Map | null>(null);
  const mapCenter = useMemo(() => getCourseMapCenter(courses, origin), [courses, origin]);
  const courseSignature = useMemo(
    () =>
      courses
        .map((course) => `${course.googlePlaceId}:${course.latitude}:${course.longitude}`)
        .join("|"),
    [courses]
  );

  useEffect(() => {
    let isCancelled = false;
    let invalidateMapTimer: number | undefined;

    async function initializeFallbackMap() {
      const leaflet = await import("leaflet");

      if (isCancelled || !mapElementRef.current) {
        return;
      }

      const previousMap = mapInstanceRef.current;
      mapInstanceRef.current = null;
      previousMap?.stop();
      previousMap?.remove();
      const map = leaflet
        .map(mapElementRef.current, {
          scrollWheelZoom: false,
          zoomControl: true
        })
        .setView([mapCenter.latitude, mapCenter.longitude], 10);

      leaflet
        .tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
          attribution: "&copy; OpenStreetMap contributors",
          maxZoom: 19
        })
        .addTo(map);

      const bounds = leaflet.latLngBounds([]);
      courses.forEach((course) => {
        const position: Leaflet.LatLngTuple = [course.latitude, course.longitude];
        bounds.extend(position);
        const marker = leaflet
          .marker(position, {
            icon: leaflet.divIcon({
              className: "fallback-course-marker",
              html: `<span aria-hidden="true"></span>`,
              iconAnchor: [16, 16],
              iconSize: [32, 32]
            }),
            title: course.name
          })
          .bindPopup(createFallbackMapPopupHtml(course))
          .addTo(map);
        marker.on("popupopen", () => marker.getElement()?.classList.add("is-selected"));
        marker.on("popupclose", () => marker.getElement()?.classList.remove("is-selected"));
      });

      if (bounds.isValid()) {
        map.fitBounds(bounds, { animate: false, padding: [34, 34] });
      }

      mapInstanceRef.current = map;
      invalidateMapTimer = window.setTimeout(() => {
        if (!isCancelled && mapInstanceRef.current === map) {
          map.invalidateSize({ animate: false });
        }
      }, 0);
    }

    initializeFallbackMap().catch(() => {
      // The course list remains usable if the fallback map cannot initialize.
    });

    return () => {
      isCancelled = true;
      if (invalidateMapTimer !== undefined) {
        window.clearTimeout(invalidateMapTimer);
      }
      const map = mapInstanceRef.current;
      mapInstanceRef.current = null;
      map?.stop();
      map?.remove();
    };
  }, [courses, courseSignature, mapCenter.latitude, mapCenter.longitude]);

  return (
    <div className="course-fallback-map-shell">
      <div
        aria-label={`${courses.length} nearby ${mode === "SIMULATOR" ? "simulator locations" : "course locations"} on fallback map`}
        className="course-fallback-map"
        ref={mapElementRef}
        role="region"
      />
      <div className="course-fallback-map-note">
        <MapPinned size={16} />
        <span>{reason}</span>
      </div>
    </div>
  );
}

async function prepareGoogleMapsLibraries(googleMaps: GoogleMapsNamespace) {
  if (googleMaps.importLibrary) {
    await Promise.all([
      googleMaps.importLibrary("maps"),
      googleMaps.importLibrary("marker"),
      googleMaps.importLibrary("places")
    ]);
  }
  return googleMaps;
}

function loadGoogleMapsApi(apiKey: string) {
  if (window.google?.maps?.Map) {
    return prepareGoogleMapsLibraries(window.google.maps);
  }
  if (googleMapsLoaderPromise) {
    return googleMapsLoaderPromise;
  }

  googleMapsLoaderPromise = new Promise<GoogleMapsNamespace>((resolve, reject) => {
    window.initTeeTimeSpotGoogleMaps = async () => {
      const googleMaps = window.google?.maps;
      if (googleMaps?.Map) {
        try {
          resolve(await prepareGoogleMapsLibraries(googleMaps));
        } catch (error) {
          reject(error);
        }
        return;
      }
      reject(new Error("Google Maps JavaScript API loaded without maps support"));
    };

    const existingScript = document.querySelector<HTMLScriptElement>(
      "script[data-tee-time-spot-google-map]"
    );
    if (existingScript) {
      if (window.google?.maps?.Map) {
        prepareGoogleMapsLibraries(window.google.maps).then(resolve, reject);
        return;
      }
      existingScript.addEventListener(
        "load",
        async () => {
          const googleMaps = window.google?.maps;
          if (googleMaps?.Map) {
            try {
              resolve(await prepareGoogleMapsLibraries(googleMaps));
            } catch (error) {
              reject(error);
            }
            return;
          }
          reject(new Error("Google Maps JavaScript API loaded without maps support"));
        },
        { once: true }
      );
      existingScript.addEventListener("error", () => reject(new Error("Google Maps failed to load")), {
        once: true
      });
      return;
    }

    const script = document.createElement("script");
    script.async = true;
    script.dataset.teeTimeSpotGoogleMap = "true";
    script.defer = true;
    script.onerror = () => reject(new Error("Google Maps failed to load"));
    script.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(
      apiKey
    )}&v=weekly&loading=async&callback=${GOOGLE_MAPS_SCRIPT_CALLBACK}`;
    document.head.appendChild(script);
  });

  return googleMapsLoaderPromise;
}

function normalizeBrowserGoogleMapsApiKey(apiKey?: string) {
  return apiKey?.replace(/^\uFEFF/, "").trim();
}

function createCourseMapInfoWindowContent(course: CourseCandidate) {
  const container = document.createElement("div");
  container.className = "course-map-info-window";

  const eyebrow = document.createElement("span");
  eyebrow.className = "course-map-info-eyebrow";
  eyebrow.textContent = course.mode === "SIMULATOR" ? "Simulator" : "Golf course";
  container.appendChild(eyebrow);

  const heading = document.createElement("h3");
  heading.textContent = course.name;
  container.appendChild(heading);

  if (course.address) {
    const address = document.createElement("a");
    address.className = "course-map-info-address";
    address.href = getGoogleMapsSearchUrl(course);
    address.rel = "noreferrer";
    address.target = "_blank";
    address.textContent = course.address;
    container.appendChild(address);
  }

  const details = document.createElement("div");
  details.className = "course-map-info-meta";
  if (course.rating) {
    const rating = document.createElement("span");
    rating.textContent = `${course.rating.toFixed(1)} rating`;
    details.appendChild(rating);
  }
  if (course.distanceMeters !== undefined) {
    const distance = document.createElement("span");
    distance.textContent = formatDistance(course.distanceMeters);
    details.appendChild(distance);
  }
  if (details.childElementCount > 0) {
    container.appendChild(details);
  }

  const actions = document.createElement("div");
  actions.className = "course-map-info-actions";
  const mapsLink = document.createElement("a");
  mapsLink.className = "course-map-info-primary";
  mapsLink.href = getGoogleMapsSearchUrl(course);
  mapsLink.rel = "noreferrer";
  mapsLink.target = "_blank";
  mapsLink.textContent = "Open in Google Maps";
  actions.appendChild(mapsLink);

  if (course.website) {
    const websiteLink = document.createElement("a");
    websiteLink.className = "course-map-info-secondary";
    websiteLink.href = course.website;
    websiteLink.rel = "noreferrer";
    websiteLink.target = "_blank";
    websiteLink.textContent = course.mode === "SIMULATOR" ? "Official site" : "Course site";
    actions.appendChild(websiteLink);
  }

  container.appendChild(actions);
  return container;
}

function createGooglePlaceDetailsContent(course: CourseCandidate) {
  if (!customElements.get("gmp-place-details-compact")) {
    return createCourseMapInfoWindowContent(course);
  }

  const details = document.createElement("gmp-place-details-compact");
  details.setAttribute("orientation", "vertical");
  details.setAttribute("truncation-preferred", "");
  details.setAttribute(
    "style",
    [
      "width:min(292px, calc(100vw - 72px))",
      "margin:0",
      "padding:0",
      "border:0",
      "border-radius:16px",
      "background-color:transparent",
      "color-scheme:dark",
      "--gmp-mat-color-surface:#202124",
      "--gmp-mat-color-on-surface:#f1f3f4",
      "--gmp-mat-color-on-surface-variant:#bdc1c6",
      "--gmp-mat-color-primary:#8ab4f8",
      "--gmp-mat-color-positive:#81c995",
      "--gmp-mat-color-outline-decorative:#3c4043",
      "--gmp-thumbnail-border-radius:12px",
      "--gmp-mat-font-family:Arial,sans-serif"
    ].join(";")
  );

  const request = document.createElement("gmp-place-details-place-request");
  request.setAttribute("place", course.googlePlaceId);
  const content = document.createElement("gmp-place-content-config");
  const media = document.createElement("gmp-place-media");
  media.setAttribute("lightbox-preferred", "");
  const attribution = document.createElement("gmp-place-attribution");
  attribution.setAttribute("light-scheme-color", "gray");
  attribution.setAttribute("dark-scheme-color", "white");
  content.append(
    media,
    document.createElement("gmp-place-rating"),
    document.createElement("gmp-place-type"),
    document.createElement("gmp-place-price"),
    document.createElement("gmp-place-open-now-status"),
    attribution
  );
  details.append(request, content);
  return details;
}

function createFallbackMapPopupHtml(course: CourseCandidate) {
  const mapsUrl = getGoogleMapsSearchUrl(course);
  const websiteLink = course.website
    ? `<a class="course-map-info-secondary" href="${escapeHtml(course.website)}" target="_blank" rel="noreferrer">Course site</a>`
    : "";
  const rating = course.rating
    ? `<span>${escapeHtml(course.rating.toFixed(1))} rating</span>`
    : "";
  const distance =
    course.distanceMeters !== undefined
      ? `<span>${escapeHtml(formatDistance(course.distanceMeters))}</span>`
      : "";

  return `
    <div class="course-map-info-window">
      <span class="course-map-info-eyebrow">Golf course</span>
      <h3>${escapeHtml(course.name)}</h3>
      ${
        course.address
          ? `<a class="course-map-info-address" href="${escapeHtml(mapsUrl)}" target="_blank" rel="noreferrer">${escapeHtml(course.address)}</a>`
          : ""
      }
      ${
        rating || distance
          ? `<div class="course-map-info-meta">${rating}${distance}</div>`
          : ""
      }
      <div class="course-map-info-actions">
        <a class="course-map-info-primary" href="${escapeHtml(mapsUrl)}" target="_blank" rel="noreferrer">Google Maps</a>
        ${websiteLink}
      </div>
    </div>
  `;
}

function escapeHtml(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function Notice({ id, notice }: { id?: string; notice: Notice }) {
  return (
    <div
      className={`alert alert-${notice.type}`}
      id={id}
      role={notice.type === "error" ? "alert" : "status"}
    >
      {notice.message}
    </div>
  );
}

async function readApiError(response: Response, fallback: string) {
  if (response.status >= 500) {
    return fallback;
  }

  try {
    const body = (await response.json()) as { error?: unknown };
    return typeof body.error === "string" && body.error.trim() ? body.error : fallback;
  } catch {
    return fallback;
  }
}

function CourseHeadlinePrice({
  estimate,
  livePrices,
  preferredHoleCounts
}: {
  estimate?: CoursePriceEstimate;
  livePrices?: number[];
  preferredHoleCounts?: readonly number[];
}) {
  if (livePrices?.length) {
    const min = Math.min(...livePrices), max = Math.max(...livePrices);
    return <span className="figma-course-pill is-price">
      {min === max ? formatUsd(min) : `${formatUsd(min)}–${formatUsd(max)}`} · Matching times
    </span>;
  }
  const headlinePrice = getHeadlineCoursePrice(estimate, preferredHoleCounts);
  if (!headlinePrice) return null;

  const observedLabel = estimate
    ? new Date(headlinePrice.range.observedAt ?? estimate.observedAt).toLocaleDateString("en-US", {
        month: "short",
        day: "numeric"
      })
    : undefined;

  return (
    <span
      aria-label={`Estimated ${headlinePrice.holes}-hole course cost ${formatAccessiblePriceRange(headlinePrice.range)}`}
      className="figma-course-pill is-price"
      title={observedLabel ? `Last observed official ${headlinePrice.holes}-hole rates from ${observedLabel}` : undefined}
    >
      <span aria-hidden="true">·</span> Est. {formatPriceRange(headlinePrice.range)}
    </span>
  );
}

function formatPriceRange(range: CoursePriceRange) {
  const minimum = formatUsd(range.minPriceCents);
  const maximum = formatUsd(range.maxPriceCents);
  return minimum === maximum ? minimum : `${minimum}–${maximum}`;
}

function formatAccessiblePriceRange(range: CoursePriceRange) {
  const minimum = formatUsd(range.minPriceCents);
  const maximum = formatUsd(range.maxPriceCents);
  return minimum === maximum ? minimum : `${minimum} to ${maximum}`;
}

function formatUsd(priceCents: number) {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: priceCents % 100 === 0 ? 0 : 2
  }).format(priceCents / 100);
}

function formatObservationDate(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "an earlier check"
    : date.toLocaleDateString("en-US", {
        month: "short",
        day: "numeric",
        year: "numeric"
      });
}

function sortCoursesByDistance(courses: CourseCandidate[]) {
  return [...courses].sort(
    (a, b) =>
      (a.distanceMeters ?? Number.MAX_SAFE_INTEGER) -
      (b.distanceMeters ?? Number.MAX_SAFE_INTEGER)
  );
}

function formatDistance(distanceMeters: number) {
  const miles = distanceMeters / 1609.344;
  return `${miles < 10 ? miles.toFixed(1) : Math.round(miles)} mi`;
}

function getCourseMapCenter(courses: CourseCandidate[], origin: SearchCoordinates | null) {
  if (origin) {
    return origin;
  }

  if (courses.length === 0) {
    return { latitude: 41.242, longitude: -73.209 };
  }

  return {
    latitude: courses.reduce((sum, course) => sum + course.latitude, 0) / courses.length,
    longitude: courses.reduce((sum, course) => sum + course.longitude, 0) / courses.length
  };
}
