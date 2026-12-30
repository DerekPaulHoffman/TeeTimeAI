import type { AutomationRun, AutomationWorkerState, SimulatorCalendar } from "@prisma/client";
import { browserFamily, calendars } from "@/lib/simulators/browser-calendar";
import { completedDispatch } from "./responder-dispatch-evidence";
import { historyDecision, type HistoryClaim } from "./course-history-lease";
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
function preflightDeadline(started: number, completed: Date) {
  return Math.min(started+225_000,+completed+dispatchLifetime-90_000);
}
export function readerCalendarQueries(now: Date) {
  return {
    chrome: {
      where: { readerVersion: manifest.version, buildId: "chrome-extension-"+manifest.version },
      orderBy: { lastSeenAt: "desc" },
      select: { lastSeenAt: true, deviceId: true },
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
  const end=preflightDeadline(started,parentCompleted);
  const remaining=end-now;
  if (!Number.isFinite(remaining) || remaining<=0 || now<started ||
      calendarRetryBeyondWait(rows,databaseTime,remaining)) return 0;
  // Ages only increase until another read. Avoid repeatedly fetching all
  // the evidence when no calendar is due. During a lease use short polls
  // to catch a brief safe window after the last read settles.
  const next=Math.min(...rows.map(r=>r.publicCalendar ? +r.publicCalendar.nextCheckAt-+databaseTime : 0));
  return Math.min(remaining,leased || !Number.isFinite(next) ? 4_000 : Math.max(4_000,Math.min(15_000,next)));
}

// The last check must leave 120s for restart plus a slot per calendar.
// Prefer room for two 15s polls and 15s of runtime, Git and ownership checks.
// Widely staggered calendars may never all fit the preferred window. Retain
// the original minimum before drain and the full post-drain guard.
export function calendarWindow(rows: readonly CalendarOffering[], installed: string, now: number, drained: boolean,
  lease: Pick<SimulatorCalendar,"offeringId"> | null, preferEarly=false) {
  if (lease || !rows.length || rows.length>candidateLimit) return false;
  const ages:number[]=[];
  for(const {publicCalendar:r,monitoringState} of rows) {
    if(!r?.observedAt || r.failure!==null || r.readerVersion!==installed || monitoringState!=="HEALTHY" ||
        r.leaseExpiresAt && +r.leaseExpiresAt>now) return false;
    ages.push(now-+r.observedAt);
  }
  const drainBudget=drained?0:preferEarly?45_000:25_000;
  return ages.sort((a,b)=>b-a).every((age,index)=>age>=0 &&
    age+drainBudget<=180_000 && age+drainBudget+17_000*index<=199_000);
}

type ScheduledCalendar = CalendarOffering & {
  id: string;
  publicCalendar: (CalendarOffering["publicCalendar"] & { nextCheckAt: Date }) | null;
};

// Always evaluate a complete new snapshot. Remember just the identity of
// one history claim, never a previous successful ownership or idle check.
export function readerWindowStep(input: {
  worker: Parent | null; receipt: Dispatch | null; owner: string; target: string; installed: string;
  started: number; now: number; databaseTime: Date; drained: boolean; requireCalendar: boolean;
  chrome: { deviceId: string; lastSeenAt: Date } | null; workActive: boolean;
  jobs: Parameters<typeof historyDecision>[0]; history?: HistoryClaim;
  offerings: readonly ScheduledCalendar[]; calendarLease: Pick<SimulatorCalendar,"offeringId"> | null;
}) {
  const { worker, receipt, owner, target, installed, now, started, databaseTime, drained,
    chrome, offerings, calendarLease, history } = input;
  if (!ownsReaderWindow(worker,receipt,owner,target,now)) return "DISPATCH_REQUIRED";
  if (!freshMaintenanceHeartbeat(chrome,databaseTime)) return "CHROME_REQUIRED";
  if (input.workActive || (input.requireCalendar && !managedCalendarLease(offerings,calendarLease,databaseTime)))
    return "WORK_ACTIVE";
  const background = historyDecision(input.jobs,chrome?.deviceId,databaseTime,history);
  if (background.state === "blocked" || (drained && background.state !== "clear")) return "WORK_ACTIVE";

  // A slow last database read must not consume the time needed to drain.
  const end=worker?.lastCompletedAt ? preflightDeadline(started,worker.lastCompletedAt) : 0;
  if (!drained && (now < started || now > end)) return "WAIT_FOR_CALENDARS";
  // Give calendars up to one minute to find a better slot. Never spend the
  // last minute of the available preflight merely looking for extra margin.
  const preferEarly=now-started < 60_000 && end-now > 60_000;
  if (background.state === "clear" && calendarWindow(offerings,installed,now,drained,calendarLease,preferEarly)) return "IDLE";
  if (drained) return "WAIT_FOR_CALENDARS";
  const wait = calendarPreflightDelay(offerings,started,worker?.lastCompletedAt,now,databaseTime,
    background.state === "waiting" || !!calendarLease);
  if (!wait) return "WAIT_FOR_CALENDARS";
  return { wait, history: background.state === "waiting" ? background.claim : history };
}
