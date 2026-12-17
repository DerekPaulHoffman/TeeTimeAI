import Link from "next/link";
import { unstable_cache } from "next/cache";
import { ArrowRight, Flag } from "lucide-react";
import { readPublicStats } from "@/lib/course-profiles/public-stats";
import { buildPageMetadata, buildPageStructuredData } from "@/lib/seo";
import styles from "./stats.module.css";

export const dynamic = "force-dynamic";

const path = "/stats";
const title = "Public Golf Tee Time Statistics";
const description = "See how many tee times Tee Time Spot found in the past seven days, including weekend rounds and openings with room for four players.";
export const metadata = buildPageMetadata({ title, description, path });
const structuredData = buildPageStructuredData({ name: title, description, path });

const loadReport = unstable_cache(() => readPublicStats(), ["public-course-openings-v1"], { revalidate: 900 });
const format = new Intl.NumberFormat("en-US").format;
const stamp = new Intl.DateTimeFormat("en-US", {
  month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit",
  timeZone: "America/New_York", timeZoneName: "short"
});

export default async function StatsPage() {
  const stats = process.env.COURSE_HISTORY_ENABLED === "true"
    ? await loadReport().catch(() => {
        console.warn("[public-stats:report-unavailable]");
        return undefined;
      })
    : undefined;
  const max = stats ? Math.max(1, ...stats.days.map(day => day.openings)) : 1;
  return (
    <main className={styles.page}>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(structuredData) }} />
      <header className={styles.hero}>
        <p className={styles.kicker}><Flag size={16} aria-hidden="true" /> Tee Time Spot · Last 7 days</p>
        <h1>Public tee time statistics</h1>
        <p>Openings we first spotted on public booking pages in the past seven days.
          Times may have passed or been taken since we checked.</p>
        {stats && (
          <>
            <dl className={styles.totals}>
              {([
                ["Tee times found", stats.openings],
                ["Courses with openings", stats.courses],
                ["Weekend starts", stats.weekend],
                ["Room for four", stats.foursomes]
              ] as const).map(([name, value]) => (
                <div key={name}><dt>{name}</dt><dd>{format(value)}</dd></div>
              ))}
            </dl>
            <p className={styles.period}>
              <time dateTime={stats.since}>{stamp.format(new Date(stats.since))}</time> through{" "}
              <time dateTime={stats.asOf}>{stamp.format(new Date(stats.asOf))}</time>
            </p>
          </>
        )}
      </header>
      <div className={styles.content}>
        {stats ? (
          <section className={styles.chart}>
            <h2>Openings by day of play</h2>
            <p>Each day follows the course’s local calendar. A Saturday tee time found on Thursday counts toward Saturday.</p>
            <table aria-label="Openings by day of play">
              <thead>
                <tr><th scope="col">Day</th><th scope="col">All starts</th><th scope="col">For four</th></tr>
              </thead>
              <tbody>
                {stats.days.map(day => (
                  <tr key={day.label}>
                    <th scope="row">{day.label}</th>
                    <td>
                      <span className={styles.plot} aria-hidden="true">
                        <span style={{ width: (100 * day.openings / max) + "%" }} />
                        <span style={{ width: (100 * day.foursomes / max) + "%" }} />
                      </span>
                      {format(day.openings)}
                    </td>
                    <td>{format(day.foursomes)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p>“For four” includes only starts where the course explicitly showed space for four.
              Some courses don’t report group size.</p>
          </section>
        ) : (
          <section className={styles.chart}>
            <h2>{stats === null ? "No openings recorded this week" : "Statistics are temporarily unavailable"}</h2>
            <p>You can still browse courses and set up a free alert for your next round.</p>
          </section>
        )}
        <aside className={styles.info}>
          <h2>Looking for a tee time?</h2>
          <p>Pick up to five courses and a time window. We’ll email you when we find a match. You book directly with the course.</p>
          <Link className={styles.cta} href="/search">Set a free alert <ArrowRight size={17} aria-hidden="true" /></Link>
          <Link href="/courses">Browse public courses</Link>
          <hr />
          <h2>How we count</h2>
          <p>We check a sample of public golf courses independently of golfer alerts. Each course and start time counts once, even if we see several rates or the time reappears.</p>
          <p>Coverage varies by course and day. These totals can include newly released times and cancellations. We can’t tell why a slot opened or whether anyone booked it.</p>
          <Link href="/methodology">Read our methodology</Link>
        </aside>
      </div>
    </main>
  );
}
