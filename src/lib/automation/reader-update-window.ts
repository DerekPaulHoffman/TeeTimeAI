import type { AutomationRun, AutomationWorkerState, SimulatorCalendar } from "@prisma/client";
import { completedDispatch } from "./responder-dispatch-evidence";

type Parent = Pick<AutomationWorkerState,"desiredState"|"lastOutcome"|"lastStartedAt"|"lastCompletedAt"|"runnerVersion">;
type Dispatch = Pick<AutomationRun,"id"|"completedAt"|"startedAt"|"outcome"|"runtimeVersion"|"status"|"ownerThreadId">;
type Calendar = Pick<SimulatorCalendar,"readerVersion"|"leaseExpiresAt"|"observedAt"|"failure"> & {
  offering: { monitoringState: string };
};

// Only the same native scheduled parent that finished the latest combined
// dispatch can maintain an idle learner. A newer start invalidates that right.
export function ownsReaderWindow(worker: Parent|null, receipt: Dispatch|null, owner: string, target: string, now: number) {
  const end=worker?.lastCompletedAt;
  return !!end && !!worker.lastStartedAt && worker.lastStartedAt<=end && now>=+end && now-+end<=7*60000 &&
    worker.desiredState==="ACTIVE" && worker.runnerVersion===target && worker.lastOutcome===completedDispatch &&
    !!receipt && receipt.id==="responder-dispatch-completed-v1-"+end.getTime() &&
    receipt.ownerThreadId===owner && receipt.runtimeVersion===target && receipt.status==="COMPLETED" &&
    receipt.outcome===completedDispatch && !!receipt.completedAt && +receipt.completedAt===+end && +receipt.startedAt===+end;
}

// Reserve just over two minutes for drain and restart, then one slot per
// calendar in due order. Never let a partial list, a failed read, or a lease
// look like an idle calendar. Check again after the supervisor has drained.
export function calendarWindow(rows: Calendar[], installed: string, now: number, drained: boolean) {
  if (!rows.length || rows.length>40) return false;
  const ages:number[]=[];
  for(const r of rows) {
    if(!r.observedAt || r.failure!==null || r.readerVersion!==installed || r.offering.monitoringState!=="HEALTHY" ||
        r.leaseExpiresAt && +r.leaseExpiresAt>now) return false;
    ages.push(now-+r.observedAt);
  }
  const elapsed=drained?25000:0;
  return ages.sort((a,b)=>b-a).every((age,index)=>age>=0 && age<=155000+elapsed && age+17000*index<=174000+elapsed);
}
