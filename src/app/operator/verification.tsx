import { verdict, type loadCoverage } from "@/lib/operator/coverage";
import type { OperatorOverview } from "@/lib/operator/overview";
import type { Route } from "next";
import Link from "next/link";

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
  const outdoor = new Map(overview.courseFleet.courses.map((c) => [c.id, c]));
  const rows = data.rows;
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
  ];
  const current = cohorts.find((c) => c.key === params.group);
  const filtered = (current?.matches ?? rows).filter(
    (r) =>
      (!params.mode || params.mode === r.mode) &&
      (!params.region || params.region === r.state) &&
      (!params.provider || params.provider === r.provider) &&
      (!params.result || params.result === verdict(r, now)) &&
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
  return (
    <section className="operator-section">
      <h2>Verified availability checks</h2>
      <p>
        Latest saved-alert result within 30 days, including tests. An empty
        calendar counts. A pending release, failed read or untested venue does
        not. Each venue counts separately for outdoor golf and simulators.
      </p>
      <div className="ops-cohorts">
        {cohorts.map((c) => {
          const n = c.matches.filter(
            (r) => verdict(r, now) === "Verified",
          ).length;
          const pct = c.matches.length ? (100 * n) / c.matches.length : null;
          return (
            <Link
              prefetch={false}
              key={c.key}
              href={pageLink(
                { tab: "coverage", range: params.range },
                { group: c.key },
              )}
              aria-current={current === c ? "page" : undefined}
            >
              <b>{c.title}</b>
              <strong>{pct === null ? "—" : pct.toFixed(1) + "%"}</strong>
              <span>
                {n} of {c.matches.length} · {c.note}
              </span>
              <progress
                value={n}
                max={c.matches.length || 1}
                aria-label={c.title}
              />
            </Link>
          );
        })}
      </div>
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
      <details>
        <summary>Weekly outdoor results · last 90 days</summary>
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
      {compact ? (
        <Link href="/operator?tab=coverage">
          Browse all availability checks →
        </Link>
      ) : (
        <>
          <form className="ops-filter">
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
                [
                  "result",
                  "Latest result",
                  [
                    "Verified",
                    "Review",
                    "Waiting for release",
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
                  const c =
                    r.mode === "OUTDOOR" ? outdoor.get(r.id) : undefined;
                  return (
                    <tr key={r.id + r.mode}>
                      <td data-label="Venue">
                        <b>{r.name}</b>
                        <small>
                          {r.state} · {r.mode} · {r.provider}
                        </small>
                      </td>
                      <td data-label="Latest check">
                        <b>{verdict(r, now)}</b>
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
                        {c ? (
                          <Link
                            prefetch={false}
                            href={pageLink({ tab: "responder" }, { q: r.name })}
                          >
                            {c.statusLabel}
                          </Link>
                        ) : (
                          (r.support?.replaceAll("_", " ") ?? "No incident")
                        )}
                        {r.retry && r.support === "AUTO_INVESTIGATING" && (
                          <small>
                            {r.retry <= now ? "Due since" : "Retry"}{" "}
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
