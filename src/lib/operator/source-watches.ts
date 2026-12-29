import type { Prisma } from "@prisma/client";
import { observedWatchPlans } from "@/lib/automation/outdoor-source-evidence";
import { outdoorWatchVersion, readSourceWatches } from "@/lib/automation/outdoor-watch";

// Use the same scheduler evidence in the inventory, aggregate reports and detail.
// A caller using a snapshot must supply that snapshot's client.
export async function loadOperatorSourceWatches(
  database: Pick<Prisma.TransactionClient, "automationRun">,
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
  return observedWatchPlans(database, readSourceWatches(report, now), courses);
}
