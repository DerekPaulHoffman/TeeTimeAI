import type { CourseHistory } from "@/lib/course-profiles/history";

const periods = ["Midnight–6 am", "6 am–noon", "Noon–6 pm", "6 pm–midnight"];
const month = new Intl.DateTimeFormat("en-US", { month: "short", year: "numeric", timeZone: "UTC" });
const dollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 0 });

function Coverage({ sample }: { sample: Extract<CourseHistory, { status: "ready" }>["firstSeen"] }) {
  const from = month.format(new Date(sample.from + "-01"));
  const to = month.format(new Date(sample.to + "-01"));
  const period = from === to ? from : sample.from.slice(0, 4) === sample.to.slice(0, 4)
    ? `${from.split(" ")[0]}–${to}` : `${from} – ${to}`;
  return <small>{sample.count} tee times · {sample.dates} play dates · <span>{period}</span></small>;
}

export function CourseHistorySection({ history }: { history: CourseHistory }) {
  return (
    <section className="course-history" aria-labelledby="course-history-title">
      <p className="knowledge-kicker">Course intelligence</p>
      <h2 id="course-history-title">Tee time history</h2>
      {history.status === "ready" ? <Trends history={history} /> :
        <p>{history.status === "unavailable"
          ? "Tee time history is unavailable right now. Check the official booking page for current openings."
          : "Too few recent observations to show a pattern here. We look back 180 days and need at least six tee times across three play dates. Openings may still be available on the official site."}</p>}
    </section>
  );
}

function Trends({ history }: { history: Extract<CourseHistory, { status: "ready" }> }) {
  const { firstSeen, ranges, eighteen, nine, foursomes, repeats } = history;
  const missing = [
    !eighteen && !nine && "weekend green fees",
    !foursomes && "foursome lead time",
    !repeats && "repeat sightings"
  ].filter((label): label is string => Boolean(label));
  return (
    <>
      <p>{history.scheduled
        ? `We ran ${history.scheduled.checks.toLocaleString("en-US")} scheduled checks for ${history.scheduled.playDates} play dates using a two-player search. Other group sizes and times between checks may be missing.`
        : "This sample covers openings that matched alerts, so it favors the dates and times golfers wanted."} A first sighting tells us when we checked. It doesn’t tell us when a time was released or whether someone cancelled.</p>
      <div className="history-chart">
        <h3>When we first spotted openings</h3>
        <Coverage sample={firstSeen} />
        <ul aria-label="First sightings by time of day at the course">
          {ranges.map((count, i) => (
            <li key={periods[i]}>
              {periods[i]}
              <span aria-hidden="true"><span style={{ width: `${100 * count / firstSeen.count}%` }} /></span>
              <strong>{count}</strong>
            </li>
          ))}
        </ul>
        <small>Course local time · Each tee time counts once.</small>
      </div>
      <div className="history-measures">
        {([18, 9] as const).map(holes => {
          const sample = holes === 18 ? eighteen : nine;
          return sample && <div key={holes}>
            <h3>Weekend {sample.bundled ? "listed rate" : "green fee"} · {holes} holes</h3>
            <strong>{dollars.format(sample.typical / 100)}</strong>
            <p>Typical listed fee for Saturday or Sunday play. {sample.bundled ? "Rates may include a cart or other extras." : "Extras may cost more."}</p>
            <Coverage sample={sample} />
          </div>;
        })}
        {foursomes && <div>
          <h3>Room for four</h3>
          <strong>{foursomes.typical < 1 ? "Under an hour" : `${Math.round(foursomes.typical)} ${Math.round(foursomes.typical) === 1 ? "hour" : "hours"}`} ahead</strong>
          <p>Typical time before tee-off at our last recorded sighting with four spots. Checks may stop while spots are still open.</p>
          <Coverage sample={foursomes} />
        </div>}
        {repeats && <div>
          <h3>Seen again after 10–15 minutes</h3>
          <strong>{repeats.total} of {repeats.count}</strong>
          <p>We checked for the same start time again. A repeat sighting can’t show whether it stayed open in between.</p>
          <Coverage sample={repeats} />
        </div>}
      </div>
      {missing.length > 0 && <p>Too few recent observations for {new Intl.ListFormat("en-US").format(missing)}.</p>}
      <details>
        <summary>How we count openings</summary>
        <p>We use the past 180 days of observations for past rounds. Each figure needs at least six tee times, three play dates and three days of checks, with a sighting in the last 90 days. Some providers report only the requested group size, so we leave those results out of foursome estimates.</p>
        <p>For typical fees and lead times, we take the median for each play date, then the median across dates. Repeat sightings include only tee times we could check again 10–15 minutes after first spotting them. Gaps in checks don’t tell us when an opening disappeared.</p>
      </details>
    </>
  );
}
