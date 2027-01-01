import type { Route } from "next";
import Link from "next/link";
import { maxSampleGap, originalSourceWatches, type Progress } from "@/lib/automation/responder-progress";
import type { OperatorOverview } from "@/lib/operator/overview";

type Source = Pick<OperatorOverview["incidents"][number],"courseId"|"reference"|"sourceWatch"|"course">;
type Watch = Omit<Source,"sourceWatch"> & NonNullable<Source["sourceWatch"]>;
type Format = (date:Date)=>string;

function RecheckGroup({title,rows,format}:{title:string;rows:Watch[];format:Format}) {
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
      <RecheckGroup title="Original outdoor courses" rows={rows.filter(r=>original.has(r.courseId))} format={format}/>
      <RecheckGroup title="Other courses" rows={rows.filter(r=>!original.has(r.courseId))} format={format}/>
    </> : <RecheckGroup title="All courses" rows={rows} format={format}/>}
  </section>;
}
