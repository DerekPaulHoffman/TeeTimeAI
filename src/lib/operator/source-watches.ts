import type { Prisma } from "@prisma/client";
import { observedWatchPlans, type SourceEvidence } from "@/lib/automation/outdoor-source-evidence";
import { isDirectoryBarrier, outdoorWatchVersion, readSourceWatches, type DisplayWatch } from "@/lib/automation/outdoor-watch";
import { omahaReaderHistory } from "@/lib/local-reader/outdoor-directory";
import { outdoorSeasonStatus } from "@/lib/automation/outdoor-season-review";
import { parkedBookingPauses } from "@/lib/automation/outdoor-parked-watch";

// Use the same scheduler evidence in the inventory, aggregate reports and detail.
// A caller using a snapshot must supply that snapshot's client.
export async function loadOperatorSourceWatches(
  database: Pick<Prisma.TransactionClient, "automationRun" | "localReaderJob">,
  now: Date,
  courses: readonly { id: string; updatedAt: Date }[],
) {
  const report = await database.automationRun.findFirst({
    // An in-flight page may predate the latest published plan. Select the
    // latest one at the page's cutoff, just as the progress sampler does.
    where: { promptVersion: outdoorWatchVersion, status: "COMPLETED", outcome: "source_watch_planned",
      startedAt: { lte: now } },
    orderBy: [{ startedAt: "desc" }, { id: "desc" }],
    select: { completedAt: true, audit: true },
  });
  // The scheduler can publish a retry even if its finding was never saved.
  // Only show a check bound to the same course snapshot as the caller.
  const plan = readSourceWatches(report, now);
  const denied = courses.filter(course => {
    const watch = plan.get(course.id);
    return watch && +course.updatedAt <= watch.checked && isDirectoryBarrier(watch.reason);
  });
  const evidence = new Map<string, SourceEvidence>();
  const county = courses.filter(course => plan.get(course.id)?.reason==="COUNTY_PAGE_DENIED");
  const [verified, history] = await Promise.all([
    observedWatchPlans(database, plan, courses, denied.length || county.length ? evidence : undefined),
    denied.length ? omahaReaderHistory(database, now).catch(() => undefined) : undefined,
  ]);
  const display = new Map<string, DisplayWatch>(verified);
  // Only the combined observation proves a missing booking page. A
  // failed portal read may leave the same course-page diagnostic alone.
  for(const {id} of county) {
    const watch=verified.get(id);
    if(watch && evidence.get(id)?.kind==="countyProbe")display.set(id,{...watch,countyPortalMissing:true});
  }
  for (const course of denied) {
    const watch = verified.get(course.id);
    if (!watch) continue;
    const { previous, failures } = history??{};
    const row: DisplayWatch = { ...watch };
    if (previous && previous >= +course.updatedAt && previous < watch.checked) row.previousPauseAt = previous;
    // A different attempt (even on the same directory) cannot explain this check.
    const source = evidence.get(course.id);
    if (source?.kind==="directoryAccessNotice" && source.calendar) row.calendar=source.calendar;
    if (source?.kind === "directoryProbe") {
      const failure = failures?.get(source.job);
      if (failure && failure.observed === source.observed && failure.observed >= +course.updatedAt)
        row.readDiagnostic = failure.diagnostic;
    }
    display.set(course.id, row);
  }
  return display;
}

// The live pages can read the seasonal planner. The bounded campaign
// inspection uses loadOperatorSourceWatches with its narrower read contract.
export async function loadLiveOperatorSourceWatches(
  database: Pick<Prisma.TransactionClient, "automationRun" | "localReaderJob" | "$queryRaw">,
  now: Date,
  courses: readonly { id: string; updatedAt: Date }[],
) {
  const [display, seasons, pauses] = await Promise.all([
    loadOperatorSourceWatches(database, now, courses),
    outdoorSeasonStatus(database, courses.map(c=>c.id), now).catch(()=>undefined),
    parkedBookingPauses(database,courses,now).catch(()=>undefined),
  ]);
  for (const [id,row] of seasons?.notices ?? []) {
    if (display.has(id) || !courses.some(c => c.id === id && c.updatedAt.toISOString() === row.updated) ||
        (row.signal !== "COURSE_CLOSED" && row.signal !== "WINTER_SCHEDULE")) continue;
    // A recurring winter schedule is context for the provider's pause,
    // never a substitute for the independent booking-page observation.
    const pause=pauses?.get(id);
    if(row.ratesDay && pause?.providerPause && pause.incidentId===row.incident &&
        pause.revision===row.revision && pause.cycle===row.cycle) {
      display.set(id,{...pause,ratesDay:row.ratesDay,next:Math.min(pause.next,row.next)});
      continue;
    }
    display.set(id, { courseId:id, incidentId:row.incident, revision:row.revision, cycle:row.cycle,
      reason:"RECHECK_REOPENING", seasonal:row.signal, checked:row.checked, next:row.next,
      ...(row.ratesDay?{ratesDay:row.ratesDay}:{}) });
  }
  for(const [id,row] of pauses??[])if(!display.has(id)) {
    const retry=seasons?.retries.get(id);
    if(retry && retry.incident===row.incidentId && retry.revision===row.revision && retry.cycle===row.cycle &&
        retry.next<row.next && courses.some(c=>c.id===id && c.updatedAt.toISOString()===retry.updated)) {
      display.set(id,{...row,seasonRetry:retry.reason,next:retry.next});
    } else display.set(id,row);
  }
  return display;
}
