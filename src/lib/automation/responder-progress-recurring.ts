import {recentSimulatorChecks,revalidationMaxAgeMs,type RevalidationCurrentOffering} from "./simulator-revalidation-observation";

export type RecurringRun=Parameters<typeof recentSimulatorChecks>[0][number];
const pageSize=128;
export const recurringHistoryLimit=512;

/** Complete bounded history only. Overflow/cursor ambiguity is UNKNOWN, never
 * a partially inspected interval. The query must pin its upper observation time. */
export async function loadRecurringHistory(read:(cursor:string|undefined,take:number)=>Promise<RecurringRun[]>) {
  const runs:RecurringRun[]=[],seen=new Set<string>();
  let cursor:string|undefined;
  for(let page=0;page<=recurringHistoryLimit/pageSize;page++) {
    const take=Math.min(pageSize+1,recurringHistoryLimit-runs.length+1),rows=await read(cursor,take);
    if(rows.length>take || rows.some(r=>seen.has(r.id)) || new Set(rows.map(r=>r.id)).size!==rows.length) return null;
    if(rows.length<take) return [...runs,...rows];
    if(runs.length+rows.length>recurringHistoryLimit && take<=pageSize) return null;
    const retained=rows.slice(0,pageSize);
    for(const row of retained) seen.add(row.id);
    runs.push(...retained);
    cursor=retained.at(-1)?.id;
    if(!cursor) return null;
  }
  return null;
}

/** Each accepted receipt changes the available evidence at completedAt, not
 * at its earlier provider read time. Busy leases never extend the old TTL.
 * Reuse the current-proof validator at every intervening acceptance boundary,
 * including failures which recovered before the next ten-minute report. */
export function recurringIntervalCovered(runs:readonly RecurringRun[],current:RevalidationCurrentOffering,from:number,until:number) {
  if(!Number.isFinite(from) || !Number.isFinite(until) || from<=0 || from>until || runs.length>recurringHistoryLimit) return false;
  let previous=Infinity;
  const seen=new Set<string>();
  for(const run of runs) {
    const at=+(run.completedAt??NaN);
    if(!Number.isFinite(at) || at>until || at>=previous || seen.has(run.id)) return false;
    previous=at;seen.add(run.id);
  }
  let cursor=runs.findIndex(r=>+r.completedAt!<=from);
  if(cursor<0) return false;
  let proof=recentSimulatorChecks(runs.slice(cursor),current,new Date(from)).proof;
  if(!proof) return false;
  for(cursor--;cursor>=0;cursor--) {
    const accepted=+runs[cursor].completedAt!;
    if(+proof.expiresAt<accepted) return false;
    proof=recentSimulatorChecks(runs.slice(cursor),current,new Date(accepted)).proof;
    if(!proof) return false;
  }
  return +proof.expiresAt>until;
}

export const recurringHistorySince=(from:number)=>new Date(from-revalidationMaxAgeMs);
