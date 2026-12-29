import type { AutomationRun, AutomationWorkerState, SimulatorCalendar } from "@prisma/client";
import { browserFamily, calendars } from "@/lib/simulators/browser-calendar";
import { completedDispatch } from "./responder-dispatch-evidence";
import manifest from "../../../tools/local-chrome-reader/manifest.json";

type Parent = Pick<AutomationWorkerState,"desiredState"|"lastOutcome"|"lastStartedAt"|"lastCompletedAt"|"runnerVersion">;
type Dispatch = Pick<AutomationRun,"id"|"completedAt"|"startedAt"|"outcome"|"runtimeVersion"|"status"|"ownerThreadId">;
type CalendarOffering = {
  monitoringState: string;
  publicCalendar: Pick<SimulatorCalendar,"readerVersion"|"leaseExpiresAt"|"observedAt"|"failure"> | null;
};

// Match nextPublicCalendar's approved targets and eligibleCalendar's monitoring
// mode. Start at the offering so a missing first read cannot look healthy.
const candidateLimit = 8;
const dispatchLifetime = 7 * 60_000;
export function readerCalendarQueries(now: Date) {
  return {
    chrome: {
      where: { readerVersion: manifest.version, buildId: "chrome-extension-"+manifest.version },
      orderBy: { lastSeenAt: "desc" },
      select: { lastSeenAt: true },
    },
    offerings: {
      where: {
        kind: "SIMULATOR", active: true, publicAccessStatus: "PUBLIC", monitoringMode: "AUTOMATIC",
        providerFamilyKey: browserFamily, bookingUrl: { in: Object.values(calendars).map(c => c.booking) },
      },
      take: candidateLimit + 1,
      select: {
        id: true,
        monitoringState: true,
        publicCalendar: { select: { readerVersion: true, failure: true, observedAt: true, leaseExpiresAt: true, nextCheckAt: true } },
      },
    },
    // A venue may leave the managed set while a browser read is still running.
    lease: { where: { leaseExpiresAt: { gt: now } }, select: { offeringId: true } },
  } as const;
}

// A busy poll alone cannot identify the operation. Only wait on a current
// lease for one of the approved offerings in the same database snapshot.
// This does not authorize an update. calendarWindow still requires zero leases.
export function managedCalendarLease(
  rows: readonly { id: string; publicCalendar: Pick<SimulatorCalendar,"leaseExpiresAt"> | null }[],
  lease: Pick<SimulatorCalendar,"offeringId"> | null,
  databaseTime: Date,
) {
  if(!lease || rows.length>candidateLimit || !Number.isFinite(+databaseTime))return false;
  const active=rows.filter(({publicCalendar:r})=>r?.leaseExpiresAt && r.leaseExpiresAt>databaseTime);
  return active.length===1 && active[0].id===lease.offeringId;
}

// The desktop clock can trail production even when the reader is healthy.
// Compare the signed heartbeat with the database clock in the same snapshot.
export function freshMaintenanceHeartbeat(reader: { lastSeenAt: Date } | null, databaseTime: Date | undefined) {
  if (!reader || !databaseTime) return false;
  const age = +databaseTime - +reader.lastSeenAt;
  return age >= 0 && age <= 120_000;
}

// Only the same native scheduled parent that finished the latest combined
// dispatch can maintain an idle learner. A newer start invalidates that right.
export function ownsReaderWindow(worker: Parent|null, receipt: Dispatch|null, owner: string, target: string, now: number) {
  const end=worker?.lastCompletedAt;
  return !!end && !!worker.lastStartedAt && worker.lastStartedAt<=end && now>=+end && now-+end<=dispatchLifetime &&
    worker.desiredState==="ACTIVE" && worker.runnerVersion===target && worker.lastOutcome===completedDispatch &&
    !!receipt && receipt.id==="responder-dispatch-completed-v1-"+end.getTime() &&
    receipt.ownerThreadId===owner && receipt.runtimeVersion===target && receipt.status==="COMPLETED" &&
    receipt.outcome===completedDispatch && !!receipt.completedAt && +receipt.completedAt===+end && +receipt.startedAt===+end;
}

// A failed calendar cannot qualify before its next read. Avoid repeatedly
// inspecting the whole dispatch when the next read is outside the idle wait.
// This can only defer maintenance. Only calendarWindow can authorize it.
export function calendarRetryBeyondWait(
  rows:readonly {publicCalendar:Pick<SimulatorCalendar,"failure"|"nextCheckAt"|"leaseExpiresAt">|null}[],
  databaseTime:Date,remainingMs:number,
) {
  return rows.some(({publicCalendar:r})=>r?.failure && (!r.leaseExpiresAt || r.leaseExpiresAt<=databaseTime) &&
    +r.nextCheckAt>+databaseTime+remainingMs);
}

// A healthy refresh is due 180s after its claim. An older installed reader
// can take another 30s idle interval plus one 15s poll to notice it. Wait at
// most one such cycle before requesting a drain. Leave the parent 60s for
// two drain acknowledgements and 30s for the ownership and release checks.
export function calendarPreflightDelay(
  rows:readonly {publicCalendar:Pick<SimulatorCalendar,"failure"|"nextCheckAt"|"leaseExpiresAt">|null}[],
  started:number, parentCompleted:Date|null|undefined, now:number, databaseTime:Date, leased:boolean,
):number {
  if (!parentCompleted || !rows.length || rows.length>candidateLimit || !Number.isFinite(+databaseTime)) return 0;
  const end=Math.min(started+225_000,+parentCompleted+dispatchLifetime-90_000);
  const remaining=end-now;
  if (!Number.isFinite(remaining) || remaining<=0 || now<started ||
      calendarRetryBeyondWait(rows,databaseTime,remaining)) return 0;
  // Ages only increase until another read. Avoid repeatedly fetching all
  // the evidence when no calendar is due. During a lease use short polls
  // to catch a brief safe window after the last read settles.
  const next=Math.min(...rows.map(r=>r.publicCalendar ? +r.publicCalendar.nextCheckAt-+databaseTime : 0));
  return Math.min(remaining,leased || !Number.isFinite(next) ? 4_000 : Math.max(4_000,Math.min(15_000,next)));
}

// Reserve just over two minutes for drain and restart, then one slot per
// calendar in due order. Never let a partial list, a failed read, or a lease
// look like an idle calendar. Check again after the supervisor has drained.
export function calendarWindow(rows: CalendarOffering[], installed: string, now: number, drained: boolean,
  lease: Pick<SimulatorCalendar,"offeringId"> | null) {
  if (lease || !rows.length || rows.length>candidateLimit) return false;
  const ages:number[]=[];
  for(const {publicCalendar:r,monitoringState} of rows) {
    if(!r?.observedAt || r.failure!==null || r.readerVersion!==installed || monitoringState!=="HEALTHY" ||
        r.leaseExpiresAt && +r.leaseExpiresAt>now) return false;
    ages.push(now-+r.observedAt);
  }
  const elapsed=drained?25000:0;
  return ages.sort((a,b)=>b-a).every((age,index)=>age>=0 && age<=155000+elapsed && age+17000*index<=174000+elapsed);
}
