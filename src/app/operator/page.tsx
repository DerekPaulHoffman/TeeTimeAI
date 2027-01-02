import { loadProgressReports } from "@/lib/operator/progress-reports";
import { AUTOMATION_WORKERS, isAutomationWorkerOverdue } from "@/lib/automation/worker-state";
import { calendarActivitySummary, calendarReturnSummaries, maxSampleGap, ownerReviewMessage,
  repairDay, type Progress } from "@/lib/automation/responder-progress";
import { loadCoverage, lookupFields } from "@/lib/operator/coverage";
import { pageIndex, pageLink, Pager, TabBar, Verification, type Query } from "./verification";
import { ReferralReport } from "./referral-report";
import { SourceRechecks } from "./rechecks";
import { Suspense, use } from "react";
import "./health.css";
import type { Metadata, Route } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { auth } from "@clerk/nextjs/server";
import {
  Activity,
  AlertTriangle,
  BellRing,
  CheckCircle2,
  Clock3,
  ExternalLink,
  Link2,
  ShieldAlert,
  Users,
  Wrench
} from "lucide-react";

import { OperatorRecentUsers } from "@/components/operator-recent-users";
import { OperatorPhoneNotifications } from "@/components/operator-phone-notifications";
import { getOperatorNotificationConfig } from "@/lib/operator-notifications/config";
import { hasClerkConfig } from "@/lib/env";
import { getCurrentOperator } from "@/lib/operator/auth";
import {
  COURSE_STATUS_GUIDE,
  filterCourseInventory,
  listCourseStates,
  parseCourseDiagnosticFilter,
  parseCourseInventoryView,
  parseCourseStateFilter,
  summarizeCourseDiagnostics,
  type CourseDiagnosticKey,
  type CourseInventoryItem
} from "@/lib/operator/course-status";
import {
  isFailedAutomationWorkerOutcome,
  loadOperatorOverview,
  type OperatorOverview
} from "@/lib/operator/overview";
import { parseOperatorRange } from "@/lib/operator/time";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export const metadata: Metadata = {
  title: "Site overview",
  description: "Private Tee Time Spot site and monitoring overview.",
  referrer: "no-referrer",
  robots: {
    index: false,
    follow: false
  }
};

type OperatorPageProps = {
  searchParams: Promise<Query & {
    courseView?: string;
    issue?: string;
    q?: string;
    range?: string;
    state?: string;
  }>;
};

export default async function OperatorPage({ searchParams }: OperatorPageProps) {
  if (!hasClerkConfig()) {
    notFound();
  }
  const clerkAuth = await auth();
  if (!clerkAuth.userId) {
    return clerkAuth.redirectToSignIn({ returnBackUrl: "/operator" });
  }
  const operator = await getCurrentOperator();
  if (!operator) {
    notFound();
  }

  const params: Query = {};
  for (const [key,value] of Object.entries(await searchParams)) {
    if (typeof value === "string") params[key] = value.slice(0,100);
  }
  const tab = ["overview","coverage","responder","discovery","customers"].includes(params.tab??"")
    ? params.tab! : params.courseView || params.issue || params.q || params.state ? "responder" : "overview";
  const days = parseOperatorRange(params.range);
  const now = new Date();
  const reports=tab==="overview" || tab==="responder"
    ? loadProgressReports(now,tab==="overview"?2:1).catch(()=>null) : undefined;
  const [overview,coverage,history] = await Promise.all([loadOperatorOverview({ days,now,tab,streamCampaign:tab==="responder" }),
    tab==="overview" || tab==="coverage" ? loadCoverage(now,reports) : null, reports]);
  const progress=history?.latest??null;
  const filters = {
    diagnostic: parseCourseDiagnosticFilter(params.issue),
    query: params.q?.trim().slice(0, 80) ?? "",
    state: parseCourseStateFilter(params.state),
    view: parseCourseInventoryView(params.courseView)
  };

  const phoneConfig = getOperatorNotificationConfig();
  return (
    <OperatorDashboard progress={progress} checkedAt={+now} tab={tab} params={params} coverage={coverage}
      filters={filters}
      overview={overview}
      phoneNotifications={phoneConfig?.ownerEmail === operator.email}
    />
  );
}

function verificationTime(sample: Progress, now: number) {
  const minutes=Math.floor((now-sample.checked)/60000);
  const age=minutes<60 ? minutes+" min" : Math.floor(minutes/60)+" h "+minutes%60+" min";
  return "Last verification report "+formatDateTime(new Date(sample.checked))+" · "+age+" ago";
}

function ResponderProgress({sample,now}:{sample:Progress|null;now:number}) {
  if (!sample) return <p>No verified responder report is available. Check worker health below.</p>;
  const stale=sample.checked>now || now-sample.checked>maxSampleGap;
  const tests=!stale && sample.evidenceVersion===6 && sample.outdoorTests &&
    sample.outdoorTests.since<=sample.checked && sample.checked-sample.outdoorTests.since<=86400000
    ? sample.outdoorTests : undefined;
  const activity=calendarActivitySummary(sample,now);
  const others=!stale && sample.evidenceVersion===6 && sample.otherOutdoorRepairs?.every(r=>
    r.at<=sample.checked && sample.checked-r.at<7*86400000) ? sample.otherOutdoorRepairs : undefined;
  const day=repairDay(sample.checked)===repairDay(now)?" today":" yesterday";
  const restored=calendarReturnSummaries(sample,now);
  const minutes=sample.since?Math.max(0,Math.floor((sample.checked-sample.since)/60000)):0;
  const duration=minutes>=1440?Math.floor(minutes/1440)+"d "+Math.floor(minutes%1440/60)+"h":
    minutes>=60?Math.floor(minutes/60)+"h "+minutes%60+"m":minutes+"m";
  return <div className="responder-progress">
    <div><strong>Original 35 venues</strong>
      <span>{sample.reviewedOutdoor+sample.reviewedSimulators} sources reviewed</span>
      {!stale && sample.watchedLimits && <>
        {sample.watchedLimits.length>0 && <span>{sample.watchedLimits.length} outdoor {sample.watchedLimits.length===1?"site":"sites"} scheduled at last report</span>}
        {!!sample.classifiedOutdoor && <span>{sample.classifiedOutdoor} classified</span>}
        {!!sample.unverifiedOutdoor && <span>{sample.unverifiedOutdoor} under review</span>}
      </>}</div>
    <div><strong>{stale || sample.evidenceVersion!==6?"Awaiting current counts":
      sample.outdoor+" of 27 outdoor · "+sample.simulators+" of 8 indoor"}</strong>
      <span>Monitoring requires two successful checks</span>
      {tests && <span>
        {sample.outdoor===0 && tests.tested===0
          ? <strong role="status">No original outdoor progress. {tests.selected
            ? tests.selected+" selected for testing, no results"
            : "None of the 27 selected for testing"}</strong>
          : <>Original outdoor tests · {tests.selected} selected · {tests.tested} with results</>}
        {sample.checked-tests.since===86400000?" in 24h":" since "+formatDateTime(new Date(tests.since))}
      </span>}
      {sample.regressions>0 && <span>{sample.regressions} lost coverage</span>}
      {!stale && !!sample.deferredRentals && <span>{sample.deferredRentals} waiting for a free reader at last report</span>}</div>
    <div><strong>{stale || sample.evidenceVersion!==6?"Last verified report":
      sample.today+day+" · "+sample.week+" in 7 days"}</strong>
      <span>Original 35 · First repairs still working at last report</span>
      {others && <div className="other-outdoor-repairs">
        <span>Other outdoor courses · Verified automatic repairs</span>
        <strong>{others.filter(r=>repairDay(r.at)===repairDay(sample.checked)).length}{day} · {others.length} in 7 days</strong>
        {others.length===1 && <span>{others[0].name} · {formatDateTime(new Date(others[0].at))}</span>}
        {others.length>1 && <details className="calendar-recoveries">
          <summary>View verified courses</summary>
          {others.map(r=><span key={r.id}>{r.name} · {formatDateTime(new Date(r.at))}</span>)}
        </details>}
      </div>}
      {restored.length===1 && <span>{restored[0].name} calendar recovered automatically · Two checks confirmed {formatDateTime(new Date(restored[0].at))}</span>}
      {restored.length>1 && <details className="calendar-recoveries">
        <summary>{restored.length} calendars restored · last 24h</summary>
        <span>Each passed two automatic checks.</span>
        {restored.map(r=><span key={r.name}>{r.name} · {formatDateTime(new Date(r.at))}</span>)}
      </details>}
      {activity && <span>{activity.recent ? "Recent calendar reader activity" : "Calendar reader activity at last report"}
        {activity.failed.length>0 && <> · Failed checks at {activity.failed.join(", ")}</>}
        {activity.confirming && <> · Waiting for a second check at {activity.confirming.join(", ")}</>}
        {activity.nextRetry && <> · Next retry due {formatDateTime(new Date(activity.nextRetry))}</>}</span>}
      {!stale && sample.nativeReader?.pending &&
        <span>Calendar reader update pending for {Math.max(0,Math.floor((sample.checked-sample.nativeReader.pending.since)/60000))} min at last report</span>}</div>
    <div><strong>{stale?"Report overdue":sample.evidenceVersion!==6?"Awaiting full verification":sample.since?duration+" of 7 days observed":"Run interrupted"}</strong>
      <span>{verificationTime(sample,now)}</span>
      {(sample.interruptions.length>0 || sample.restartReason) && <span>{sample.interruptions.join(" · ") || sample.restartReason}</span>}
      <span>{sample.worktrees} responder {sample.worktrees===1?"folder":"folders"} · {sample.removed} cleaned in 24h · {sample.freeGB} GiB free</span></div>
  </div>;
}

function OperatorDashboard({ tab,params,coverage,progress,checkedAt,
  filters,
  overview,
  phoneNotifications = false
}: {
  progress: Progress | null;
  checkedAt: number;
  filters: {
    diagnostic: ReturnType<typeof parseCourseDiagnosticFilter>;
    query: string;
    state: ReturnType<typeof parseCourseStateFilter>;
    view: ReturnType<typeof parseCourseInventoryView>;
  };
  overview: OperatorOverview;
  tab: string;
  params: Query;
  coverage: Awaited<ReturnType<typeof loadCoverage>> | null;
  phoneNotifications?: boolean;
}) {
  const isOverview=tab==="overview";
  const verificationWarning=isOverview && (!progress || progress.evidenceVersion!==6 ||
    checkedAt-progress.checked>maxSampleGap);
  const scheduledWarning=coverage?.scheduledStatus==="current" ? null : coverage?.scheduledStatus;
  const maximumPageViews = Math.max(...overview.dailyActivity.map((day) => day.pageViews), 1);
  const filteredCourses = filterCourseInventory(overview.courseFleet.courses, {
    diagnostic: filters.diagnostic,
    query: filters.query,
    state: filters.state,
    view: filters.view
  });

  const page=pageIndex(params,filteredCourses.length);
  const openWork=overview.incidents.filter(i=>!i.sourceWatch);
  const workers = overview.operations.workers.map(worker => workerHealth(worker, overview.generatedAt));
  const responder = workers.find(worker => worker.workerKey === AUTOMATION_WORKERS.COURSE_SUPPORT.workerKey);
  return (
    <main className={`operator-page ops-workspace ops-${tab}`}>
      <header className="operator-header">
        <h1>Site overview</h1>
        <div className="operator-header-tools">
          <Link href="/operator/search-console">Search Console</Link>
          {(tab === "customers" || tab === "responder") && <RangeTabs params={params} days={overview.range.days} />}
          <span className="operator-freshness">Updated {formatDateTime(overview.generatedAt)}</span>
        </div>
      </header>

      <TabBar tab={tab} days={overview.range.days}/>


      {verificationWarning || scheduledWarning || overview.operations.overdueRepairs > 0 || overview.operations.delayedDiscovery > 0 ? (
        <aside className="operator-responder-alert" role="alert">
          <AlertTriangle aria-hidden="true" size={22} />
          <div>
            <strong>Course checks need attention</strong>
            {verificationWarning && <span>{progress?.evidenceVersion===6
              ? "Verification overdue. "+verificationTime(progress,checkedAt)
              : "Current verification report unavailable. Check the reader and scheduled verification task."}</span>}
            {scheduledWarning && <span>
              {!verificationWarning && (scheduledWarning==="overdue"
                ? "The simulator report is overdue. " : "Scheduled simulator results are unavailable. ")}
              Counts exclude scheduled simulator checks. Some venues may appear untested.
            </span>}
            {overview.operations.delayedDiscovery > 0 ? <span>{overview.operations.delayedDiscovery} discovery jobs have waited over two minutes or lost their worker. Check the discovery task.</span> : null}
            {overview.operations.overdueRepairs > 0 && <span>
              {overview.operations.overdueRepairs} {overview.operations.overdueRepairs===1?"assignment passed its":"assignments passed their"} renewal deadline.{" "}
              {ownerReviewMessage(progress,checkedAt) ?? "Check whether the responder is running."}
            </span>}
          </div>
          <a href="/operator?tab=responder#workers-heading">View worker health</a>
        </aside>
      ) : null}

      {overview.operations.courseSupportAlert ? (
        <aside className="operator-responder-alert" role="alert">
          <AlertTriangle aria-hidden="true" size={22} />
          <div>
            <strong>{overview.operations.courseSupportAlert.title}</strong>
            <span>{overview.operations.courseSupportAlert.detail}</span>
          </div>
          <a href="/operator?tab=responder#workers-heading">View worker health</a>
        </aside>
      ) : null}

      {coverage && <Verification data={coverage} overview={overview} params={params} compact={isOverview}/>}
      {tab==="discovery" && <section className="operator-section">
        <h2>Unresolved course searches</h2>
        <p>{overview.health.unresolvedFeedbackCount} unresolved reports across all categories. Showing the latest {overview.lookupMisses.length} lookup misses (up to 200).</p>
        <div className="operator-table-wrap"><table className="operator-table"><thead><tr><th>Search</th><th>Location</th><th>Type</th><th>Reported</th></tr></thead>
        <tbody>{overview.lookupMisses.map(m=><tr key={m.id}>{lookupFields(m.message).map((v,i)=><td key={i} data-label={["Search","Location","Type"][i]}>{v}</td>)}<td data-label="Reported">{formatDateTime(m.createdAt)}</td></tr>)}</tbody></table></div>
      </section>}
      {tab==="responder" && <>
      <section
        aria-labelledby="course-work-heading"
        className="operator-section operator-course-command"
      >
        <SectionHeading
          eyebrow="Monitoring work queue"
          id="course-work-heading"
          title="What needs attention"
          supporting={<a href="#workers-heading">{responder
            ? `Responder · ${responder.value} · ${responder.detail}`
            : "Responder health unavailable"}</a>}
        />
        <ResponderProgress sample={progress} now={checkedAt} />
        <CourseFleetSummary overview={overview} />
        <SourceRechecks incidents={overview.incidents} sample={progress} now={checkedAt} format={formatDateTime} />
        {overview.operations.campaignHistory
          ? <Suspense fallback={<p role="status">Loading repair history…</p>}>
              <CampaignHistory result={overview.operations.campaignHistory} />
            </Suspense>
          : <CourseSupportCampaignSummary campaign={overview.operations.courseSupportCampaign} />}
        <CourseDiagnosticBreakdown
          courses={overview.courseFleet.courses}
          days={overview.range.days}
          state={filters.state}
        />
        <CourseWorkQueue courses={overview.courseFleet.courses} />
      </section>

      <section aria-labelledby="all-courses-heading" className="operator-section">
        <SectionHeading
          eyebrow="Complete course inventory"
          id="all-courses-heading"
          title="Outdoor course diagnostics"
          supporting="Outdoor inventory includes legacy courses. Use Coverage for saved-alert checks by venue type."
        />
        <CourseFilters
          days={overview.range.days}
          filters={filters}
          courses={overview.courseFleet.courses}
          resultCount={filteredCourses.length}
          totalCount={overview.courseFleet.courses.length}
        />
        <Pager params={params} total={filteredCourses.length} page={page}/>
        <CourseInventoryTable courses={filteredCourses.slice((page-1)*25,page*25)} />
      </section>

      <section aria-labelledby="course-status-guide-heading" className="operator-section">
        <SectionHeading
          eyebrow="Status reference"
          id="course-status-guide-heading"
          title="What every course status means"
          supporting="A successful “no match” is healthy monitoring. Failures, access barriers, missing sources, and stale active monitoring are shown separately."
        />
        <CourseStatusGuide />
      </section>

      </>}
      {isOverview && phoneNotifications && (
        <details className="ops-more">
          <summary>Phone notification settings</summary>
          <OperatorPhoneNotifications />
        </details>
      )}
      {tab==="customers" && <>
      <section aria-labelledby="activity-heading" className="operator-section">
        <SectionHeading
          eyebrow={`${overview.range.days}-day view`}
          id="activity-heading"
          title="Activity and conversion"
          supporting="Browsing and saved demand are shown only as aggregate event and alert counts."
        />
        <div className="operator-activity-layout">
          <div className="operator-trend" aria-label="Daily activity trend">
            {overview.dailyActivity.map((day) => (
              <div className="operator-trend-row" key={day.key}>
                <time dateTime={day.key}>{formatShortDay(day.key)}</time>
                <div className="operator-trend-track">
                  <span
                    className="operator-trend-bar"
                    style={{
                      width: `${Math.max(
                        (day.pageViews / maximumPageViews) * 100,
                        day.pageViews > 0 ? 4 : 0
                      )}%`
                    }}
                  />
                </div>
                <span>{day.pageViews} views</span>
                <strong>{day.savedAlerts} saved</strong>
              </div>
            ))}
          </div>
          <dl className="operator-funnel">
            <FunnelStep label="Page views" value={overview.funnel.pageViews} />
            <FunnelStep label="Search starts" value={overview.funnel.searchStarts} />
            <FunnelStep label="Discoveries completed" value={overview.funnel.discoveries} />
            <FunnelStep label="Course selections" value={overview.funnel.selections} />
            <FunnelStep label="Sign-in clicks" value={overview.funnel.signInClicks} />
            <FunnelStep label="Submit attempts" value={overview.funnel.submissions} />
            <FunnelStep label="Persisted alerts" value={overview.funnel.savedAlerts} emphasized />
          </dl>
        </div>
        {overview.funnel.submissionFailures > 0 ? (
          <p className="operator-inline-warning">
            <AlertTriangle size={14} />
            {overview.funnel.submissionFailures} failed submission{" "}
            {overview.funnel.submissionFailures === 1 ? "event" : "events"} in this range.
          </p>
        ) : null}
      </section>

      {overview.referrals && <ReferralReport report={overview.referrals} />}

      <section aria-labelledby="courses-heading" className="operator-section">
        <SectionHeading
          eyebrow="Saved demand"
          id="courses-heading"
          title="Most searched courses"
          supporting="Ranks real saved-course selections and excludes test and automation traffic."
        />
        {overview.topCourses.length > 0 ? (
          <div className="operator-table-wrap">
            <table className="operator-table">
              <thead>
                <tr>
                  <th>Course</th>
                  <th>Selections</th>
                  <th>Owners</th>
                  <th>Active alerts</th>
                  <th>Nearest date</th>
                  <th>Monitoring</th>
                </tr>
              </thead>
              <tbody>
                {overview.topCourses.map((course, index) => (
                  <tr key={course.id}>
                    <td data-label="Course">
                      <span className="operator-rank">{index + 1}</span>
                      <span>
                        <strong>{course.name}</strong>
                        <small>{formatProvider(course.providerFamilyKey)}</small>
                      </span>
                    </td>
                    <td data-label="Selections">{course.selectionCount}</td>
                    <td data-label="Owners">{course.ownerCount}</td>
                    <td data-label="Active alerts">{course.activeAlertCount}</td>
                    <td data-label="Nearest date">
                      {course.nearestRequestedDate
                        ? formatDate(course.nearestRequestedDate, true)
                        : "—"}
                    </td>
                    <td data-label="Monitoring">
                      <MonitoringStatus course={course} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <EmptyState>No real saved-course demand in this range.</EmptyState>
        )}
      </section>

      </>}
      {tab==="responder" && <>
      <section aria-labelledby="incidents-heading" className="operator-section">
        <SectionHeading
          eyebrow="Course coverage"
          id="incidents-heading"
          title="Open incidents awaiting work"
          supporting="Active alerts come first. Courses waiting for new evidence remain in the complete inventory."
        />
        {openWork.length > 0 ? (
          <div className="operator-incident-list">
            {openWork.map((incident) => (
              <article className="operator-incident-row" key={incident.id}>
                <div className="operator-incident-main">
                  <div className="operator-incident-title">
                    <span
                      className={`status-pill ${
                        incident.activeRealSearchCount > 0
                          ? "operator-status-urgent"
                          : "operator-status-neutral"
                      }`}
                    >
                      {incident.activeRealSearchCount > 0
                        ? `${incident.activeRealSearchCount} active`
                        : incident.engineeringOnly
                          ? "Engineering"
                          : "No active demand"}
                    </span>
                    <h3>{incident.course.name}</h3>
                  </div>
                  <dl className="operator-incident-facts">
                    <div>
                      <dt>Issue</dt>
                      <dd>{formatEnum(incident.kind)}</dd>
                    </div>
                    <div>
                      <dt>Provider</dt>
                      <dd>{formatProvider(incident.providerFamilyKey)}</dd>
                    </div>
                    <div>
                      <dt>Attempts</dt>
                      <dd>{incident.attemptCount}</dd>
                    </div>
                    <div>
                      <dt>Nearest date</dt>
                      <dd>
                        {incident.earliestTargetDate
                          ? formatDate(incident.earliestTargetDate, true)
                          : "None"}
                      </dd>
                    </div>
                    <div>
                      <dt>First seen</dt>
                      <dd>{formatRelativeAge(incident.firstSeenAt)}</dd>
                    </div>
                  </dl>
                </div>
                <div className="operator-incident-action">
                  <IncidentQueueState generatedAt={overview.generatedAt} incident={incident} />
                  <Link href={`/operator/courses/${incident.reference}` as Route}>
                    View course history
                  </Link>
                </div>
              </article>
            ))}
          </div>
        ) : (
          <EmptyState>No other course incidents are awaiting work.</EmptyState>
        )}
      </section>

      <section aria-labelledby="resolved-incidents-heading" className="operator-section">
        <SectionHeading
          eyebrow={`${overview.range.days}-day history`}
          id="resolved-incidents-heading"
          title="Recently resolved incidents · latest 20"
          supporting="Monitoring recoveries and final course dispositions stay here instead of generating operator email."
        />
        {overview.resolvedIncidents.length > 0 ? (
          <div className="operator-incident-list">
            {overview.resolvedIncidents.map((incident) => (
              <article className="operator-incident-row" key={incident.id}>
                <div className="operator-incident-main">
                  <div className="operator-incident-title">
                    <span className="status-pill operator-status-resolved">
                      <CheckCircle2 size={13} />
                      Resolved
                    </span>
                    <h3>{incident.course.name}</h3>
                  </div>
                  <dl className="operator-incident-facts">
                    <div>
                      <dt>Resolution</dt>
                      <dd>{formatEnum(incident.resolution ?? "RESOLVED")}</dd>
                    </div>
                    <div>
                      <dt>Issue</dt>
                      <dd>{formatEnum(incident.kind)}</dd>
                    </div>
                    <div>
                      <dt>Provider</dt>
                      <dd>{formatProvider(incident.providerFamilyKey)}</dd>
                    </div>
                    <div>
                      <dt>Open duration</dt>
                      <dd>
                        {incident.resolvedAt
                          ? formatDuration(incident.firstSeenAt, incident.resolvedAt)
                          : "Recorded"}
                      </dd>
                    </div>
                  </dl>
                  {incident.resolutionMessage ? (
                    <details className="operator-details">
                      <summary>Resolution notes</summary>
                      <p>{incident.resolutionMessage}</p>
                    </details>
                  ) : null}
                </div>
                <div className="operator-incident-action">
                  <span className="operator-queue-label">
                    <CheckCircle2 size={14} />
                    {incident.resolvedAt
                      ? `Resolved ${formatRelativeAge(incident.resolvedAt)}`
                      : "Resolved"}
                  </span>
                  <Link href={`/operator/courses/${incident.reference}` as Route}>
                    View course history
                  </Link>
                </div>
              </article>
            ))}
          </div>
        ) : (
          <EmptyState>No incidents resolved in this range.</EmptyState>
        )}
      </section>

      </>}
      {tab==="customers" && <OperatorRecentUsers users={overview.recentUsers} />}
      {tab==="responder" && <>

      <section aria-labelledby="workers-heading" className="operator-section">
        <SectionHeading
          eyebrow="Worker health"
          id="workers-heading"
          title="Automation workers"
          supporting="These times track automation workers. Each golfer’s alert has its own schedule."
        />
        <div className="operator-health-strip">
          {!responder && <HealthItem label="Course responder" value="Unknown"
            detail="No responder health record" warning />}
          {workers.map(({ workerKey, ...health }) => (
            <HealthItem key={workerKey} label={formatEnum(workerKey.replaceAll("-", "_"))} {...health} />
          ))}
          <HealthItem
            label="Recent automation runs"
            value={overview.operations.recentRuns.length}
            detail={`${overview.operations.recentRuns.filter((run) => run.status === "FAILED").length} failed in the latest sample`}
            warning={overview.operations.recentRuns.some((run) => run.status === "FAILED")}
          />
          <HealthItem
            label="Active public alerts"
            value={overview.operations.activeSearches.public}
            detail="Current real customer demand"
          />
          <HealthItem
            label="Active test alerts"
            value={overview.operations.activeSearches.test}
            detail="Traffic-classed test demand"
          />
          <HealthItem
            label="Pending deliveries"
            value={overview.operations.pendingDeliveries}
            detail="Pending or currently sending outbox rows"
            warning={overview.operations.pendingDeliveries > 0}
          />
          <HealthItem
            label="Unresolved feedback"
            value={overview.health.unresolvedFeedbackCount}
            detail="Aggregate public, non-synthetic reports"
            warning={overview.health.unresolvedFeedbackCount > 0}
          />
        </div>
      </section>
      </>}
    </main>
  );
}

function CourseFleetSummary({ overview }: { overview: OperatorOverview }) {
  const { counts } = overview.courseFleet;
  const attentionCourses = overview.courseFleet.courses.filter(
    (course) => course.priorityGroup === "ACTION" || course.priorityGroup === "WATCH"
  );
  const attentionCount = counts.action + counts.watch;
  const automatedCount =
    counts.dueNow + counts.inProgress + counts.recoveryRequired + counts.scheduledRetry;
  const affectedActiveAlerts = attentionCourses.reduce(
    (total, course) => total + course.activeAlertCount,
    0
  );

  return (
    <>
      <div
        className={`operator-course-impact ${affectedActiveAlerts > 0 ? "is-urgent" : "is-clear"}`}
      >
        {affectedActiveAlerts > 0 ? <BellRing size={18} /> : <CheckCircle2 size={18} />}
        <div>
          <strong>
            {affectedActiveAlerts > 0
              ? `${affectedActiveAlerts} active golfer ${
                  affectedActiveAlerts === 1 ? "alert depends" : "alerts depend"
                } on attention items.`
              : "No active golfer alerts are waiting on these attention items."}
          </strong>
          <span>
            {affectedActiveAlerts > 0
              ? "Handle those courses first; the queue below is already sorted by demand."
              : "They are maintenance or review work, not current golfer emergencies."}
          </span>
        </div>
      </div>
      <div className="operator-fleet-overview" aria-label="Course monitoring overview">
        <div className="operator-fleet-lead">
          <span>Course fleet</span>
          <strong>{overview.courseFleet.courses.length}</strong>
          <p>Every course is counted once by its current monitoring state.</p>
        </div>
        <div className="operator-attention-lead">
          <span>Needs attention</span>
          <strong>{attentionCount}</strong>
          <p>
            {counts.action} need a decision or repair; {counts.watch} are in the investigation
            backlog.
          </p>
        </div>
        <div className="operator-next-owner">
          <div className="operator-next-owner-heading">
            <div>
              <span>Who acts next</span>
              <strong>{attentionCount} attention courses, split by owner</strong>
            </div>
            <small>These add up to {attentionCount}; they are not additional courses.</small>
          </div>
          <div className="operator-owner-split">
            <OwnerCount
              count={automatedCount}
              detail={automationOwnerDetail(counts)}
              icon={<Activity size={18} />}
              label="Automation"
              tone={counts.recoveryRequired > 0 ? "critical" : "warning"}
            />
            <OwnerCount
              count={counts.engineeringNeeded}
              detail="Reusable reader work is needed"
              icon={<Wrench size={18} />}
              label="Engineering"
              tone="warning"
            />
            <OwnerCount
              count={counts.needsHuman}
              detail="A person must review or decide"
              icon={<Users size={18} />}
              label="Human review"
              tone={affectedActiveAlerts > 0 ? "critical" : "neutral"}
            />
          </div>
        </div>
      </div>
      <div className="operator-background-outcomes" aria-label="Courses not needing action">
        <span>Everything else</span>
        <dl>
          <BackgroundOutcome count={counts.working} label="Monitoring works" tone="positive" />
          <BackgroundOutcome count={counts.parked} label="Waiting for new evidence" />
          <BackgroundOutcome count={counts.limitations} label="Known limitations" />
          <BackgroundOutcome count={counts.unchecked} label="Verify when needed" />
        </dl>
      </div>
    </>
  );
}

function CampaignHistory({ result }: {
  result: NonNullable<OperatorOverview["operations"]["campaignHistory"]>;
}) {
  const campaign = use(result);
  return campaign === "unavailable"
    ? <p role="status">Repair history is temporarily unavailable.</p>
    : <CourseSupportCampaignSummary campaign={campaign} />;
}

function CourseSupportCampaignSummary({
  campaign
}: {
  campaign: OperatorOverview["operations"]["courseSupportCampaign"];
}) {
  if (!campaign) {
    return (
      <div className="operator-acceptance-heading">
        <strong>Unfamiliar-course automation</strong>
        <span>No parked-course baseline has been captured.</span>
      </div>
    );
  }

  const current = campaign.currentResults;
  const baselineAutomatic = campaign.automaticWithin24Hours;
  const futureAutomatic = campaign.futureAutomaticWithin24Hours;
  const rollingHuman = campaign.rollingHumanReview;
  const repeats = campaign.repeatImplementations;
  return (
    <section className="operator-acceptance" aria-labelledby="acceptance-heading">
      <div className="operator-acceptance-heading">
        <div>
          <span>Acceptance tracking</span>
          <strong id="acceptance-heading">Unfamiliar-course automation</strong>
          <p>
            Can a newly encountered course reach a useful result without a person stepping in?
          </p>
        </div>
        <span className={`operator-acceptance-status is-${campaignStatusTone(campaign.status)}`}>
          {formatEnum(campaign.status)}
        </span>
      </div>
      <div className="operator-acceptance-grid">
        <AcceptanceMetric
          detail={`${futureAutomatic.automaticCount} of ${futureAutomatic.eligibleCount} eligible courses in the last ${futureAutomatic.windowDays} days`}
          label="Automatically resolved within 24 hours"
          status={formatEnum(futureAutomatic.status)}
          target={`Target ${futureAutomatic.targetPercent}%`}
          tone={campaignMetricTone(futureAutomatic.status)}
          value={
            futureAutomatic.ratePercent === null
              ? "Not enough data"
              : `${futureAutomatic.ratePercent.toFixed(1)}%`
          }
        />
        <AcceptanceMetric
          detail={
            current.status === "PASS"
              ? `${current.monitoredCount} monitored · ${current.engineeringBlockerCount} engineering blockers`
              : `${current.missingCount} baseline courses still have no current result`
          }
          label="Baseline classification completeness"
          status={formatEnum(current.status)}
          target={`${campaign.expectedCount} course baseline`}
          tone={campaignMetricTone(current.status)}
          value={`${current.resultCount}/${current.totalCount}`}
        />
        <AcceptanceMetric
          detail={`${formatEnum(repeats.status)} · ${repeats.implementationBatchCount} implementations across ${repeats.implementationGroupCount} groups`}
          label="Repeat implementation work"
          status={formatEnum(repeats.status)}
          target="Target 0 repeats"
          tone={campaignMetricTone(repeats.status)}
          value={repeats.repeatImplementationCount}
        />
      </div>
      <p className="operator-acceptance-explanation">
        <strong>{campaign.progress.terminalCount}/{campaign.progress.totalCount}</strong> baseline
        courses have reached a terminal result through this campaign. That is different from the{" "}
        <strong>{current.resultCount}/{current.totalCount}</strong> courses that have any current
        result.
      </p>
      <details className="operator-acceptance-details">
        <summary>Show baseline diagnostics and result mix</summary>
        <div className="operator-acceptance-detail-grid">
          <div>
            <span>Baseline 24-hour diagnostic</span>
            <strong>
              {baselineAutomatic.automaticCount}/{baselineAutomatic.totalCount} ·{" "}
              {formatEnum(baselineAutomatic.status)}
            </strong>
            <p>
              Historical diagnostic due {formatDateTime(baselineAutomatic.deadlineAt)}. This is
              not a rollout gate.
            </p>
          </div>
          <div>
            <span>Human-review measurement</span>
            <strong>
              {rollingHuman.ratePercent === null
                ? "Not measurable yet"
                : `${rollingHuman.ratePercent.toFixed(1)}%`}
            </strong>
            <p>
              {rollingHuman.ambiguousEndpointCount > 0
                ? `${rollingHuman.ambiguousEndpointCount} legacy endpoint groups lack cycle proof.`
                : `${rollingHuman.humanReviewCount} of ${rollingHuman.endpointCount} endpoints in ${rollingHuman.windowDays} days; target ${rollingHuman.targetPercent}% or less.`}
            </p>
          </div>
        </div>
        <p className="operator-result-mix">
          <strong>Baseline result mix:</strong> {current.monitoredCount} monitored, {current.bookingNotOpenCount}{" "}
          booking not open, {current.factualLimitationCount} factual limitations, {current.technicalLimitationCount}{" "}
          technical limitations, {current.sourceUnverifiedCount} source unverified, {current.readyCount} ready,{" "}
          {current.activeCount} active, {current.engineeringBlockerCount} engineering blockers,{" "}
          {current.missingCount} unknown, and {current.campaignHumanReviewCount} human-review requests.
        </p>
      </details>
      <span className="operator-acceptance-caption">
        Baseline captured {formatDateTime(campaign.capturedAt)} · {campaign.expectedCount} courses
      </span>
    </section>
  );
}

function OwnerCount({
  count,
  detail,
  icon,
  label,
  tone
}: {
  count: number;
  detail: string;
  icon: React.ReactNode;
  label: string;
  tone: "critical" | "warning" | "neutral";
}) {
  return (
    <div className={`operator-owner-count is-${tone}`}>
      <span>{icon}</span>
      <div>
        <strong>{count}</strong>
        <span>{label}</span>
        <small>{detail}</small>
      </div>
    </div>
  );
}

function BackgroundOutcome({
  count,
  label,
  tone = "neutral"
}: {
  count: number;
  label: string;
  tone?: "neutral" | "positive";
}) {
  return (
    <div className={`is-${tone}`}>
      <dt>{label}</dt>
      <dd>{count}</dd>
    </div>
  );
}

function AcceptanceMetric({
  detail,
  label,
  status,
  target,
  tone,
  value
}: {
  detail: string;
  label: string;
  status: string;
  target: string;
  tone: "critical" | "warning" | "positive";
  value: React.ReactNode;
}) {
  return (
    <article className={`operator-acceptance-metric is-${tone}`}>
      <div>
        <span>{label}</span>
        <small>{status}</small>
      </div>
      <strong>{value}</strong>
      <p>{detail}</p>
      <small>{target}</small>
    </article>
  );
}

function automationOwnerDetail(counts: OperatorOverview["courseFleet"]["counts"]) {
  const parts = [
    counts.dueNow > 0 ? `${counts.dueNow} ready now` : null,
    counts.inProgress > 0 ? `${counts.inProgress} working` : null,
    counts.recoveryRequired > 0 ? `${counts.recoveryRequired} need recovery` : null,
    counts.scheduledRetry > 0 ? `${counts.scheduledRetry} scheduled` : null
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(" · ") : "No automated work is queued";
}

function campaignMetricTone(
  status: "PASS" | "FAIL" | "NO_DATA" | "UNKNOWN" | "IN_PROGRESS" | "COMPLETE"
) {
  if (status === "PASS" || status === "COMPLETE") return "positive" as const;
  if (status === "FAIL") return "critical" as const;
  return "warning" as const;
}

function campaignStatusTone(status: "RUNNING" | "COMPLETED" | "FAILED") {
  if (status === "COMPLETED") return "positive" as const;
  if (status === "FAILED") return "critical" as const;
  return "warning" as const;
}

function CourseDiagnosticBreakdown({
  courses,
  days,
  state
}: {
  courses: CourseInventoryItem[];
  days: 7 | 30;
  state: ReturnType<typeof parseCourseStateFilter>;
}) {
  const scopedCourses =
    state === "all" ? courses : courses.filter((course) => course.stateCode === state);
  const groups = summarizeCourseDiagnostics(scopedCourses).filter(
    (group) => group.key !== "WORKING"
  );

  return (
    <div className="operator-diagnostic-section">
      <div className="operator-diagnostic-heading">
        <div>
          <strong>Course outcome groups</strong>
          <span>
            Counts are grouped by the current outcome and any remaining decision
            {state === "all" ? "." : ` in ${state}.`}
          </span>
        </div>
        <Link
          href={buildCourseFilterHref({
            days,
            state,
            view: "all"
          })}
        >
          Open full inventory
        </Link>
      </div>
      <div className="operator-diagnostic-grid">
        {groups.map((group) => {
          const view = viewForPriorityGroup(group.key);
          return (
            <article className={`is-${group.key.toLowerCase()}`} key={group.key}>
              <div className="operator-diagnostic-card-header">
                <Link
                  href={buildCourseFilterHref({
                    days,
                    state,
                    view
                  })}
                >
                  {group.label}
                </Link>
                <strong>{group.count}</strong>
              </div>
              {group.subcategories.length > 0 ? (
                <ul>
                  {group.subcategories.map((subcategory) => (
                    <li key={subcategory.key}>
                      <Link
                        href={buildCourseFilterHref({
                          days,
                          diagnostic: subcategory.key,
                          state,
                          view
                        })}
                      >
                        <span>{subcategory.label}</span>
                        <strong>{subcategory.count}</strong>
                      </Link>
                    </li>
                  ))}
                </ul>
              ) : (
                <p>No courses in this group.</p>
              )}
            </article>
          );
        })}
      </div>
    </div>
  );
}

function CourseWorkQueue({ courses }: { courses: OperatorOverview["courseFleet"]["courses"] }) {
  const work = courses
    .filter((course) => !course.sourceWatch && (course.priorityGroup === "ACTION" || course.priorityGroup === "WATCH"))
    .slice(0, 15);

  if (work.length === 0) {
    return <EmptyState>No courses currently need action.</EmptyState>;
  }

  return (
    <div className="operator-course-work-list">
      {work.map((course) => {
        return (
          <article className={`operator-course-work-row is-${course.tone}`} key={course.id}>
            <div className="operator-course-work-priority">
              <small>Next owner</small>
              <span>
                {formatAutomationQueueState(course.automationQueueState) ??
                  formatPriority(course.priorityGroup)}
              </span>
              {course.activeAlertCount > 0 ? (
                <strong>
                  {course.activeAlertCount} active{" "}
                  {course.activeAlertCount === 1 ? "alert" : "alerts"}
                </strong>
              ) : null}
              {course.activeSyntheticAlertCount > 0 ? (
                <strong>
                  {course.activeSyntheticAlertCount} active TEST{" "}
                  {course.activeSyntheticAlertCount === 1 ? "alert" : "alerts"}
                </strong>
              ) : null}
            </div>
            <div className="operator-course-work-main">
              <div className="operator-course-work-title">
                <h3>{course.name}</h3>
                <StatusPill course={course} />
              </div>
              <p className="operator-course-work-context">
                {course.discoveryProviderLabel ?? formatProvider(course.providerFamilyKey)}
                {course.address ? (
                  <>
                    <span aria-hidden="true">·</span>
                    {course.address}
                  </>
                ) : null}
                <span aria-hidden="true">·</span>
                {course.latestProbe
                  ? `Last checked ${formatDateTime(course.latestProbe.observedAt)}`
                  : "No real-customer check yet"}
                {course.incident ? (
                  <>
                    <span aria-hidden="true">·</span>
                    {course.discoveryStatusLabel ??
                      formatEnum(course.incident.failureClass ?? "UNKNOWN")}
                    <span aria-hidden="true">·</span>
                    {course.incident.attemptCount ?? 0}{" "}
                    {(course.incident.attemptCount ?? 0) === 1 ? "attempt" : "attempts"}
                  </>
                ) : null}
              </p>
              {course.problemSummary ? (
                <p className="operator-course-problem">
                  <strong>Problem:</strong> {course.problemSummary}
                </p>
              ) : null}
              <p className="operator-course-next-action">
                <strong>Next:</strong> {course.sourceWatch
                    ? `Source checked ${formatDateTime(course.sourceWatch.checkedAt)} · Automatic recheck due ${formatDateTime(course.sourceWatch.nextAt)}`
                    : course.recommendedAction}
              </p>
            </div>
            <CourseDeepLinks course={course} />
          </article>
        );
      })}
    </div>
  );
}

function CourseFilters({
  courses,
  days,
  filters,
  resultCount,
  totalCount
}: {
  courses: CourseInventoryItem[];
  days: 7 | 30;
  filters: {
    diagnostic: ReturnType<typeof parseCourseDiagnosticFilter>;
    query: string;
    state: ReturnType<typeof parseCourseStateFilter>;
    view: ReturnType<typeof parseCourseInventoryView>;
  };
  resultCount: number;
  totalCount: number;
}) {
  const diagnostics = summarizeCourseDiagnostics(courses);
  const states = listCourseStates(courses);

  return (
    <form className="operator-course-filters" method="get">
      <input name="tab" type="hidden" value="responder"/>
      <input name="range" type="hidden" value={`${days}d`} />
      <label>
        <span>Course, address, or provider</span>
        <input
          defaultValue={filters.query}
          maxLength={80}
          name="q"
          placeholder="Name, street, city, state, provider…"
          type="search"
        />
      </label>
      <label>
        <span>Monitoring state</span>
        <select defaultValue={filters.view} name="courseView">
          <option value="all">All courses</option>
          <option value="fix-now">{`Needs attention (${
            diagnostics.find((group) => group.key === "ACTION")?.count ?? 0
          })`}</option>
          <option value="investigate">{`Investigation backlog (${
            diagnostics.find((group) => group.key === "WATCH")?.count ?? 0
          })`}</option>
          <option value="parked">{`Waiting for new evidence (${
            diagnostics.find((group) => group.key === "PARKED")?.count ?? 0
          })`}</option>
          <option value="limitations">{`Known limitations (${
            diagnostics.find((group) => group.key === "LIMITATION")?.count ?? 0
          })`}</option>
          <option value="unchecked">{`Verify when needed (${
            diagnostics.find((group) => group.key === "UNCHECKED")?.count ?? 0
          })`}</option>
          <option value="working">{`Monitoring works (${
            diagnostics.find((group) => group.key === "WORKING")?.count ?? 0
          })`}</option>
        </select>
      </label>
      <label>
        <span>Issue subtype</span>
        <select defaultValue={filters.diagnostic} name="issue">
          <option value="all">All issue subtypes</option>
          {diagnostics.map((group) => (
            <optgroup key={group.key} label={group.label}>
              {group.subcategories.map((subcategory) => (
                <option key={subcategory.key} value={subcategory.key}>
                  {subcategory.label} ({subcategory.count})
                </option>
              ))}
            </optgroup>
          ))}
        </select>
      </label>
      <label>
        <span>State</span>
        <select defaultValue={filters.state} name="state">
          <option value="all">All states</option>
          {states.map((state) => (
            <option key={state.stateCode} value={state.stateCode}>
              {state.stateCode} ({state.count})
            </option>
          ))}
        </select>
      </label>
      <button className="button button-secondary" type="submit">
        Apply
      </button>
      {filters.query ||
      filters.view !== "all" ||
      filters.diagnostic !== "all" ||
      filters.state !== "all" ? (
        <Link href={`/operator?tab=responder&range=${days}d`}>Clear</Link>
      ) : null}
      <small aria-live="polite">
        Showing {resultCount} of {totalCount}
      </small>
    </form>
  );
}

function CourseInventoryTable({ courses }: { courses: CourseInventoryItem[] }) {
  if (courses.length === 0) {
    return <EmptyState>No courses match these filters.</EmptyState>;
  }

  return (
    <div className="operator-table-wrap operator-course-table-wrap">
      <table className="operator-table operator-course-table">
        <thead>
          <tr>
            <th>Course</th>
            <th>Location</th>
            <th>Status</th>
            <th>Meaning and next action</th>
            <th>Demand</th>
            <th>Last checked</th>
            <th>Links</th>
          </tr>
        </thead>
        <tbody>
          {courses.map((course) => (
            <tr className={`is-${course.tone}`} key={course.id}>
              <td data-label="Course">
                <span>
                  <strong>{course.name}</strong>
                  <small>
                    {course.discoveryProviderLabel ?? formatProvider(course.providerFamilyKey)}
                  </small>
                </span>
              </td>
              <td data-label="Location">
                {course.address ? (
                  <>
                    <span>{course.address}</span>
                    {course.city || course.stateCode ? (
                      <small>{[course.city, course.stateCode].filter(Boolean).join(", ")}</small>
                    ) : null}
                  </>
                ) : (
                  <span className="operator-no-links">No saved address</span>
                )}
              </td>
              <td data-label="Status">
                <StatusPill course={course} />
                <small className="operator-priority-label">
                  {formatAutomationQueueState(course.automationQueueState) ??
                    formatPriority(course.priorityGroup)}
                </small>
              </td>
              <td data-label="Meaning and next action">
                <p className="operator-course-meaning">{course.statusMeaning}</p>
                {course.priorityGroup !== "WORKING" ? (
                  <p className="operator-course-table-action">
                    <strong>Next:</strong> {course.sourceWatch
                    ? `Source checked ${formatDateTime(course.sourceWatch.checkedAt)} · Automatic recheck due ${formatDateTime(course.sourceWatch.nextAt)}`
                    : course.recommendedAction}
                  </p>
                ) : null}
              </td>
              <td data-label="Demand">
                <strong>{course.activeAlertCount} active</strong>
                <small>{course.selectionCount} total selections</small>
              </td>
              <td data-label="Last checked">
                {course.latestProbe ? (
                  <>
                    <span>{formatRelativeAge(course.latestProbe.observedAt)}</span>
                    <small>{formatDateTime(course.latestProbe.observedAt)}</small>
                  </>
                ) : (
                  "No saved-alert check"
                )}
                {course.monitoringStatus?.lastSuccessfulAt && <small>Monitoring success · {formatDateTime(course.monitoringStatus.lastSuccessfulAt)}</small>}
                {course.localReaderVerifiedAt && <small>Reader · {formatDateTime(course.localReaderVerifiedAt)}</small>}
              </td>
              <td data-label="Links">
                <CourseDeepLinks course={course} compact />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function CourseStatusGuide() {
  return (
    <dl className="operator-course-status-guide">
      {COURSE_STATUS_GUIDE.map((status) => (
        <div key={status.key}>
          <dt>{status.label}</dt>
          <dd>
            <span>{status.meaning}</span>
            <small>{status.action}</small>
          </dd>
        </div>
      ))}
    </dl>
  );
}

function StatusPill({ course }: { course: CourseInventoryItem }) {
  return (
    <span className={`operator-course-status is-${course.tone}`}>
      {course.tone === "positive" ? (
        <CheckCircle2 size={13} />
      ) : course.tone === "critical" ? (
        <ShieldAlert size={13} />
      ) : (
        <AlertTriangle size={13} />
      )}
      {course.statusLabel}
    </span>
  );
}

function CourseDeepLinks({
  compact = false,
  course
}: {
  compact?: boolean;
  course: CourseInventoryItem;
}) {
  const externalLinks = [
    course.website
      ? {
          href: course.website,
          label: compact ? "Site" : "Official site"
        }
      : null,
    course.detectedBookingUrl
      ? {
          href: course.detectedBookingUrl,
          label: compact ? "Book" : "Booking page"
        }
      : null,
    course.latestProbe?.evidenceUrl
      ? {
          href: course.latestProbe.evidenceUrl,
          label: compact ? "Evidence" : "Latest evidence"
        }
      : null
  ].filter((link): link is { href: string; label: string } => Boolean(link));

  if (!course.monitoringStatus?.reference && !course.profileSlug && externalLinks.length === 0) {
    return <span className="operator-no-links">No saved links</span>;
  }

  return (
    <div
      className={`operator-course-links ${compact ? "is-compact" : ""}`}
      aria-label={`${course.name} links`}
    >
      {course.monitoringStatus?.reference ? (
        <Link href={`/operator/courses/${course.monitoringStatus.reference}` as Route}>
          <Activity size={13} />
          {compact ? "History" : "Monitoring history"}
        </Link>
      ) : null}
      {course.profileSlug ? (
        <Link href={`/courses/${course.profileSlug}` as Route}>
          <Link2 size={13} />
          {compact ? "Guide" : "Course guide"}
        </Link>
      ) : null}
      {externalLinks.map((link) => (
        <a
          href={link.href}
          key={`${link.label}-${link.href}`}
          referrerPolicy="no-referrer"
          rel="noreferrer"
          target="_blank"
        >
          <ExternalLink size={13} />
          {link.label}
        </a>
      ))}
    </div>
  );
}

function formatPriority(value: CourseInventoryItem["priorityGroup"]) {
  if (value === "ACTION") return "Needs attention";
  if (value === "WATCH") return "Investigation backlog";
  if (value === "PARKED") return "Waiting for new evidence";
  if (value === "LIMITATION") return "Known limitation";
  if (value === "UNCHECKED") return "Verify when needed";
  return "Monitoring works";
}

function formatAutomationQueueState(value: CourseInventoryItem["automationQueueState"]) {
  if (value === "DUE_NOW") return "Due now";
  if (value === "IN_PROGRESS") return "In progress";
  if (value === "RECOVERY_REQUIRED") return "Recovery required";
  if (value === "SCHEDULED_RETRY") return "Scheduled retry";
  if (value === "ENGINEERING_NEEDED") return "Engineering work";
  if (value === "NEEDS_HUMAN") return "Human review";
  return null;
}

function viewForPriorityGroup(
  value: CourseInventoryItem["priorityGroup"]
): ReturnType<typeof parseCourseInventoryView> {
  if (value === "ACTION") return "fix-now";
  if (value === "WATCH") return "investigate";
  if (value === "PARKED") return "parked";
  if (value === "LIMITATION") return "limitations";
  if (value === "UNCHECKED") return "unchecked";
  return "working";
}

function buildCourseFilterHref(input: {
  days: 7 | 30;
  diagnostic?: CourseDiagnosticKey;
  state?: ReturnType<typeof parseCourseStateFilter>;
  view: ReturnType<typeof parseCourseInventoryView>;
}): Route {
  const params = new URLSearchParams({
    range: `${input.days}d`,
    tab:"responder",courseView: input.view
  });
  if (input.diagnostic) params.set("issue", input.diagnostic);
  if (input.state && input.state !== "all") {
    params.set("state", input.state);
  }
  return `/operator?${params.toString()}#all-courses-heading` as Route;
}

function RangeTabs({ days,params }: { days: 7 | 30;params:Query }) {
  return (
    <nav aria-label="Overview time range" className="operator-range-tabs">
      <Link
        aria-current={days === 7 ? "page" : undefined}
        className={days === 7 ? "is-active" : undefined}
        href={pageLink(params,{range:"7d"})}
      >
        7 days
      </Link>
      <Link
        aria-current={days === 30 ? "page" : undefined}
        className={days === 30 ? "is-active" : undefined}
        href={pageLink(params,{range:"30d"})}
      >
        30 days
      </Link>
    </nav>
  );
}

function SectionHeading({
  eyebrow,
  id,
  title,
  supporting
}: {
  eyebrow: string;
  id: string;
  title: string;
  supporting?: React.ReactNode;
}) {
  return (
    <div className="operator-section-heading">
      <div>
        <p>{eyebrow}</p>
        <h2 id={id}>{title}</h2>
      </div>
      {supporting ? <span>{supporting}</span> : null}
    </div>
  );
}

function FunnelStep({
  emphasized,
  label,
  value
}: {
  emphasized?: boolean;
  label: string;
  value: number;
}) {
  return (
    <div className={emphasized ? "is-emphasized" : undefined}>
      <dt>{label}</dt>
      <dd>{value.toLocaleString()}</dd>
    </div>
  );
}

function MonitoringStatus({ course }: { course: OperatorOverview["topCourses"][number] }) {
  if (course.incident && course.incident.status !== "RESOLVED") {
    return (
      <span className="operator-monitoring-status is-warning">
        <AlertTriangle size={13} />
        {formatEnum(course.incident.kind)}
      </span>
    );
  }
  if (course.latestProbe) {
    const successful =
      course.latestProbe.outcome === "MATCH_FOUND" || course.latestProbe.outcome === "NO_MATCH";
    return (
      <span className={`operator-monitoring-status ${successful ? "is-positive" : "is-warning"}`}>
        {successful ? <CheckCircle2 size={13} /> : <AlertTriangle size={13} />}
        {formatEnum(course.latestProbe.outcome)}
      </span>
    );
  }
  return <span className="operator-monitoring-status">No probe yet</span>;
}

function IncidentQueueState({
  generatedAt,
  incident
}: {
  generatedAt: Date;
  incident: OperatorOverview["incidents"][number];
}) {
  const activeBatchIsLive = Boolean(
    incident.activeBatchId &&
      incident.activeBatch &&
      ["CLAIMED", "IMPLEMENTING", "VERIFYING"].includes(incident.activeBatch.status) &&
      incident.activeBatch.leaseExpiresAt.getTime() > generatedAt.getTime()
  );
  if (activeBatchIsLive) {
    return (
      <span className="operator-queue-label is-active">
        <Activity size={14} />
        In progress
      </span>
    );
  }
  if (incident.activeBatchId) {
    return (
      <span className="operator-queue-label is-warning">
        <ShieldAlert size={14} />
        Recovery required
      </span>
    );
  }
  if (incident.status === "NEEDS_HUMAN") {
    return (
      <span className="operator-queue-label is-warning">
        <Users size={14} />
        Manual review needed
      </span>
    );
  }
  if (!incident.nextAttemptAt || incident.nextAttemptAt.getTime() <= generatedAt.getTime()) {
    return (
      <span className="operator-queue-label">
        <Clock3 size={14} />
        Queued
      </span>
    );
  }
  return (
    <span className="operator-queue-label">
      <Clock3 size={14} />
      {formatDateTime(incident.nextAttemptAt)}
    </span>
  );
}

function workerHealth(worker: OperatorOverview["operations"]["workers"][number], now: Date) {
  const { workerKey, lastCompletedAt, lastHeartbeatAt, nextExpectedAt } = worker;
  const paused = worker.desiredState === "PAUSED";
  const failed = !paused && isFailedAutomationWorkerOutcome(worker.lastOutcome);
  // The stored overdue flag can lag both a missed check and a recovery.
  const overdue = isAutomationWorkerOverdue(worker, now);
  const due = nextExpectedAt && nextExpectedAt <= now;
  const details = [];
  // A Chrome heartbeat or a skipped cycle does not prove a completed check.
  const signalOnly = worker.lastOutcome === "reader_heartbeat" || worker.lastOutcome === "paused_by_control_plane";
  if (lastCompletedAt && !signalOnly) {
    details.push(`${failed ? "Last failed" : "Last completed"} ${formatDateTime(lastCompletedAt)}`);
  }
  if (lastHeartbeatAt && (signalOnly || !lastCompletedAt || lastHeartbeatAt > lastCompletedAt)) {
    details.push(`Last signal ${formatDateTime(lastHeartbeatAt)}`);
  }
  if (!details.length) details.push("No activity reported");
  if (!paused && nextExpectedAt) {
    details.push(`${due ? "Due" : "Next expected"} ${formatDateTime(nextExpectedAt)}`);
  }
  const value = paused ? "Paused" : overdue ? "Overdue" : failed ? "Failed"
    : !nextExpectedAt ? "No schedule" : due ? "Due now" : "Scheduled";
  return { workerKey, value, detail: details.join(" · "), warning: overdue || failed || (!paused && !nextExpectedAt) };
}

function HealthItem({
  detail,
  label,
  value,
  warning
}: {
  detail: string;
  label: string;
  value: number | string;
  warning?: boolean;
}) {
  return (
    <div className={warning ? "is-warning" : undefined}>
      <small>{label}</small>
      <strong>{value}</strong>
      <span>{detail}</span>
    </div>
  );
}

function EmptyState({ children }: { children: React.ReactNode }) {
  return (
    <div className="operator-empty">
      <CheckCircle2 size={18} />
      <span>{children}</span>
    </div>
  );
}

function formatProvider(value: string) {
  if (value === "SOURCE_MISSING") return "Source missing";
  return formatEnum(value);
}

function formatEnum(value: string) {
  return value
    .toLowerCase()
    .split("_")
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

function formatDate(value: Date, utc = false) {
  return value.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: utc ? "UTC" : "America/New_York"
  });
}

const operatorTimestamp = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
  timeZone: "America/New_York",
  timeZoneName: "short"
});

function formatDateTime(value: Date) {
  return operatorTimestamp.format(value);
}

function formatShortDay(dayKey: string) {
  return new Date(`${dayKey}T12:00:00.000Z`).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "America/New_York"
  });
}

function formatRelativeAge(value: Date) {
  const hours = Math.max(0, Math.floor((Date.now() - value.getTime()) / (60 * 60 * 1000)));
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

function formatDuration(start: Date, end: Date) {
  const hours = Math.max(0, Math.round((end.getTime() - start.getTime()) / (60 * 60 * 1000)));
  if (hours < 24) return `${hours}h`;
  return `${Math.round(hours / 24)}d`;
}
