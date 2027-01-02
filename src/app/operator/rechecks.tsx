import type { Route } from "next";
import Link from "next/link";
import type { SourceLookup } from "@/lib/automation/outdoor-watch";
import { maxSampleGap, originalSourceWatches, type Progress } from "@/lib/automation/responder-progress";
import type { OperatorOverview } from "@/lib/operator/overview";

type Source = Pick<OperatorOverview["incidents"][number],"courseId"|"reference"|"sourceWatch"|"course">;
type Watch = Omit<Source,"sourceWatch"> & NonNullable<Source["sourceWatch"]>;
type Format = (date:Date)=>string;

const lookups = {
  openings: ["Openings to verify", "The provider showed times. Monitoring still needs two independent checks."],
  otherTimes: ["Times for other groups or hours", "The calendar listed times for other party sizes or outside the two-player check from 6 a.m. to 5 p.m. local time."],
  online: ["Online access unverified", "The reader could not confirm public times. A golfer may still see a calendar on the official site."],
  prompt: ["Sign-in or email prompt", "The booking page asked for sign-in or email verification. A public calendar remains unconfirmed."],
  empty: ["No matching times", "The calendar was readable. Other dates or group sizes may have openings."],
  offline: ["Phone or walk-in", "The course directs golfers to call or check in. Watch for a new online calendar."],
  seasonal: ["Seasonal or booking pause", "Watch for reopening or resumed online reservations."],
  private: ["Private club or resident association", "Check whether the club or association offers public tee times."],
  listing: ["Listing needs confirmation", "Confirm the venue and its public golf course before testing a calendar."],
} satisfies Record<SourceLookup, [string,string]>;

function RecheckGroup({title,rows,format,description}:{title:string;rows:Watch[];format:Format;description?:string}) {
  if(!rows.length)return null;
  // Shared directories can return one finding for several courses. Keep
  // separate course links and only collapse exactly identical evidence.
  const findings=new Map<string,Watch[]>();
  for(const row of rows) {
    const key=JSON.stringify([+row.nextAt,+row.checkedAt,row.message]);
    const entry=findings.get(key);
    if(entry)entry.push(row);
    else findings.set(key,[row]);
  }
  return <details>
    <summary>
      <strong>{title} · {rows.length}</strong>
      <span>Next due {format(rows[0].nextAt)}</span>
    </summary>
    {description && <p className="ops-recheck-note">{description}</p>}
    <ul>{[...findings.values()].map(group=>{
      const first=group[0];
      return <li key={first.courseId}>
        <div className="ops-recheck-links">{group.map(course=>
          <Link key={course.courseId} href={`/operator/courses/${course.reference}` as Route}>{course.course.name}</Link>)}</div>
        <div>{first.message}<small>Checked {format(first.checkedAt)}</small></div>
        <time dateTime={first.nextAt.toISOString()}>Due {format(first.nextAt)}</time>
      </li>;
    })}</ul>
  </details>;
}

function OriginalRechecks({rows,format}:{rows:Watch[];format:Format}) {
  // Older results can lack this detail. Keep all rows visible in that case.
  if(rows.some(r=>!r.lookupGroup || !Object.hasOwn(lookups,r.lookupGroup)))
    return <RecheckGroup title="Original outdoor courses" rows={rows} format={format}/>;
  return <div className="ops-original-rechecks">
    <h4>Original outdoor courses · {rows.length}</h4>
    {Object.entries(lookups).map(([key,[title,description]])=>
      <RecheckGroup key={key} title={title} description={description}
        rows={rows.filter(r=>r.lookupGroup===key)} format={format}/>)}
  </div>;
}

export function SourceRechecks({incidents,sample,now,format}:{
  incidents:Source[];sample:Progress|null;now:number;format:Format;
}) {
  const rows=incidents.flatMap(({sourceWatch,courseId,reference,course})=>
    sourceWatch?[{courseId,reference,course,...sourceWatch}]:[])
    .sort((a,b)=>+a.nextAt - +b.nextAt || a.course.name.localeCompare(b.course.name));
  const original=originalSourceWatches(sample,now,rows);
  const unmatched=!original && !!sample?.watchedLimits?.length && sample.checked<=now && now-sample.checked<=maxSampleGap;
  if(!rows.length && !unmatched)return null;
  return <section className="ops-rechecks" aria-label="Automatic rechecks">
    <h3>Automatic rechecks</h3>
    {unmatched && <p>{rows.length
      ? "The current schedule could not be matched to the last report. Showing all current rechecks."
      : "No current rechecks could be confirmed."}</p>}
    {original ? <>
      <OriginalRechecks rows={rows.filter(r=>original.has(r.courseId))} format={format}/>
      <RecheckGroup title="Other courses" rows={rows.filter(r=>!original.has(r.courseId))} format={format}/>
    </> : <RecheckGroup title="All courses" rows={rows} format={format}/>}
  </section>;
}
