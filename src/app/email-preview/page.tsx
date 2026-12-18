import type { Metadata } from "next";
import { Bell, ExternalLink, Mail } from "lucide-react";

import { EmailPreviewFrame } from "@/components/email-preview-frame";
import { emailPreviewStates, renderEmailStatePreview } from "@/lib/email/preview-states";
import {
  renderAlertHtml,
  type TeeTimeAlertInput
} from "@/lib/email/alerts";
import {
  renderSearchStatusHtml,
  type SearchStatusEmailInput
} from "@/lib/email/search-status";
import { buildCourseFactLine } from "@/lib/email/course-facts";
import {
  getSimulatorAlertSubject,
  renderSimulatorAlertHtml,
  renderSimulatorStatusHtml,
  type SimulatorEmailInput,
  type SimulatorStatusInput
} from "@/lib/email/simulator-email";

export const metadata: Metadata = {
  title: "Email Preview",
  description: "Preview one complete Tee Time Spot customer email.",
  robots: {
    index: false,
    follow: false
  }
};

type EmailPreviewPageProps = {
  searchParams: Promise<{
    variant?: string;
    mode?: string;
    state?: string;
  }>;
};

type PreviewVariant = "morning" | "setup" | "instant";

const previewVariants = ["morning", "setup", "instant"] as const;

const previewStopUrls = {
  booked: "/alerts/stop?token=preview-booked",
  cancelled: "/alerts/stop?token=preview-cancelled"
};

function buildPreviewTimes(times: string[], priceCents: number, nineHoleStart?: string) {
  return times.map((time, index) => ({
    startsAt: `2026-07-18T${time}:00-04:00`,
    availableSpots: 4,
    priceCents,
    holes: nineHoleStart && time >= nineHoleStart ? 9 : 18,
    isNew: index < 2
  }));
}

const previewCourses: SearchStatusEmailInput["courses"] = [
  {
    courseId: "pinebrook",
    courseName: "Pinebrook Golf Club",
    rank: 1,
    courseAddress: "1 Pinebrook Drive, Maplewood, CT 06440, United States",
    timeZone: "America/New_York",
    isPublic: true,
    rating: 4.1,
    ratingObservedAt: "2026-07-15T12:00:00.000Z",
    distanceMeters: 2092,
    layoutHoleCounts: [18],
    layoutHolesVerifiedAt: "2026-07-14T12:00:00.000Z",
    priceEstimate: {
      currency: "USD",
      observedAt: "2026-07-15T12:00:00.000Z",
      eighteenHoles: {
        minPriceCents: 5800,
        maxPriceCents: 6200,
        sampleSize: 3,
        observedAt: "2026-07-15T12:00:00.000Z"
      }
    },
    courseGuideUrl: "/courses/pinebrook-golf-club",
    outcome: "MATCH_FOUND",
    availableMatches: 13,
    bookingUrl: "https://example.com/pinebrook-booking",
    bookingMethod: "PUBLIC_ONLINE",
    bookingAccess: "BOOKING_PAGE",
    availability: {
      visibleSlotCount: 13,
      playerEligibleSlotCount: 13
    },
    matchingTimes: buildPreviewTimes(
      [
        "09:30",
        "09:44",
        "10:08",
        "10:22",
        "10:36",
        "10:50",
        "11:04",
        "11:18",
        "11:32",
        "11:46",
        "12:00",
        "12:14",
        "12:28"
      ],
      4800,
      "12:00"
    )
  },
  {
    courseId: "ridgecrest",
    courseName: "Ridgecrest Links",
    rank: 2,
    courseAddress: "220 Ridge Road, Cedarville, CT 06477, USA",
    timeZone: "America/New_York",
    isPublic: true,
    rating: 4.4,
    ratingObservedAt: "2026-07-15T12:00:00.000Z",
    distanceMeters: 8851,
    bookableHoleCounts: [18],
    bookableHoleCountsObservedAt: "2026-07-15T12:00:00.000Z",
    priceEstimate: {
      currency: "USD",
      observedAt: "2026-07-15T12:00:00.000Z",
      eighteenHoles: {
        minPriceCents: 5400,
        maxPriceCents: 5400,
        sampleSize: 2,
        observedAt: "2026-07-15T12:00:00.000Z"
      }
    },
    courseGuideUrl: "/courses/ridgecrest-golf-course",
    outcome: "MATCH_FOUND",
    availableMatches: 10,
    bookingUrl: "https://example.com/ridgecrest-booking",
    bookingMethod: "PUBLIC_ONLINE",
    bookingAccess: "BOOKING_PAGE",
    availability: {
      visibleSlotCount: 10,
      playerEligibleSlotCount: 10
    },
    matchingTimes: buildPreviewTimes(
      [
        "13:15",
        "13:29",
        "14:03",
        "14:17",
        "14:31",
        "14:45",
        "15:00",
        "15:14",
        "15:28",
        "16:00"
      ],
      6200
    )
  },
  {
    courseId: "cedar-valley",
    courseName: "Cedar Valley Golf Course",
    rank: 3,
    courseAddress: "95 Cedar Lane, New Haven, CT 06511",
    timeZone: "America/New_York",
    isPublic: true,
    distanceMeters: 12875,
    outcome: "NO_MATCH",
    availableMatches: 0,
    bookingUrl: "https://example.com/cedar-valley",
    bookingMethod: "PUBLIC_ONLINE",
    bookingAccess: "BOOKING_PAGE",
    availability: {
      visibleSlotCount: 18,
      playerEligibleSlotCount: 18,
      closestAfter: "2026-07-18T11:10:00-04:00"
    }
  },
  {
    courseId: "lakeview",
    courseName: "Lakeview Municipal Golf Course",
    rank: 4,
    courseAddress: "16 Lakeview Road, Hartford, CT 06106",
    timeZone: "America/New_York",
    isPublic: true,
    distanceMeters: 17703,
    outcome: "NO_MATCH",
    availableMatches: 0,
    bookingUrl: "https://example.com/lakeview",
    bookingWindow: {
      releaseDate: "2026-07-17",
      releaseTimeLocal: "07:00",
      opensAt: "2026-07-17T07:00:00-04:00",
      timeZone: "America/New_York",
      exactTime: true
    }
  },
  {
    courseId: "meadow-hills",
    courseName: "Meadow Hills Golf Course",
    rank: 5,
    courseAddress: "400 Meadow Street, Branford, CT 06405",
    timeZone: "America/New_York",
    isPublic: true,
    distanceMeters: 22531,
    outcome: "NEEDS_ADAPTER",
    availableMatches: 0,
    bookingUrl: "https://example.com/meadow-hills"
  }
];

const baseStatusPreview = {
  searchId: "preview-search",
  to: "preview@teetimespot.com",
  targetDate: "2026-07-18",
  startTime: "08:00",
  endTime: "16:00",
  players: 4,
  requestedLayoutHoles: 18 as const,
  userTimeZone: "America/New_York",
  checkedAt: new Date("2026-07-15T08:15:00-04:00"),
  courses: previewCourses,
  stopUrls: previewStopUrls,
  assetBaseUrl: ""
};

const previewAlert: TeeTimeAlertInput = {
  to: "preview@teetimespot.com",
  searchId: "preview-search",
  matches: previewCourses.flatMap((course) =>
    (course.matchingTimes ?? []).map((match) => ({
      courseId: course.courseId,
      courseName: course.courseName,
      courseRank: course.rank,
      courseAddress: course.courseAddress,
      courseTimeZone: course.timeZone,
      startsAt: new Date(match.startsAt),
      availableSpots: match.availableSpots,
      bookingUrl: course.bookingUrl ?? "https://teetimespot.com",
      priceCents: match.priceCents,
      holes: match.holes,
      bookableHoleCounts: match.bookableHoleCounts,
      factLine: course.factLine ?? buildCourseFactLine(course),
      courseGuideUrl: course.courseGuideUrl,
      isNew: match.isNew
    }))
  ),
  targetDate: baseStatusPreview.targetDate,
  startTime: baseStatusPreview.startTime,
  endTime: baseStatusPreview.endTime,
  players: baseStatusPreview.players,
  requestedLayoutHoles: baseStatusPreview.requestedLayoutHoles,
  userTimeZone: baseStatusPreview.userTimeZone,
  checkedAt: baseStatusPreview.checkedAt,
  stopUrls: previewStopUrls,
  assetBaseUrl: ""
};

const simulatorVenues = [
  {
    courseId: "preview-simulator-fairfield",
    courseName: "Golf Lounge 18 Fairfield",
    courseRank: 1,
    courseAddress: "Fairfield, Connecticut",
    bookingUrl: "https://golflounge18.com/locations/fairfield/",
    availability: "MATCH_FOUND"
  },
  {
    courseId: "preview-simulator-stratford",
    courseName: "X-Golf Stratford",
    courseRank: 2,
    courseAddress: "Stratford, Connecticut",
    bookingUrl: "https://app.acuityscheduling.com/schedule/2991fba2",
    availability: "NO_MATCH"
  }
];

const simulatorPreview: SimulatorEmailInput = {
  targetDate: "2026-10-10",
  startTime: "09:00",
  endTime: "14:00",
  durationMinutes: 60,
  players: 4,
  userTimeZone: "America/New_York",
  checkedAt: new Date("2026-10-06T12:30:00-04:00"),
  stopUrls: previewStopUrls,
  assetBaseUrl: "",
  matches: ["09:00", "10:00", "11:00", "12:00"].map((time, index) => ({
    ...simulatorVenues[0],
    offeringId: "preview-simulator-offering",
    courseTimeZone: "America/New_York",
    startsAt: new Date(`2026-10-10T${time}:00-04:00`),
    endsAt: new Date(`2026-10-10T${String(Number(time.slice(0, 2)) + 1).padStart(2, "0")}:00:00-04:00`),
    isNew: index < 2
  }))
};

export default async function EmailPreviewPage({
  searchParams
}: EmailPreviewPageProps) {
  const params = await searchParams;
  const requestedVariant = params.variant;
  const isSimulator = params.mode === "SIMULATOR";
  const variant: PreviewVariant =
    requestedVariant === "setup" || requestedVariant === "morning"
      ? requestedVariant
      : "instant";
  const isInstant = variant === "instant";
  const statusPreview: SearchStatusEmailInput = {
    ...baseStatusPreview,
    kind: variant === "setup" ? "setup" : "daily"
  };
  const simulatorStatusPreview: SimulatorStatusInput = {
    kind: variant === "setup" ? "setup" : "daily",
    targetDate: simulatorPreview.targetDate!,
    startTime: simulatorPreview.startTime!,
    endTime: simulatorPreview.endTime!,
    durationMinutes: simulatorPreview.durationMinutes,
    players: simulatorPreview.players!,
    userTimeZone: simulatorPreview.userTimeZone,
    checkedAt: simulatorPreview.checkedAt,
    stopUrls: previewStopUrls,
    assetBaseUrl: "",
    venues: simulatorVenues
  };
  const selectedState = emailPreviewStates.some(state => state.value === params.state) ? params.state! : "mixed";
  const stateEmailHtml = renderEmailStatePreview(selectedState, isSimulator);
  const emailHtml = stateEmailHtml ?? (isSimulator
    ? isInstant
      ? renderSimulatorAlertHtml(simulatorPreview)
      : renderSimulatorStatusHtml(simulatorStatusPreview)
    : isInstant
      ? renderAlertHtml(previewAlert)
      : renderSearchStatusHtml(statusPreview));
  const title = stateEmailHtml ? "Venue status" : variant === "setup"
    ? "Alert setup"
    : variant === "instant"
      ? "Instant alert"
      : "Retired morning update";
  const stateQuery = selectedState === "mixed" ? "" : `&state=${selectedState}`;
  const subject = stateEmailHtml ? "Your venue status — sample" : isSimulator
    ? variant === "setup"
      ? "Your simulator alert is saved"
      : isInstant
        ? getSimulatorAlertSubject(simulatorPreview.matches)
        : "Your simulator alert update"
    : variant === "setup"
      ? "Your Tee Time Spot search is active"
      : isInstant
        ? "Tee times match your alert"
        : "Your morning Tee Time Spot update";

  return (
    <main className="preview-page">
      <div className="preview-header">
        <div>
          <p className="eyebrow" style={{ color: "var(--fairway-dark)" }}>
            Full customer email
          </p>
          <h1>{title}</h1>
          <p className="meta">
            {stateEmailHtml ? "A synthetic venue state rendered with the real email template. No email is sent."
              : isInstant
              ? "This is the complete match-alert email used for production delivery."
              : variant === "setup"
                ? `This is the setup email explaining your alert and each ${isSimulator ? "venue" : "course"}'s current status.`
                : "This historical status template is retained for reference and is not sent."}
          </p>
        </div>
        <a className="button button-secondary" href={isSimulator ? simulatorVenues[0].bookingUrl : previewAlert.matches[0]?.bookingUrl}>
          Official booking page
          <ExternalLink size={18} />
        </a>
      </div>

      <nav aria-label="Email variants" className="email-preview-tabs">
        <a
          className="button button-secondary"
          href={`/email-preview?variant=${variant}${isSimulator ? "" : "&mode=SIMULATOR"}${stateQuery}`}
        >
          {isSimulator ? "View course emails" : "View simulator emails"}
        </a>
        {previewVariants.map((option) => (
          <a
            aria-current={variant === option ? "page" : undefined}
            className={variant === option ? "button button-dark" : "button button-secondary"}
            href={`/email-preview?variant=${option}${isSimulator ? "&mode=SIMULATOR" : ""}${stateQuery}`}
            key={option}
          >
            {option === "morning"
              ? "Retired morning"
              : option === "setup"
                ? "Alert setup"
                : "Match alert"}
          </a>
        ))}
      </nav>

      <form action="/email-preview" method="get" style={{ display: "flex", flexWrap: "wrap", gap: 12, alignItems: "end", marginBottom: 20 }}>
        <input name="variant" type="hidden" value={variant} />
        {isSimulator ? <input name="mode" type="hidden" value="SIMULATOR" /> : null}
        <label htmlFor="email-state" style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gap: 6, minWidth: 0, maxWidth: "100%" }}>
          Sample venue state
          <select defaultValue={selectedState} id="email-state" name="state" style={{ padding: 10, minWidth: 0, width: "100%", maxWidth: "100%" }}>
            {emailPreviewStates.map(state => <option key={state.value} value={state.value}>{state.label}</option>)}
          </select>
        </label>
        <button className="button button-secondary" type="submit">Show sample</button>
      </form>

      <section className="preview-grid email-preview-layout" aria-label={`${title} email preview`}>
        <div className="preview-card email-browser-card">
          <div className="email-browser-chrome">
            <span />
            <span />
            <span />
            <strong>{subject} — preview@teetimespot.com</strong>
          </div>
          <EmailPreviewFrame
            className="email-frame email-status-frame"
            initialHeight={isInstant ? 1320 : 2480}
            key={`${isSimulator ? "simulator" : "course"}-${variant}-${selectedState}`}
            srcDoc={emailHtml}
            title={`Rendered ${title.toLowerCase()} email`}
          />
        </div>

        <aside className="preview-card preview-sidebar">
          <h2>Production behavior</h2>
          <div className="delivery-step">
            <Mail size={18} />
            <div>
              <strong>Match and status alerts</strong>
              <p className="meta">
                {isSimulator
                  ? "After the first check, we send matching simulator sessions or an initial status email. New matching sessions can trigger another email."
                  : "Your alert starts with a setup email. Matching tee times and changes to course monitoring can also trigger an email."}
              </p>
            </div>
          </div>
          <div className="delivery-step">
            <Bell size={18} />
            <div>
              <strong>Truthful availability</strong>
              <p className="meta">
                Only persisted pending matches receive a NEW badge; {isSimulator
                  ? "simulator sessions show their full start and end times for one bay."
                  : "previously shared times are shown separately when still available."}
              </p>
            </div>
          </div>
          <div className="alert alert-info">
            Daily morning emails are disabled. View your alert&apos;s current status in the
            dashboard at any time.
          </div>
        </aside>
      </section>
    </main>
  );
}
