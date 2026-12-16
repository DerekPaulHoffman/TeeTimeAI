import type { Metadata } from "next";
import { AlertCheckTiming } from "@/components/alert-check-timing";
import { AlertDateSwitcher } from "@/components/alert-date-switcher";
import Link from "next/link";
import { auth } from "@clerk/nextjs/server";
import {
  CalendarClock,
  CalendarDays,
  BookOpenText,
  CircleAlert,
  CircleOff,
  CirclePause,
  ChevronDown,
  Clock3,
  ExternalLink,
  Mail,
  MapPin,
  Play,
  Plus,
  ShieldAlert,
  Trees,
  Users
} from "lucide-react";

import { DashboardSignInActions } from "@/components/dashboard-sign-in-actions";
import { FacilityCourseRows } from "@/components/facility-course-rows";
import { loadSharedFacilityCourses } from "@/lib/courses/shared-facility-store";
import { selectKnownTeeTimes } from "@/lib/courses/known-tee-times";
import { SearchStatusActions } from "@/components/search-status-actions";
import { isCurrentSimulatorMatch } from "@/lib/simulators/current-availability";
import { getSimulatorAlertSummary, getSimulatorDashboardStatus } from "@/lib/simulators/dashboard-status";
import { getRequiredAppUser } from "@/lib/auth/current-user";
import { normalizeRequestedLayoutHoles } from "@/lib/courses/course-layout";
import {
  formatBookingWindowRelease,
  getActionableBookingWindowForTargetDate
} from "@/lib/courses/booking-window";
import { getCourseAlertSupport } from "@/lib/courses/intelligence";
import { formatObservationDateTime } from "@/lib/dates/observation-date-time";
import {
  getClerkPublishableKey,
  hasClerkConfig,
  hasDatabaseConfig
} from "@/lib/env";
import { getGoogleMapsSearchUrl } from "@/lib/maps";
import { prisma } from "@/lib/prisma";
import {
  getGooglePlacePhoto,
  type GooglePlacePhoto
} from "@/lib/places/google";
import { evaluateMonitoringGate } from "@/lib/automation/policy";
import { isAutomationHumanReviewProofCurrentOrPrior } from "@/lib/automation/course-monitoring-playbook";
import { hasDurableAutomationStalledEndpointProof } from "@/lib/customer-monitoring-status";
import {
  describeCourseCoverage,
  getDashboardAlertSummary,
  getDashboardCourseStatus
} from "@/lib/searches/dashboard-alert-summary";
import { COURSE_SETUP_WARNING_MS, readCourseSetupStartedAt } from "@/lib/searches/course-setup-deadline";
import { listTeeSearchesForUser } from "@/lib/searches/service";
import { SearchEmailDeliveryInProgressError } from "@/lib/users/pending-email";
import { formatCourseDistance } from "@/lib/email/course-facts";
import { getOwnerEmailState, type OwnerEmailState } from "@/lib/email/owner-email-state";
import { getSafeCustomerBookingUrl } from "@/lib/email/customer-booking-url";
import {
  buildCoursePriceEstimate,
  buildObservedBookableHoleSummary,
  getHeadlineBookableHoleCount,
  getHeadlineCoursePrice,
  type CoursePriceRange
} from "@/lib/pricing/course-prices";

import { getNotificationTitle, groupDashboardNotifications, notificationWindowEnded } from "@/lib/searches/dashboard-notifications";
import { MAX_QUEUED_SEARCHES_PER_USER } from "@/lib/validation/search-constraints";
import styles from "./notifications.module.css";

type DashboardSearches = Awaited<ReturnType<typeof listTeeSearchesForUser>>;

export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: "Dashboard",
  description: "Manage Tee Time Spot tee time alerts.",
  robots: {
    index: false,
    follow: false
  }
};

export default async function DashboardPage() {
  if (!hasDatabaseConfig()) {
    return <SetupState />;
  }

  if (!hasClerkConfig()) {
    return <AuthUnavailableState />;
  }

  const { userId } = await auth();
  if (!userId) {
    return <SignedOutState />;
  }

  let user: Awaited<ReturnType<typeof getRequiredAppUser>>;
  try {
    user = await getRequiredAppUser();
  } catch (error) {
    if (error instanceof SearchEmailDeliveryInProgressError) {
      return <EmailTransitionState />;
    }
    throw error;
  }
  const searches = await listTeeSearchesForUser(user.id);
  const distinctCourses = [...new Map(searches.filter(search => search.mode !== "SIMULATOR").flatMap(search => search.preferences).map(preference => [preference.courseId, preference.course])).values()];
  const facilityById = new Map(await Promise.all(distinctCourses.map(async course => [course.id, await loadSharedFacilityCourses(course)] as const)));
  const [coursePhotos, ownerEmailStates] = await Promise.all([
    loadDashboardCoursePhotos(searches, facilityById),
    loadOwnerEmailStates(user.id, searches),
  ]);

  return (
    <DashboardView
      facilityById={facilityById}
      searches={searches}
      canManage
      coursePhotos={coursePhotos}
      ownerEmailStates={ownerEmailStates}
      showRecipientEmail
    />
  );
}

function DashboardView({
  facilityById,
  searches,
  canManage,
  coursePhotos,
  ownerEmailStates,
  showRecipientEmail,
  notice
}: {
  facilityById: ReadonlyMap<string, import("@/lib/places/google").CourseCandidate[]>;
  searches: DashboardSearches;
  canManage: boolean;
  coursePhotos: ReadonlyMap<string, GooglePlacePhoto>;
  ownerEmailStates: ReadonlyMap<string, OwnerEmailState>;
  showRecipientEmail: boolean;
  notice?: string;
}) {
  const now = searches[0]?.availabilityObservedAt ?? new Date();
  const { activeGroups, historyGroups, slotsUsed, monitoredCourseCount } = groupDashboardNotifications(searches, now);
  const activeCount = activeGroups.length;
  const currentMatches = (search: DashboardSearches[number]) => search.matches.filter(
      (match) =>
        match.availabilityStatus === "AVAILABLE" &&
        match.startsAt > now &&
        (search.mode === "SIMULATOR" ? isCurrentSimulatorMatch(match, now) : evaluateMonitoringGate({ ...match.course, now }).disposition === "ACTIONABLE")
    );
  const availableMatches = activeGroups.flat().flatMap(currentMatches);
  function renderGroup(group: DashboardSearches) {
    const dates = group[0].alertGroupId ? group.map(row => row.date.toISOString().slice(0, 10)) : undefined;
    const card = (search: DashboardSearches[number]) => <DashboardSearchCard
      key={search.id} search={search} dates={dates} facilityById={facilityById} canManage={canManage}
      coursePhotos={coursePhotos} ownerEmailState={ownerEmailStates.get(search.id) ?? "FIRST_CHECK_PENDING"}
      showRecipientEmail={showRecipientEmail} />;
    if (group.length === 1) return card(group[0]);
    return <AlertDateSwitcher key={group[0].alertGroupId} panels={group.map(search => ({
      id: search.id, label: formatDashboardDate(search.date), card: card(search),
      hasMatches: search.status === "ACTIVE" && currentMatches(search).length > 0,
    }))} />;
  }
  const selectedCourseCount = monitoredCourseCount;
  const alertStatusCopy = `${activeCount} ${
    activeCount === 1 ? "alert" : "alerts"
  } active. See each course's status for what we can check.`;
  return (
    <main className={`dashboard-page ${styles.page}`}>
      <div className="dashboard-header">
        <div>
          <h1>My Alerts</h1>
          <p className="meta">Manage your saved alerts.</p>
        </div>
        <Link className="button button-dark" href="/search">
          <Plus size={16} />
          Find a tee time
        </Link>
      </div>

      {notice ? <div className="alert alert-info dashboard-alert"><p>{notice}</p></div> : null}

      <div className="dashboard-grid">
        <section className="dashboard-panel">
          <div className="panel-title-row">
            <h2>Active alerts</h2>
            <span className="status-pill active-count">{activeCount} active</span>
          </div>
          {activeGroups.length === 0 ? (
            <div className="empty-state">
              <CalendarClock size={28} />
              <h3>{searches.length === 0 ? "No alerts yet" : "No active alerts"}</h3>
              <p className="meta">
                Choose a course on Search and tap Notify me. We’ll email you when matching times become available.
              </p>
            </div>
          ) : (
            <div className="dashboard-list">
              {activeGroups.map(renderGroup)}
            </div>
          )}
          {historyGroups.length > 0 ? (
            <details className="dashboard-alert-history">
              <summary>Alert history <span>{historyGroups.length} paused, past or finished alerts</span></summary>
              <div className="dashboard-list dashboard-list-inactive">
                {historyGroups.map(renderGroup)}
              </div>
            </details>
          ) : null}
        </section>

        <aside className="dashboard-panel dashboard-sidebar">
          <h2>Alerts overview</h2>
          <p className="meta">{alertStatusCopy}</p>
          <dl className="sidebar-stat-list">
            <div>
              <dt>Matching openings</dt>
              <dd>{availableMatches.length}</dd>
            </div>
            <div>
              <dt>Courses &amp; venues</dt>
              <dd>{selectedCourseCount}</dd>
            </div>
            <div>
              <dt>Alert slots</dt>
              <dd>{slotsUsed}/{MAX_QUEUED_SEARCHES_PER_USER}</dd>
            </div>
          </dl>
          {slotsUsed >= MAX_QUEUED_SEARCHES_PER_USER ? <p className="dashboard-capacity-notice">All alert slots are in use. Remove an old alert to add another.</p> : null}
          <Link className="button button-dark dashboard-add-search" href="/search">
            <Plus size={16} />
            Find another course
          </Link>
        </aside>
      </div>
    </main>
  );
}

function DashboardSearchCard({
  dates,
  facilityById,
  search,
  canManage,
  coursePhotos,
  ownerEmailState,
  showRecipientEmail
}: {
  facilityById: ReadonlyMap<string, import("@/lib/places/google").CourseCandidate[]>;
  search: DashboardSearches[number];
  dates?: string[];
  canManage: boolean;
  coursePhotos: ReadonlyMap<string, GooglePlacePhoto>;
  ownerEmailState: OwnerEmailState;
  showRecipientEmail: boolean;
}) {
  const now = search.availabilityObservedAt ?? new Date();
  if (search.mode === "SIMULATOR") return <SimulatorDashboardCard dates={dates} search={search} canManage={canManage} coursePhotos={coursePhotos} ownerEmailState={ownerEmailState} showRecipientEmail={showRecipientEmail} />;
  const date = search.date.toISOString().slice(0, 10);
  const windowEnded = notificationWindowEnded(date, search.endTime, search.preferences.map(preference => preference.course.timeZone), now);
  const pendingSetupDeadline = nextPendingSetupDeadline(search, now);
  const setupStartedAt = readCourseSetupStartedAt(search);
  const availableSearchMatches = search.matches.filter(
    (match) =>
      match.availabilityStatus === "AVAILABLE" &&
      match.startsAt > now &&
      evaluateMonitoringGate({ ...match.course, now }).disposition === "ACTIONABLE"
  );
  const courseStatusById = new Map(search.preferences.map((preference) => {
    const course = preference.course;
    const isPublicCourse = course.isPublic === true;
    const latestProbe = search.probes.find((probe) => probe.courseId === course.id);
    const setupProbe = isPublicCourse && course.monitoringStatus?.state === "HEALTHY" ? preference.setupProbe : undefined;
    const bookingWindow = isPublicCourse
      ? getActionableBookingWindowForTargetDate(search.date, course)
      : null;
    const upcomingBookingWindow =
      bookingWindow && bookingWindow.opensAt > now &&
      latestProbe?.outcome !== "MATCH_FOUND" ? bookingWindow : null;
    const usesPhoneBooking = isPublicCourse &&
      ["PHONE_ONLY", "ONLINE_OR_PHONE", "CONTACT_COURSE"].includes(course.bookingMethod);
    const courseStatus = getDashboardCourseStatus({
      windowEnded: notificationWindowEnded(date, search.endTime, [course.timeZone], now),
      setupConfirmed: Boolean(setupProbe),
      availability: {
        alertStatus: search.status,
        outcome: latestProbe?.outcome,
        rawSummary: latestProbe?.rawSummary,
        qualifyingMatchCount: availableSearchMatches.filter(
          (match) => match.courseId === course.id
        ).length,
        players: search.players,
        startTime: search.startTime,
        endTime: search.endTime,
        bookingOpensLabel: upcomingBookingWindow
          ? upcomingBookingWindow.exactTime
            ? `when booking opens ${formatBookingWindowRelease(upcomingBookingWindow)}`
            : `around ${formatBookingWindowRelease(upcomingBookingWindow)}`
          : null
      },
      monitoring: {
        alertStatus: search.status,
        setupStartedAt,
        setupDeadlineAt: preference.setupDeadlineAt,
        setupDeadlineReached: preference.setupDeadlineReached,
        now,
        alertSupport: isPublicCourse ? getCourseAlertSupport(course) ?? null : null,
        bookingPhone: usesPhoneBooking ? course.bookingPhone ?? course.phone : null,
        automationEligibility: course.automationEligibility,
        automationReason: course.automationReason,
        latestProbe: latestProbe ?? setupProbe,
        discoveryStatus: preference.discoveryStatus,
        upcomingBookingWindow,
        monitoringState: course.monitoringStatus?.state ?? null,
        monitoringStateChangedAt: course.monitoringStatus?.stateChangedAt ?? null,
        supportIncidentStatus: course.supportIncident?.status ?? null,
        humanReviewReason: course.supportIncident?.humanReviewReason ?? null,
        incidentEscalatedAt: course.supportIncident?.escalatedAt ?? null,
        escalationDeadlineAt: course.supportIncident?.escalationDeadlineAt ?? null,
        automationPlaybookExhausted: course.supportIncident
          ? isAutomationHumanReviewProofCurrentOrPrior(
              course.supportIncident.attemptLedger,
              course.supportIncident.cycle
            )
          : null,
        automationStalledAtEndpoint: course.supportIncident
          ? hasDurableAutomationStalledEndpointProof({
              incidentId: course.supportIncident.id,
              incidentCycle: course.supportIncident.cycle,
              incidentStatus: course.supportIncident.status,
              humanReviewReason: course.supportIncident.humanReviewReason,
              incidentEscalatedAt: course.supportIncident.escalatedAt,
              escalationDeadlineAt: course.supportIncident.escalationDeadlineAt,
              monitoringState: course.monitoringStatus?.state ?? null,
              endpointEvents: course.supportIncident.monitoringEvents
            })
          : false,
        firstTimeLookup: Math.abs(
          course.createdAt.getTime() - search.createdAt.getTime()
        ) <= 2 * 60 * 1000
      }
    });
    return [course.id, courseStatus] as const;
  }));
  const currentStatuses = [...courseStatusById.values()];
  const active = search.status === "ACTIVE" && !windowEnded;
  const hasUnverified = currentStatuses.some(course => ["pending", "unavailable"].includes(course.tone));
  const warningAt = setupStartedAt.getTime() + COURSE_SETUP_WARNING_MS;
  const waiting = search.checkStatus === "WAITING" || search.checkStatus === "FAILED";
  const delayed = active && search.nextCheckAt && waiting &&
    search.nextCheckAt.getTime() + COURSE_SETUP_WARNING_MS <= now.getTime();
  const coverage = active && !delayed ? describeCourseCoverage(currentStatuses) : null;
  const refreshAt = active ? Math.min(
    pendingSetupDeadline ? Date.parse(pendingSetupDeadline) : Infinity,
    hasUnverified && warningAt > now.getTime() ? warningAt : Infinity,
    search.nextCheckAt && search.nextCheckAt > now ? search.nextCheckAt.getTime() + 5_000 : Infinity,
    search.nextCheckAt && !delayed && waiting && search.nextCheckAt <= now
      ? Math.min(search.nextCheckAt.getTime() + COURSE_SETUP_WARNING_MS, now.getTime() + 15_000) : Infinity,
  ) : Infinity;
  const summary = getDashboardAlertSummary({
    alertStatus: search.status,
    qualifyingMatchCount: availableSearchMatches.length,
    courseStatuses: [...courseStatusById.values()]
  });

  return (
    <article className="dashboard-row" data-single-course={search.preferences.length === 1} id={`alert-${search.id}`}>
      <details
        className="dashboard-alert-accordion"
      >
        <summary className="dashboard-alert-summary">
          <CourseImage name={search.preferences[0]?.course.name ?? "Course"} photo={coursePhotos.get(search.preferences[0]?.courseId ?? "") ?? coursePhotos.get(search.preferences[0]?.course.googlePlaceId ?? "")} />
          <div className="dashboard-alert-summary-heading">
            <span className={`status-pill ${search.status.toLowerCase()}`}>
              {search.status === "ACTIVE" ? <Play size={13} /> : <CirclePause size={13} />}
              {windowEnded && search.status === "ACTIVE" ? "Date passed" : summary.lifecycleLabel}
            </span>
            <h3>
              {getNotificationTitle(search.preferences)}
            </h3>
          </div>
          <div className="dashboard-alert-summary-copy">
            <strong>{search.status === "PAUSED" ? "Notifications paused" : search.status === "COMPLETED" ? "Notification ended" : search.status === "CANCELLED" ? "Notification cancelled" : summary.headline}</strong>
            {search.preferences.length > 1 ? <span className="dashboard-group-label">Group alert · {search.preferences.map(preference => preference.course.name).join(", ")}</span> : null}
            {delayed ? <strong>Checks are overdue. Use the official site for current times.</strong> : null}
            {coverage && (hasUnverified || currentStatuses.length > 1) ? <strong>{coverage}</strong> : null}
            {summary.coverageNotice ? <span>{summary.coverageNotice}</span> : null}
            {active && hasUnverified && pendingSetupDeadline ? <span>
              Check the official site now. Setup result by {formatObservationDateTime(new Date(pendingSetupDeadline), search.userTimeZone)}.
            </span> : null}
            {active && !delayed && search.checkStatus === "FAILED" ?
              <span>We couldn’t finish the last check. Use the official site for current times.</span> : null}
            {active && !delayed && waiting && search.nextCheckAt ?
              <span><AlertCheckTiming observed={now.getTime()} due={search.nextCheckAt.getTime()}
                retry={search.checkStatus === "FAILED"} zone={search.userTimeZone} /></span> : null}
            {active && (search.checkStatus === "CHECKING" || search.checkStatus === "QUEUED") ?
              <span>{search.checkStatus === "CHECKING" ? "Checking availability now…" :
                "Waiting to start the next check…"}</span> : null}
            <AlertSettings search={search} />
            <span className={`dashboard-email-status${ownerEmailState === "NOT_SENT" ? " dashboard-email-not-sent" : ""}`}>
              <Mail aria-hidden="true" size={12} />
              {ownerEmailState === "SENT"
                ? "Alert email sent for these settings"
                : ownerEmailState === "PREVIOUSLY_SENT"
                  ? "An alert email was sent previously"
                : ownerEmailState === "PENDING"
                  ? "Alert email pending for these settings"
                  : ownerEmailState === "NOT_SENT"
                    ? "No email sent for these alert settings"
                    : pendingSetupDeadline ? "First email pending initial check" : "No email sent for these alert settings"}
            </span>
          </div>
          <span className="dashboard-alert-summary-checked">
            {search.lastCheckedAt
              ? `Checked ${formatObservationDateTime(
                  search.lastCheckedAt,
                  search.userTimeZone
                )}`
              : search.status === "ACTIVE" ? pendingSetupDeadline ? "Check pending" : "No completed check" : "Checks stopped"}
          </span>
          <ChevronDown
            aria-hidden="true"
            className="dashboard-alert-summary-chevron"
            size={20}
          />
        </summary>
        <div className="dashboard-alert-body">
          <div className="dashboard-card-main">
        <div className="dashboard-card-topline">
          <div className="dashboard-card-title">
            <h3>{search.preferences.length === 1 ? "Course notification" : "Group notification"}</h3>
            <p className="dashboard-card-context">
              {search.requestedLayoutHoles
                ? `${search.requestedLayoutHoles}-hole courses`
                : "Any course layout"}
              {" · "}
              {showRecipientEmail
                ? `Alerts to ${search.alertEmail ?? search.user.email}${
                    search.additionalEmails.length > 0
                      ? ` +${search.additionalEmails.length} more`
                      : ""
                  }`
                : search.additionalEmails.length > 0
                  ? `${search.additionalEmails.length + 1} alert recipients`
                  : "Alerts to you"}
            </p>
          </div>
          {canManage ? (
            <SearchStatusActions
              key={search.id}
              searchId={search.id}
              status={search.status}
              windowEnded={windowEnded}
              initialDate={dates?.[0] ?? date}
              initialDates={dates}
              courseTimeZones={search.preferences.map(p => p.course.timeZone)}
              initialStartTime={search.startTime}
              initialEndTime={search.endTime}
              initialUserTimeZone={search.userTimeZone}
              initialPlayers={search.players}
              initialRequestedLayoutHoles={normalizeRequestedLayoutHoles(
                search.requestedLayoutHoles
              )}
              initialAdditionalEmails={search.additionalEmails}
              initialMuteReopenedTimes={search.muteReopenedTimes}
              initialCheckStatus={search.checkStatus}
              initialScheduleVersion={search.scheduleVersion}
              initialLastCheckedAt={search.lastCheckedAt?.toISOString() ?? null}
              initialNextCheckAt={search.nextCheckAt?.toISOString() ?? null}
              availabilityRefreshAt={Number.isFinite(refreshAt) ? new Date(refreshAt).toISOString() : null}
              availabilityRefreshDelayMs={Number.isFinite(refreshAt) ? refreshAt - now.getTime() : undefined}
              initialCoursePreferences={search.preferences.map((preference) => ({
                id: preference.id,
                courseName: preference.course.name,
                rank: preference.rank
              }))}
            />
          ) : (
            <span className="meta">Sign in to pause, edit, or cancel this alert.</span>
          )}
        </div>
        <div className="watch-course-list">
          {search.preferences.filter((preference, index) => {
            const members = facilityById.get(preference.courseId) ?? [];
            return !members.length || !search.preferences.slice(0, index).some(previous => members.some(member => member.courseId === previous.courseId));
          }).map((preference) => {
            const facilityCourses = facilityById.get(preference.courseId) ?? [];
            const isPublicCourse = preference.course.isPublic === true;
            const isPendingCourse = preference.course.isPublic === null;
            const monitoringGate = evaluateMonitoringGate({
              ...preference.course,
              now
            });
            const identityRecheckDue =
              preference.course.isPublic === false &&
              monitoringGate.requiresRevalidation;
            const latestProbe = search.probes.find(
              (probe) => probe.courseId === preference.course.id
            );
            const usesPhoneBooking =
              isPublicCourse &&
              ["PHONE_ONLY", "ONLINE_OR_PHONE", "CONTACT_COURSE"].includes(
                preference.course.bookingMethod
              );
            const bookingPhone = usesPhoneBooking
              ? preference.course.bookingPhone ?? preference.course.phone
              : null;
            const safeBookingUrl = isPublicCourse
              ? getSafeCustomerBookingUrl(preference.course.detectedBookingUrl)
              : undefined;
            const officialCourseUrl = safeBookingUrl ?? getSafeCustomerBookingUrl(preference.course.website);
            const officialCourseLinkLabel = !isPublicCourse
              ? "Course information"
              : safeBookingUrl
                ? preference.course.bookingMethod === "CONTACT_COURSE"
                  ? "Official request page"
                  : "Official booking page"
                : "Official site";
            const courseStatus = courseStatusById.get(preference.course.id)!;
            const bookingEvidence = {
              bookingFacts: preference.course.bookingFacts,
              probes: [],
              matches: []
            };
            const priceEstimate = buildCoursePriceEstimate(bookingEvidence);
            const observedHoles = buildObservedBookableHoleSummary(bookingEvidence);
            const physicalHoleCount = getHeadlineBookableHoleCount(
              preference.course.layoutHoleCounts
            );
            const bookableHoleCount =
              physicalHoleCount ??
              getHeadlineBookableHoleCount(observedHoles.holeCounts);
            const headlinePrice = getHeadlineCoursePrice(
              priceEstimate,
              bookableHoleCount ? [bookableHoleCount] : []
            );
            const courseGuideUrl =
              preference.course.profile &&
              ["PUBLISHED", "STALE"].includes(preference.course.profile.status)
                ? `/courses/${preference.course.profile.canonicalSlug}`
                : null;

            return (
              <div className="watch-course-row" key={preference.id}>
                <CourseImage
                  name={preference.course.name}
                  photo={
                    coursePhotos.get(preference.courseId) ?? (preference.course.googlePlaceId
                      ? coursePhotos.get(preference.course.googlePlaceId)
                      : undefined)
                  }
                  rank={search.preferences.length > 1 ? preference.rank : undefined}
                />
                <div className="watch-course-copy">
                  <div className="figma-course-badges watch-course-badges">
                    {isPublicCourse ? (
                      <span className="figma-course-pill is-public">
                        <Trees size={11} /> Public
                      </span>
                    ) : isPendingCourse ? (
                      <span className="figma-course-pill is-unverified">
                        <CircleAlert size={11} /> Verifying course
                      </span>
                    ) : (
                      <span className="figma-course-pill is-official-site-only">
                        <CircleOff size={11} />
                        {identityRecheckDue
                          ? "Confirming course details"
                          : "Not available for alerts"}
                      </span>
                    )}
                    {typeof preference.course.rating === "number" ? (
                      <span
                        className="figma-course-pill is-detail"
                        title={
                          preference.course.ratingObservedAt
                            ? `Rating last observed ${formatObservationDate(preference.course.ratingObservedAt)}`
                            : "Last observed course rating"
                        }
                      >
                        {preference.course.rating.toFixed(1)}
                      </span>
                    ) : null}
                    {typeof preference.distanceMetersAtSelection === "number" ? (
                      <span
                        className="figma-course-pill is-detail"
                        title="Distance when this course was selected"
                      >
                        {formatCourseDistance(preference.distanceMetersAtSelection)}
                      </span>
                    ) : null}
                    {bookableHoleCount && !facilityCourses.length ? (
                      <span
                        className="figma-course-pill is-detail"
                        title={
                          physicalHoleCount
                            ? "Verified physical course layout"
                            : observedHoles.observedAt
                              ? `Official booking options last observed ${formatObservationDate(observedHoles.observedAt)}`
                              : "Last observed official booking options"
                        }
                      >
                        {bookableHoleCount}H
                      </span>
                    ) : null}
                    {headlinePrice && !facilityCourses.length ? (
                      <span
                        className="figma-course-pill is-price"
                        title={`Official ${headlinePrice.holes}-hole rates last observed ${formatObservationDate(headlinePrice.range.observedAt ?? priceEstimate?.observedAt)}`}
                      >
                        {formatCoursePriceRange(headlinePrice.range)}
                      </span>
                    ) : null}
                  </div>
                  <strong>{preference.course.name}</strong>
                  <p className="meta">
                    <MapPin size={12} />
                    {getCompactLocation(preference.course.address)} - {preference.course.timeZone}
                  </p>
                  {facilityCourses.length ? <FacilityCourseRows courses={facilityCourses}
                    timeFilters={{ date, startTime: search.startTime, endTime: search.endTime, players: search.players }}
                    savedTimes={Object.fromEntries(facilityCourses.map(member => [member.courseId!, search.status === "ACTIVE" ? selectKnownTeeTimes(
                      availableSearchMatches.filter(match => match.courseId === member.courseId).map(match => ({ ...match, holes: match.holes ?? null, priceCents: match.priceCents ?? null, lastConfirmedAt: match.lastConfirmedAt ?? match.lastSeenAt })),
                      member.timeZone, date, now) : []]))}
                    savedStatuses={Object.fromEntries(search.preferences.map(member => {
                    const status = courseStatusById.get(member.courseId)!;
                    const probe = search.probes.find(probe => probe.courseId === member.courseId);
                    return [member.courseId, { label: status.label, detail: status.detail + (probe ? ` Checked ${formatObservationDateTime(probe.observedAt, search.userTimeZone)}.` : "") }];
                  }))} /> : <div
                    className={`watch-course-availability is-${courseStatus.tone}`}
                  >
                    <div className="watch-course-availability-heading">
                      <span
                        aria-hidden="true"
                        className="watch-course-status-emoji"
                      >
                        {courseStatus.emoji}
                      </span>
                      <strong>{courseStatus.label}</strong>
                    </div>
                    <p>
                      {courseStatus.detail}
                      {latestProbe
                        ? ` Checked ${formatObservationDateTime(
                            latestProbe.observedAt,
                            search.userTimeZone
                          )}.`
                        : ""}
                    </p>
                  </div>}
                </div>
                <div className="watch-course-links">
                  <a
                    href={getGoogleMapsSearchUrl(preference.course)}
                    rel="noreferrer"
                    target="_blank"
                  >
                    Google Maps <ExternalLink size={11} />
                  </a>
                  {officialCourseUrl ? (
                    <a
                      href={officialCourseUrl}
                      rel="noreferrer"
                      target="_blank"
                    >
                      {officialCourseLinkLabel}{" "}
                      <ExternalLink size={11} />
                    </a>
                  ) : null}
                  {courseGuideUrl ? (
                    <Link href={courseGuideUrl as `/courses/${string}`}>
                      Course Guide <BookOpenText size={11} />
                    </Link>
                  ) : null}
                  {bookingPhone ? (
                    <a href={`tel:${formatTelephoneHref(bookingPhone)}`}>
                      Call {bookingPhone}
                    </a>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>
          </div>
        </div>
      </details>
      <DashboardMatchingTimes matches={availableSearchMatches} mode="GOLF" showCourseName={search.preferences.length > 1} />
    </article>
  );
}

function AlertSettings({ search }: { search: DashboardSearches[number] }) {
  return (
    <div className="dashboard-settings" aria-label="Alert settings">
      <span><CalendarDays aria-hidden="true" size={14} />{formatDashboardDate(search.date)}</span>
      <span><Clock3 aria-hidden="true" size={14} />{formatTimeLabel(search.startTime)}–{formatTimeLabel(search.endTime)}</span>
      <span><Users aria-hidden="true" size={14} />{search.players} {search.players === 1 ? "golfer" : "golfers"}</span>
      {search.preferences.length > 1 ? <span>{search.preferences.length} {search.mode === "SIMULATOR" ? "venues" : "courses"}</span> : null}
    </div>
  );
}

function formatDashboardDate(date: Date) {
  // The database stores a calendar day at UTC midnight, not a local tee time.
  return date.toLocaleDateString("en-US", {
    timeZone: "UTC",
    weekday: "short",
    month: "short",
    day: "numeric"
  });
}

function formatObservationDate(value: Date | string | undefined) {
  if (!value) return "an earlier check";
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "an earlier check";
  return date.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric"
  });
}

function formatCoursePriceRange(range: CoursePriceRange) {
  const format = (value: number) =>
    new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: "USD",
      maximumFractionDigits: value % 100 === 0 ? 0 : 2
    }).format(value / 100);
  const minimum = format(range.minPriceCents);
  const maximum = format(range.maxPriceCents);
  return minimum === maximum ? minimum : `${minimum}–${maximum}`;
}

function DashboardMatchingTimes({ matches, mode, showCourseName }: {
  matches: DashboardSearches[number]["matches"];
  mode: "GOLF" | "SIMULATOR";
  showCourseName: boolean;
}) {
  if (!matches.length) return null;
  const groups = new Map<string, typeof matches>();
  for (const match of matches) {
    const key = `${match.courseId}:${match.offeringId ?? "golf"}`;
    const group = groups.get(key);
    if (group) group.push(match);
    else groups.set(key, [match]);
  }
  return (
    <div className="dashboard-matching-times" aria-label={mode === "SIMULATOR" ? "Matching simulator sessions" : "Matching tee times"}>
      {[...groups].map(([key, times]) => {
        const course = times[0].course;
        const formatter = new Intl.DateTimeFormat("en-US", { timeZone: course.timeZone, hour: "numeric", minute: "2-digit" });
        const zone = new Intl.DateTimeFormat("en-US", { timeZone: course.timeZone, timeZoneName: "short" }).formatToParts(times[0].startsAt).find(part => part.type === "timeZoneName")?.value;
        return <section className="known-tee-times" key={key}>
          <p>{showCourseName ? `${course.name} · ` : ""}Course-local times · {zone}</p>
          <div className="known-tee-time-list">
            {times.map(match => {
              const start = formatter.format(match.startsAt);
              const detail = mode === "SIMULATOR" && match.endsAt
                ? `${start}–${formatter.format(match.endsAt)}, ${(match.endsAt.getTime() - match.startsAt.getTime()) / 60_000} minutes`
                : `${start}, ${match.availableSpots} spots${match.holes ? `, ${match.holes} holes` : ""}`;
              return <a className="known-tee-time" key={match.id} href={match.bookingUrl} target="_blank" rel="noreferrer" aria-label={`${course.name}, ${detail}, official booking page`} title={`${detail}. You book direct on the official site.`}>
                <strong>{start}</strong>
              </a>;
            })}
          </div>
        </section>;
      })}
    </div>
  );
}

function formatTimeLabel(value: string) {
  if (value === "24:00") return "12:00 AM";
  const [hourValue, minute = "00"] = value.split(":");
  const hour = Number(hourValue);
  if (!Number.isFinite(hour)) {
    return value;
  }

  const suffix = hour >= 12 ? "PM" : "AM";
  const displayHour = hour % 12 || 12;
  return `${displayHour}:${minute} ${suffix}`;
}

function getCompactLocation(address: string | null) {
  if (!address) {
    return "Course location";
  }

  const parts = address.split(",").map((part) => part.trim()).filter(Boolean);
  if (parts.length >= 3) {
    return `${parts.at(-3)}, ${parts.at(-2)}`;
  }

  return address;
}

function formatTelephoneHref(phone: string) {
  return phone.trim().replace(/(?!^\+)[^\d]/g, "");
}

function CourseImage({
  name,
  photo,
  rank
}: {
  name: string;
  photo?: GooglePlacePhoto;
  rank?: number;
}) {
  const imageUrl = photo
    ? `/api/courses/photo?ref=${encodeURIComponent(photo.photoReference)}`
    : null;
  const attribution = photo?.authorAttributions
    .map((item) => item.displayName?.trim())
    .filter((displayName): displayName is string => Boolean(displayName))
    .join(", ");

  return (
    <div
      aria-label={imageUrl ? `${name} course photo` : `${name} photo unavailable`}
      className={`dashboard-course-image${imageUrl ? "" : " dashboard-course-image-empty"}`}
      role="img"
      style={imageUrl ? { backgroundImage: `url("${imageUrl}")` } : undefined}
      title={attribution ? `${name} photo by ${attribution}` : name}
    >
      {!imageUrl ? <Trees aria-hidden="true" className="dashboard-course-placeholder-icon" /> : null}
      {rank !== undefined ? <span className="dashboard-course-rank">{rank}</span> : null}
      {attribution ? (
        <span className="dashboard-course-attribution">Photo: {attribution}</span>
      ) : null}
    </div>
  );
}

function SimulatorDashboardCard({ search, dates, canManage, coursePhotos, ownerEmailState, showRecipientEmail }: {
  dates?: string[];
  search: DashboardSearches[number]; canManage: boolean; coursePhotos: ReadonlyMap<string, GooglePlacePhoto>;
  ownerEmailState: OwnerEmailState; showRecipientEmail: boolean;
}) {
  const now = search.availabilityObservedAt ?? new Date();
  const date = search.date.toISOString().slice(0, 10);
  const ended = notificationWindowEnded(date, search.endTime, search.preferences.map(preference => preference.course.timeZone), now);
  const pendingSetupDeadline = nextPendingSetupDeadline(search, now);
  const matches = [...new Map(search.matches.filter(match => isCurrentSimulatorMatch(match, now)).map(match =>
    [[match.offeringId, match.startsAt.toISOString(), match.endsAt?.toISOString(), match.bookingUrl].join("|"), match])).values()];
  const venues = search.preferences.map(preference => {
    const offering = preference.offering;
    const probe = search.probes.find(observation => observation.offeringId === offering?.id);
    const venueMatches = [...new Map(matches.filter(match => match.offeringId === offering?.id).map(match =>
      [[match.startsAt.toISOString(), match.endsAt?.toISOString(), match.bookingUrl].join("|"), match])).values()];
    const status = getSimulatorDashboardStatus({ offering, probe, setupProbe: preference.setupProbe, currentMatchCount: venueMatches.length,
      alertStatus: search.status, windowEnded: notificationWindowEnded(date, search.endTime, [preference.course.timeZone], now),
      website: preference.course.website, now, discoveryStatus: preference.discoveryStatus,
      setupDeadlineAt: preference.setupDeadlineAt, setupDeadlineReached: preference.setupDeadlineReached,
      setupBookingOpensAt: preference.setupBookingOpensAt });
    return { preference, venueMatches, status };
  });
  const availabilityRefreshAt = [
    ...(pendingSetupDeadline ? [pendingSetupDeadline] : []),
    ...venues.flatMap(({ preference, status }) =>
      status.kind === "BOOKING_NOT_OPEN" && preference.setupBookingOpensAt && preference.setupBookingOpensAt > now
        ? [preference.setupBookingOpensAt.toISOString()] : []),
  ].sort()[0] ?? null;
  return <article className="dashboard-row" data-single-course={search.preferences.length === 1} id={`alert-${search.id}`}>
    <details className="dashboard-alert-accordion">
      <summary className="dashboard-alert-summary">
        <CourseImage name={search.preferences[0]?.course.name ?? "Venue"} photo={coursePhotos.get(search.preferences[0]?.course.googlePlaceId ?? "")} />
        <div className="dashboard-alert-summary-heading"><span className={`status-pill ${search.status.toLowerCase()}`}>{ended && search.status === "ACTIVE" ? "Date passed" : search.status}</span><h3>{getNotificationTitle(search.preferences)}</h3></div>
        <div className="dashboard-alert-summary-copy">
          <strong>{ended ? "Search window ended" : search.status === "PAUSED" ? "Notifications paused" : search.status === "COMPLETED" ? "Notification ended" : search.status === "CANCELLED" ? "Notification cancelled" : matches.length ? `${matches.length} matching ${matches.length === 1 ? "session" : "sessions"}` : getSimulatorAlertSummary(venues.map(venue => venue.status))}</strong>
          <AlertSettings search={search} />
          <span className={`dashboard-email-status${ownerEmailState === "NOT_SENT" ? " dashboard-email-not-sent" : ""}`}>
            <Mail aria-hidden="true" size={12} />
            {ownerEmailState === "SENT" ? "Alert email sent for these settings" : ownerEmailState === "PREVIOUSLY_SENT" ? "An alert email was sent previously" : ownerEmailState === "PENDING" ? "Alert email pending for these settings" : ownerEmailState === "NOT_SENT" || !pendingSetupDeadline ? "No email sent for these alert settings" : "First email pending initial check"}
          </span>
        </div>
        <span className="dashboard-alert-summary-checked">
          {search.lastCheckedAt ? `Checked ${formatObservationDateTime(search.lastCheckedAt, search.userTimeZone)}` : search.status === "ACTIVE" ? pendingSetupDeadline ? "Check pending" : "No completed check" : "Checks stopped"}
        </span>
        <ChevronDown aria-hidden="true" className="dashboard-alert-summary-chevron" size={20} />
      </summary>
      <div className="dashboard-alert-body">
        <div className="dashboard-card-main">
        <div className="dashboard-card-topline">
          <div className="dashboard-card-title">
            <h3>{search.preferences.length === 1 ? "Course notification" : "Group notification"}</h3>
            <p className="dashboard-card-context">
              Simulator · {showRecipientEmail ? `Alerts to ${search.alertEmail ?? search.user.email}${search.additionalEmails.length ? ` +${search.additionalEmails.length} more` : ""}` : search.additionalEmails.length ? `${search.additionalEmails.length + 1} alert recipients` : "Alerts to you"}
            </p>
          </div>
          {canManage ? <SearchStatusActions mode="SIMULATOR" searchId={search.id} windowEnded={ended} status={search.status}
            initialDate={dates?.[0] ?? date} initialDates={dates} courseTimeZones={search.preferences.map(p => p.course.timeZone)}
            initialStartTime={search.startTime} initialEndTime={search.endTime} initialUserTimeZone={search.userTimeZone}
            initialPlayers={search.players} initialRequestedLayoutHoles={null}
            initialAdditionalEmails={search.additionalEmails} initialCheckStatus={search.checkStatus} initialScheduleVersion={search.scheduleVersion}
            initialLastCheckedAt={search.lastCheckedAt?.toISOString() ?? null} initialNextCheckAt={search.nextCheckAt?.toISOString() ?? null}
            availabilityRefreshAt={availabilityRefreshAt}
            availabilityRefreshDelayMs={availabilityRefreshAt ? Date.parse(availabilityRefreshAt) - now.getTime() : undefined}
            initialCoursePreferences={search.preferences.map(preference => ({ id: preference.id, courseName: preference.course.name, rank: preference.rank }))} /> : <span className="meta">Sign in to pause, edit, or cancel this alert.</span>}
        </div>
        <div className="watch-course-list">
        {venues.map(({ preference, status: venueStatus }) => {
          return <div className="watch-course-row" key={preference.id}>
            <CourseImage name={preference.course.name} photo={preference.course.googlePlaceId ? coursePhotos.get(preference.course.googlePlaceId) : undefined} rank={search.preferences.length > 1 ? preference.rank : undefined} />
            <div className="watch-course-copy">
              <div className="figma-course-badges watch-course-badges">
                <span className="figma-course-pill is-detail">Simulator</span>
              </div>
              <strong>{preference.course.name}</strong>
              <p className="meta"><MapPin aria-hidden="true" size={12} />{getCompactLocation(preference.course.address)}</p>
              <div className="watch-course-availability">
                <div className="watch-course-availability-heading"><strong>{venueStatus.label}</strong></div>
                {venueStatus.detail ? <p>{venueStatus.detail}</p> : null}
              </div>
            </div>
            <div className="watch-course-links">
              {venueStatus.officialUrl ? <a href={venueStatus.officialUrl} target="_blank" rel="noreferrer">{venueStatus.officialLinkLabel} <ExternalLink aria-hidden="true" size={14} /></a> : null}
              <a href={getGoogleMapsSearchUrl(preference.course)} target="_blank" rel="noreferrer">Google Maps <ExternalLink aria-hidden="true" size={14} /></a>
            </div>
          </div>;
        })}
        </div>
        <p className="meta dashboard-booking-note">Availability can change. You book direct.</p>
        </div>
      </div>
    </details>
    <DashboardMatchingTimes matches={matches} mode="SIMULATOR" showCourseName={search.preferences.length > 1} />
  </article>;
}

function nextPendingSetupDeadline(search: DashboardSearches[number], now: Date) {
  if (search.status !== "ACTIVE") return null;
  const next = search.preferences.filter(preference => !preference.setupDeadlineReached).map(preference => preference.setupDeadlineAt)
    .filter(deadline => deadline > now)
    .sort((left, right) => left.getTime() - right.getTime())[0];
  return next?.toISOString() ?? null;
}

async function loadOwnerEmailStates(userId: string, searches: DashboardSearches) {
  const states = new Map<string, OwnerEmailState>();
  if (searches.length === 0) return states;

  const currentGenerationBySearch = new Map(
    searches.map((search) => [search.id, search.alertGeneration]),
  );
  const [deliveries, generationClocks] = await Promise.all([
    prisma.searchEmailDelivery.groupBy({
      by: ["teeSearchId", "alertGeneration", "status"],
      where: {
        teeSearchId: { in: searches.map((search) => search.id) },
        isOwnerRecipient: true,
        kind: { not: "DAILY" },
      },
    }),
    prisma.teeSearch.findMany({
      where: { userId, id: { in: searches.map((search) => search.id) } },
      select: {
        id: true,
        alertGeneration: true,
        createdAt: true,
        statusEmailSnapshot: true,
      },
    }),
  ]);
  const generationClockBySearch = new Map(
    generationClocks.map((search) => [search.id, search]),
  );
  const statusesBySearch = new Map<string, Set<string>>();
  const previouslySentSearches = new Set<string>();
  for (const delivery of deliveries) {
    if (delivery.alertGeneration !== currentGenerationBySearch.get(delivery.teeSearchId)) {
      if (delivery.status === "SENT") previouslySentSearches.add(delivery.teeSearchId);
      continue;
    }
    const statuses = statusesBySearch.get(delivery.teeSearchId) ?? new Set<string>();
    statuses.add(delivery.status);
    statusesBySearch.set(delivery.teeSearchId, statuses);
  }

  for (const search of searches) {
    const statuses = statusesBySearch.get(search.id);
    const generationClock = generationClockBySearch.get(search.id);
    states.set(search.id, getOwnerEmailState({
      statuses,
      previouslySent: previouslySentSearches.has(search.id),
      status: search.status,
      alertGeneration: search.alertGeneration,
      createdAt: generationClock?.createdAt ?? search.createdAt,
      statusEmailSnapshot: generationClock?.statusEmailSnapshot,
      lastCheckedAt: search.lastCheckedAt,
    }));
  }
  return states;
}

async function loadDashboardCoursePhotos(searches: DashboardSearches, facilities: ReadonlyMap<string, import("@/lib/places/google").CourseCandidate[]>) {
  const googlePlaceIds = Array.from(
    new Set(
      [...searches.flatMap((search) =>
        search.preferences.flatMap((preference) =>
          preference.course.googlePlaceId && !preference.course.isManual
            ? [preference.course.googlePlaceId]
            : []
        )
      ), ...[...facilities.values()].flat().map(course => course.googlePlaceId).filter(Boolean)]
    )
  );
  const photos = await Promise.all(
    googlePlaceIds.map(async (googlePlaceId) => {
      const photo = await getGooglePlacePhoto(googlePlaceId);
      return [googlePlaceId, photo] as const;
    })
  );

  const result = new Map(
    photos.filter(
      (entry): entry is readonly [string, GooglePlacePhoto] => entry[1] !== null
    )
  );
  for (const courses of facilities.values()) for (const course of courses) {
    const photo = result.get(course.googlePlaceId);
    if (photo && course.courseId) result.set(course.courseId, photo);
  }
  return result;
}

function SetupState() {
  return (
    <main className="dashboard-page">
      <div className="empty-state">
        <ShieldAlert size={30} />
        <h1>Dashboard setup needed</h1>
        <p className="meta">
          The dashboard is ready, but saved searches need database access before they can load.
        </p>
        <Link className="button button-dark" href="/#start">
          Preview intake
        </Link>
      </div>
    </main>
  );
}

function SignedOutState() {
  return (
    <main className="dashboard-page dashboard-auth-page">
      <section className="empty-state empty-state-auth">
        <span className="empty-state-auth-icon" aria-hidden="true">
          <ShieldAlert size={26} />
        </span>
        <h1>Sign in to manage searches</h1>
        <p className="meta">
          Your saved tee time searches are tied to your account. Sign in to view, pause, or
          update them.
        </p>
        <DashboardSignInActions publishableKey={getClerkPublishableKey()!} />
      </section>
    </main>
  );
}

function EmailTransitionState() {
  return (
    <main className="dashboard-page">
      <div className="empty-state">
        <Mail size={30} />
        <h1>Updating your alert email</h1>
        <p className="meta">
          An alert was already being finalized, so Tee Time Spot is safely finishing it before
          switching future messages to your new account email.
        </p>
        <Link className="button button-dark" href="/dashboard">
          Refresh dashboard
        </Link>
      </div>
    </main>
  );
}

function AuthUnavailableState() {
  return (
    <main className="dashboard-page">
      <div className="empty-state">
        <ShieldAlert size={30} />
        <h1>Account access is temporarily unavailable</h1>
        <p className="meta">
          Saved alerts stay private while sign-in is being configured. Email alerts continue
          running normally.
        </p>
        <Link className="button button-dark" href="/search">
          Back to search
        </Link>
      </div>
    </main>
  );
}
