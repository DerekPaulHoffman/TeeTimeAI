import { verdict, type loadCoverage } from "@/lib/operator/coverage";
import type { OperatorOverview } from "@/lib/operator/overview";
import type { Route } from "next";
import Link from "next/link";
import {
  ArrowRight,
  CircleCheck,
  CircleAlert,
  ChevronRight,
} from "lucide-react";

export type Query = Record<string, string | undefined>;
const sections = [
  "Overview",
  "Coverage",
  "Responder",
  "Discovery",
  "Customers",
];
export function TabBar({ tab, days }: { tab: string; days: number }) {
  return (
    <nav className="ops-tabs" aria-label="Operations">
      {sections.map((title) => (
        <Link
          key={title}
          prefetch={false}
          aria-current={tab === title.toLowerCase() ? "page" : undefined}
          href={`/operator?tab=${title.toLowerCase()}&range=${days}d` as Route}
        >
          {title}
        </Link>
      ))}
    </nav>
  );
}
export function pageLink(params: Query, changes: Query) {
  const url = new URLSearchParams();
  for (const [key, value] of Object.entries({ ...params, ...changes }))
    if (typeof value === "string" && value) url.set(key, value);
  return `/operator?${url}` as Route;
}
export function Pager({
  params,
  total,
  page,
}: {
  params: Query;
  total: number;
  page: number;
}) {
  return (
    <nav className="ops-tabs" aria-label="Results pages">
      {page > 1 && (
        <Link
          prefetch={false}
          href={pageLink(params, { page: String(page - 1) })}
        >
          Previous
        </Link>
      )}
      <span>
        {total
          ? `${(page - 1) * 25 + 1}–${Math.min(page * 25, total)} of ${total}`
          : "No matching records"}
      </span>
      {page * 25 < total && (
        <Link
          prefetch={false}
          href={pageLink(params, { page: String(page + 1) })}
        >
          Next
        </Link>
      )}
    </nav>
  );
}
export function pageIndex(params: Query, total: number) {
  return Math.min(
    Math.max(1, Math.floor(Number(params.page) || 1)),
    Math.max(1, Math.ceil(total / 25)),
  );
}
const date = (d: Date | null) =>
  d
    ? d.toLocaleString("en-US", {
        timeZone: "America/New_York",
        dateStyle: "medium",
        timeStyle: "short",
      })
    : "No record";
export function Verification({
  data,
  overview,
  params,
  compact,
}: {
  data: Awaited<ReturnType<typeof loadCoverage>>;
  overview: OperatorOverview;
  params: Query;
  compact: boolean;
}) {
  const now = overview.generatedAt;
  const rows = data.rows;
  const repairs = rows.filter(r => r.mode === "OUTDOOR" && r.repair);
  const recentRepairs = repairs.filter(r => r.repair === "Restored" && r.repairedAt &&
    r.repairedAt.getTime() >= now.getTime() - 7 * 86400000);
  const waiting = repairs.filter(r => r.repair === "Scheduled" || r.repair === "Queued");
  const watched = repairs.filter(r => r.repair === "Watching source").length;
  const unconfirmed = repairs.filter(r => r.repair === "Awaiting confirmation").length;
  const parked = repairs.filter(r => r.repair === "Waiting for change").length;
  const affectedSimulators = rows.filter(r => r.mode === "SIMULATOR" && r.active > 0 &&
    (r.support === "NEEDS_HUMAN" || r.support === "AUTO_INVESTIGATING")).length;
  const reconfirming = repairs.filter(r => r.readerReconfirmationPending).length;
  const queued = waiting.filter(r => r.repair === "Queued").length;
  const idle = queued > 0 && !repairs.some(r => r.repair === "In progress") &&
    (!data.lastOutdoorAssignment || +now - +data.lastOutdoorAssignment >= 45 * 60_000);
  const cohorts = [
    {
      key: "requested",
      title: "Requested outdoor",
      matches: rows.filter((r) => r.mode === "OUTDOOR" && r.demand > 0),
      note: "Public saves in 60 days",
    },
    {
      key: "ct",
      title: "CT outdoor tested",
      matches: rows.filter(
        (r) =>
          r.mode === "OUTDOOR" &&
          r.state === "CT" &&
          r.testing &&
          now.getTime() - r.testing.getTime() <= 30 * 86400000,
      ),
      note: "Tested in 30 days",
    },
    {
      key: "indoor",
      title: "CT public simulators",
      matches: rows.filter(
        (r) =>
          r.mode === "SIMULATOR" && r.state === "CT" && r.access === "PUBLIC",
      ),
      note: "Active public offerings",
    },
    {
      key: "active",
      title: "Active demand",
      matches: rows.filter((r) => r.active > 0),
      note: "Venues with active public alerts",
    },
    ...["CT", "all"].map((region) => ({
      key: region === "CT" ? "ct-public" : "outdoor",
      title: region === "CT" ? "CT public outdoor" : "All public outdoor",
      matches: rows.filter((r) => r.mode === "OUTDOOR" && r.access === "PUBLIC" &&
        (region === "all" || r.state === region)),
      note: "Includes untested courses",
    })),
  ];
  const summaries = cohorts.map((group) => {
    const gaps = group.matches.filter((r) => verdict(r, now) !== "Verified");
    const total = group.matches.length;
    const verified = total - gaps.length;
    const query = { tab: "coverage", range: params.range, group: group.key };
    return {
      ...group,
      gaps,
      total,
      verified,
      href: pageLink(query, {}),
      missing: pageLink(query, { result: "Not verified" }),
    };
  });
  const current = cohorts.find((c) => c.key === params.group);
  const filtered = (compact ? [] : (current?.matches ?? rows)).filter(
    (r) =>
      (!params.mode || params.mode === r.mode) &&
      (!params.region || params.region === r.state) &&
      (!params.provider || params.provider === r.provider) &&
      (!params.repair || params.repair === r.repair) &&
      (!params.result ||
        (params.result === "Not verified"
          ? verdict(r, now) !== "Verified"
          : params.result === verdict(r, now))) &&
      (!params.demand ||
        (params.demand === "active" ? r.active > 0 : r.demand > 0)) &&
      (!params.name ||
        r.name.toLowerCase().includes(params.name.toLowerCase().trim())),
  );
  const page = pageIndex(params, filtered.length);
  const groups = new Map<string, number>();
  for (const r of filtered)
    if (verdict(r, now) === "Review")
      groups.set(r.provider, (groups.get(r.provider) ?? 0) + 1);
  const { today, attention, health } = overview;
  const problems = Boolean(
    attention.realDemandIncidents ||
      affectedSimulators ||
      health.problemSearchCount ||
      health.problemDeliveryCount,
  );
  const Status = problems ? CircleAlert : CircleCheck;
  const headline = problems
    ? "Customer alerts need attention"
    : today.activeAlerts
      ? "No alert issues detected"
      : "No active customer alerts";
  const active = summaries[3];
  const describeGap = (r: (typeof rows)[number]) => {
    const status = verdict(r, now);
    if (status !== "Review") return status;
    if (r.outcome === "FETCH_FAILED") return "Check failed";
    if (r.outcome === "NEEDS_ADAPTER") return "Connection needed";
    return "Review latest check";
  };
  const visible = summaries.filter((g) => !compact || g.key !== "active");
  const follow = visible.filter((g) => g.gaps.length);
  return (
    <section className="ops-report">
      <div className="ops-line">
        <strong>Outdoor repairs</strong>
        <span>{recentRepairs.length} restored in 7 days · {repairs.filter(r => r.repair === "In progress").length} working · {waiting.length} waiting{watched > 0 && ` · ${watched} sources watched`} · {repairs.filter(r => r.repair === "Expired" || r.repair === "On hold" || r.repair === "Needs review").length} need attention</span>
        {unconfirmed > 0 && <Link prefetch={false}
          href={pageLink({tab:"coverage"}, {mode:"OUTDOOR", repair:"Awaiting confirmation"})}>
          {unconfirmed} without current proof
        </Link>}
        {parked > 0 && <Link prefetch={false}
          href={pageLink({tab:"coverage"}, {mode:"OUTDOOR", repair:"Waiting for change"})}>
          {parked} waiting for change
        </Link>}
        {reconfirming > 0 && <Link prefetch={false}
          href={pageLink({tab:"coverage"}, {mode:"OUTDOOR", result:"Awaiting reconfirmation"})}>
          {reconfirming} awaiting reconfirmation
        </Link>}
      </div>
      {idle && (
        <div className="ops-status has-problems" role="alert">
          <div>
            <strong>Check the outdoor responder</strong>
            <p>{queued} queued · No outdoor worker has claimed a course in 45 minutes. Check the schedule, storage and worker capacity.</p>
          </div>
        </div>
      )}
      {compact && (
        <>
          <div className={`ops-status${problems ? " has-problems" : ""}`}>
            <Status size={25} aria-hidden />
            <div>
              <h2>{headline}</h2>
              <p>
                {problems
                  ? [
                      attention.realDemandIncidents &&
                        `Affected courses · ${attention.realDemandIncidents}`,
                      affectedSimulators && `Affected simulators · ${affectedSimulators}`,
                      health.problemSearchCount &&
                        `Failed or overdue searches · ${health.problemSearchCount}`,
                      health.problemDeliveryCount &&
                        `Delivery issues · ${health.problemDeliveryCount}`,
                    ]
                      .filter(Boolean)
                      .join("    /    ")
                  : "No failed searches, overdue checks or delivery issues."}
              </p>
            </div>
            {today.activeAlerts > 0 && (
              <Link prefetch={false} href={active.href}>
                {today.activeAlerts} active{" "}
                {today.activeAlerts === 1 ? "alert" : "alerts"}{" "}
                <ArrowRight size={16} aria-hidden />
              </Link>
            )}
          </div>
          {problems && (
            <div className="ops-issues">
              {affectedSimulators > 0 && (
                <Link prefetch={false} href={pageLink({tab:"coverage", group:"active"}, {mode:"SIMULATOR"})}>
                  Review active simulators →
                </Link>
              )}
              {attention.realDemandIncidents > 0 && (
                <Link
                  prefetch={false}
                  href="/operator?tab=responder#incidents-heading"
                >
                  Review affected courses →
                </Link>
              )}
              {attention.problemSearches.map((search) => (
                <p key={search.id}>
                  {search.checkStatus === "FAILED" ? "Failed" : "Overdue"} ·{" "}
                  {search.preferences.map((p) => p.course.name).join(", ")} ·
                  Last check {date(search.lastCheckedAt)}
                </p>
              ))}
              {attention.problemDeliveries.map((d) => (
                <p key={d.id}>
                  {d.kind} · {d.status} · Attempts {d.attemptCount} · Created{" "}
                  {date(d.createdAt)}
                </p>
              ))}
            </div>
          )}
        </>
      )}
      <div className={compact ? "ops-columns" : undefined}>
        <div>
          <div className="ops-line">
            <h2>{compact ? "Course coverage" : "Availability checks"}</h2>
            {compact && (
              <Link prefetch={false} href="/operator?tab=coverage">
                See all <ArrowRight size={15} aria-hidden />
              </Link>
            )}
          </div>
          <p className="ops-caption">
            Verified means two independent checks in 30 days. Confirmed empty calendars count. Pauses and unopened dates do not.
            Groups can overlap, so adding their totals may count a venue twice.
          </p>
          <div className="ops-cohorts">
            {visible
              .map((g) => (
                <Link
                  prefetch={false}
                  key={g.key}
                  href={g.href}
                  aria-label={`${g.title} · ${g.verified} of ${g.total} verified · ${g.note}`}
                  aria-current={current?.key === g.key ? "page" : undefined}
                >
                  <span>
                    <b>{g.title}</b>
                    <small>{g.note}</small>
                  </span>
                  <progress
                    value={g.verified}
                    max={g.total || 1}
                    aria-label={g.title}
                  />
                  <span className="ops-rate">
                    <strong>
                      {g.total
                        ? ((100 * g.verified) / g.total).toFixed(1) + "%"
                        : "—"}
                    </strong>
                    <small>
                      {g.verified} of {g.total}
                    </small>
                  </span>
                </Link>
              ))}
          </div>
        </div>
        {compact && (
          <div>
            <div className="ops-line">
              <h2>Coverage gaps</h2>
            </div>
            <p className="ops-caption">
              Select a row to review missing or failed checks.
            </p>
            {follow.length ? (
              follow.map((g) => (
                <Link
                  className="ops-jump"
                  prefetch={false}
                  key={g.key}
                  href={g.missing}
                  aria-label={
                    g.gaps.length === 1
                      ? `${g.gaps[0].name} · ${g.title} · ${describeGap(g.gaps[0])}`
                      : `${g.title} ${g.gaps.length} unverified venues`
                  }
                >
                  <span>
                    <b>{g.gaps.length === 1 ? g.gaps[0].name : g.title}</b>
                    <small>
                      {g.gaps.length === 1
                        ? `${g.title} · ${describeGap(g.gaps[0])}`
                        : `${g.gaps.length} unverified venues`}
                    </small>
                  </span>
                  <ChevronRight size={18} aria-hidden />
                </Link>
              ))
            ) : (
              <p>
                {visible.some((g) => g.total)
                  ? "All listed venues verified."
                  : "No recent coverage data."}
              </p>
            )}
          </div>
        )}
      </div>
      {compact && (
        <>
          <div className="ops-line ops-today">
            <h2>Today</h2>
            <Link href="/operator?tab=customers" prefetch={false}>
              Customer activity <ArrowRight size={15} aria-hidden />
            </Link>
          </div>
          <dl className="ops-figures">
            {Object.entries({
              "Page views": today.pageViews,
              "New users": today.newUsers,
              "Alerts created": today.newAlerts,
              "Matches found": today.matchesFound,
              "Match emails accepted": today.matchEmailsSent,
            }).map(([label, value]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{value.toLocaleString("en-US")}</dd>
              </div>
            ))}
          </dl>
          <div className="ops-shortcuts">
            <Link
              prefetch={false}
              href="/operator?tab=responder#incidents-heading"
            >
              Outdoor queue <b>{today.openIssues}</b>
              <ChevronRight size={16} aria-hidden />
            </Link>
            <Link prefetch={false} href="/operator?tab=discovery">
              Lookup reports{" "}
              <b>
                {overview.lookupMisses.length}
                {overview.lookupMisses.length === 200 ? "+" : ""}
              </b>
              <ChevronRight size={16} aria-hidden />
            </Link>
          </div>
        </>
      )}
      <details className="ops-more">
        <summary>Check history, timing and feedback</summary>
        <p>
          Last {health.probeHours} hours · {health.successfulProbes} of{" "}
          {health.totalProbes} customer checks returned a match or no match, including booking pauses · {overview.testProbes}{" "}
          test observations
        </p>
        <p>
          Open feedback · {health.unresolvedFeedbackCount} total ·{" "}
          {today.brokenFeedback} reported as broken
        </p>
        <p>
          First observation within 60 seconds of save, last 60 days ·{" "}
          {data.speed
            .map(
              (s) =>
                `${s.source === "TEST" ? "Test" : "Public"} ${s.fast}/${s.total}`,
            )
            .join(" · ") || "No saves"}
          . Includes failures and counts missing observations as late.
        </p>
        <p>
          Requested outdoor courses verified within{" "}
          {[7, 30, 90]
            .map(
              (days) =>
                `${days} days (${cohorts[0].matches.filter((r) => verdict(r, now, days) === "Verified").length}/${cohorts[0].matches.length})`,
            )
            .join(" · ")}
        </p>
        <h3>Weekly outdoor results · last 90 days</h3>
        <p>
          Last observation per tested course each week, including customer and
          test checks. First and last weeks may be partial.
        </p>
        {data.trend.map((w) => (
          <p key={w.week.toISOString()}>
            Week of {w.week.toISOString().slice(0, 10)} · {w.passed}/{w.checked}{" "}
            <progress
              value={w.passed}
              max={w.checked}
              aria-label="Successful checks"
            />
          </p>
        ))}
      </details>
      {!compact && (
        <>
          <form
            className="ops-filter"
            key={JSON.stringify(params)}
            action="/operator"
          >
            <input type="hidden" name="tab" value="coverage" />
            <input type="hidden" name="range" value={params.range ?? "7d"} />
            {current && (
              <input type="hidden" name="group" value={current.key} />
            )}
            <label>
              Venue
              <input name="name" defaultValue={params.name} maxLength={80} />
            </label>
            {(
              [
                ["mode", "Type", ["OUTDOOR", "SIMULATOR"]],
                [
                  "region",
                  "State",
                  Array.from(
                    new Set(rows.flatMap((r) => (r.state ? [r.state] : []))),
                  ).sort(),
                ],
                [
                  "provider",
                  "Provider",
                  Array.from(new Set(rows.map((r) => r.provider))).sort(),
                ],
                ["demand", "Demand", ["active", "60 days"]],
                ["repair", "Outdoor repair", Array.from(new Set(repairs.flatMap(r => r.repair ? [r.repair] : []))).sort()],
                [
                  "result",
                  "Latest result",
                  [
                    "Not verified",
                    "Verified",
                    "Awaiting confirmation",
                    "Awaiting reconfirmation",
                    "Review",
                    "Waiting for release",
                    "Online reservations paused",
                    "Untested",
                    "Stale",
                    "Restricted",
                  ],
                ],
              ] as const
            ).map(([key, title, values]) => (
              <label key={key}>
                {title}
                <select name={key} defaultValue={params[key] ?? ""}>
                  <option value="">All</option>
                  {values.map((value) => (
                    <option key={value}>{value}</option>
                  ))}
                </select>
              </label>
            ))}
            <button className="button button-secondary">Filter</button>
            <Link href="/operator?tab=coverage">Clear all</Link>
          </form>
          <div className="ops-tabs">
            {current && <b>{current.title}</b>}
            {[...groups]
              .sort((a, b) => b[1] - a[1])
              .slice(0, 8)
              .map(([provider, n]) => (
                <Link
                  prefetch={false}
                  key={provider}
                  href={pageLink(params, {
                    provider,
                    result: "Review",
                    page: undefined,
                  })}
                >
                  {provider} · {n} to review
                </Link>
              ))}
          </div>
          <Pager params={params} total={filtered.length} page={page} />
          <div className="operator-table-wrap">
            <table className="operator-table">
              <thead>
                <tr>
                  {[
                    "Venue",
                    "Latest check",
                    "Last success",
                    "Public / test",
                    "Demand",
                    "Support",
                  ].map((s) => (
                    <th key={s}>{s}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {filtered.slice((page - 1) * 25, page * 25).map((r) => {
                  return (
                    <tr key={r.id + r.mode}>
                      <td data-label="Venue">
                        <b>{r.name}</b>
                        <small>
                          {r.state} · {r.mode} · {r.provider}
                        </small>
                      </td>
                      <td data-label="Latest check">
                        <b
                          className="ops-verdict"
                          data-result={verdict(r, now)}
                        >
                          {verdict(r, now)}
                        </b>
                        {r.reservationsPaused && verdict(r, now) !== "Online reservations paused" &&
                          <small>Online reservations paused</small>}
                        <small>
                          {r.source} {r.outcome?.replaceAll("_", " ")} ·{" "}
                          {date(r.last)}
                        </small>
                      </td>
                      <td data-label="Last success">{date(r.success)}</td>
                      <td data-label="Public / test">
                        Public · {date(r.customer)}
                        <small>Test · {date(r.testing)}</small>
                      </td>
                      <td data-label="Demand">
                        {r.active} active
                        <small>{r.demand} saves in 60 days</small>
                      </td>
                      <td data-label="Support">
                        {r.mode === "OUTDOOR" ? (
                          <Link
                            prefetch={false}
                            href={pageLink({ tab: "responder" }, { q: r.name })}
                          >
                            {r.repair ?? (r.support === "RESOLVED" ? "Classified" : "View course")}
                          </Link>
                        ) : (
                          (r.support?.replaceAll("_", " ") ?? "No incident")
                        )}
                        {r.repairedAt && r.repair === "Restored" && <small>{date(r.repairedAt)}</small>}
                        {r.retry && (r.mode === "OUTDOOR" ? ["Queued", "Scheduled", "Watching source"].includes(r.repair ?? "") : r.support === "AUTO_INVESTIGATING") && (
                          <small>
                            {r.repair === "Watching source" ? "Next review" : r.retry <= now ? "Due since" : "Retry"}{" "}
                            {date(r.retry)}
                          </small>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <small>
            All dates Eastern. Support status is tracked separately from
            saved-alert results.
          </small>
        </>
      )}
    </section>
  );
}
