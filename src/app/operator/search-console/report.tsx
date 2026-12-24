import Link from "next/link";
import { ranked, type Report } from "@/lib/search-console/pages";

const filters = {
  candidate: "Request next",
  fix: "Fix first",
  review: "Review",
  indexed: "Indexed",
  waiting: "Waiting",
  all: "All pages"
};
const warnings = {
  identity:
    "Google could not verify the production account. Check read-only access or reconnect the account.",
  access: "Google access failed. Check API activation and the account’s Search Console permissions.",
  temporary: "Some checks failed. The next hourly run will try unfinished pages.",
  quota: "Google paused inspections for this site. Checks resume next day.",
  limit: "Daily check budget reached. Older results get priority next day."
};

export function IndexReport({
  report,
  now,
  params
}: {
  report: Report;
  now: number;
  params: { view?: string; page?: string; q?: string };
}) {
  const rows = ranked(report, now);
  const view =
    typeof params.view === "string" && Object.hasOwn(filters, params.view) ? params.view : "candidate";
  const q = typeof params.q === "string" ? params.q.trim().slice(0, 100) : "";
  const matches = rows.filter((p) => p.url.toLowerCase().includes(q.toLowerCase()));
  const selected = matches.filter((p) => view === "all" || p.state === view);
  const total = Math.max(1, Math.ceil(selected.length / 25));
  const page = Math.max(1, Math.min(total, Math.floor(Number(params.page)) || 1));
  const link = (view: string, page = 1) => ({
    pathname: "/operator/search-console" as const,
    query: { view, q, page }
  });
  const fresh = rows.filter((r) => r.state !== "waiting").length;
  return (
    <>
      <p>
        {report.date} Pacific · {fresh} of {rows.length} sitemap pages checked
        {fresh < report.pages.filter((p) => p.attempted).length ? " · Results overdue" : ""}
      </p>
      {report.issue && <p role="alert">{warnings[report.issue]}</p>}
      <nav aria-label="Indexing status">
        {Object.entries(filters).map(([key, label]) => (
          <Link
            key={key}
            href={link(key)}
            prefetch={false}
            aria-current={view === key ? "page" : undefined}
          >
            {label} <b>{matches.filter((p) => key === "all" || key === p.state).length}</b>
          </Link>
        ))}
      </nav>
      <form action="/operator/search-console">
        <input type="hidden" name="view" value={view} />
        <input
          name="q"
          type="search"
          defaultValue={q}
          maxLength={100}
          aria-label="Filter by URL"
          placeholder="Filter by course, city or URL"
        />
        <button>Filter</button>
        {q && <Link href={{ pathname: "/operator/search-console", query: { view } }}>Clear</Link>}
      </form>
      {view === "candidate" && (
        <p>
          Start with pages that lost indexing, changed since Google visited or attracted search traffic.
          Check for a recent request in Search Console before submitting. This report cannot submit requests
          or see the queue.
        </p>
      )}
      {report.analytics === "ready" ? (
        <p>
          Clicks and impressions cover 28 days ending three days before the scan. A dash means no data was
          returned.
        </p>
      ) : (
        <p>Search traffic unavailable. Priorities use page type, changes and crawl history.</p>
      )}
      {!selected.length && <p>No matching pages in this view.</p>}
      <ol start={(page - 1) * 25 + 1}>
        {selected.slice((page - 1) * 25, page * 25).map((p) => (
          <li key={p.url}>
            <div>
              <a href={p.url} target="_blank" rel="noreferrer">
                {new URL(p.url).pathname}
              </a>
              <p>
                <strong>{filters[p.state]}</strong> ·{" "}
                {p.state === "waiting" ? "Awaiting a fresh inspection" : p.result?.reason}
              </p>
              {p.state === "candidate" && p.reasons.length > 0 && (
                <p className="index-reasons">{p.reasons.join(" · ")}</p>
              )}
              <small>
                Last crawl {p.result?.crawl ? new Date(p.result.crawl).toISOString().slice(0, 10) : "—"} ·
                Clicks {p.performance?.clicks ?? "—"} · Impressions {p.performance?.impressions ?? "—"}
              </small>
            </div>
            {p.result?.link && (
              <a href={p.result.link} target="_blank" rel="noreferrer">
                Inspect in Google ↗
              </a>
            )}
          </li>
        ))}
      </ol>
      {total > 1 && (
        <nav aria-label="Result pages">
          {page > 1 && <Link href={link(view, page - 1)}>Previous</Link>}
          <span>
            Page {page} of {total}
          </span>
          {page < total && <Link href={link(view, page + 1)}>Next</Link>}
        </nav>
      )}
    </>
  );
}
