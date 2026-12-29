import type { Prisma } from "@prisma/client";
import { observedWatchPlans } from "@/lib/automation/outdoor-source-evidence";
import { outdoorWatchVersion, readSourceWatches, type DisplayWatch } from "@/lib/automation/outdoor-watch";
import { previousOmahaPause } from "@/lib/local-reader/outdoor-directory";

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
    return watch && +course.updatedAt <= watch.checked &&
      (watch.reason === "DIRECTORY_READ_DENIED" || watch.reason === "DIRECTORY_SERVER_DENIED");
  });
  const [verified, previous] = await Promise.all([
    observedWatchPlans(database, plan, courses),
    denied.length ? previousOmahaPause(database, now).catch(() => undefined) : undefined,
  ]);
  const display = new Map<string, DisplayWatch>(verified);
  if (previous) for (const course of denied) {
    const watch = verified.get(course.id);
    if (watch && previous >= +course.updatedAt && previous < watch.checked)
      display.set(course.id, { ...watch, previousPauseAt: previous });
  }
  return display;
}
