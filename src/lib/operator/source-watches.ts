import type { Prisma } from "@prisma/client";
import { outdoorWatchVersion, readSourceWatches } from "@/lib/automation/outdoor-watch";

// Use the same scheduler evidence in the inventory, aggregate reports and detail.
// A caller using a snapshot must supply that snapshot's client.
export async function loadOperatorSourceWatches(
  database: Pick<Prisma.TransactionClient, "automationRun">,
  now: Date,
) {
  const report = await database.automationRun.findFirst({
    where: { promptVersion: outdoorWatchVersion, status: "COMPLETED", outcome: "source_watch_planned" },
    orderBy: [{ startedAt: "desc" }, { id: "desc" }],
    select: { completedAt: true, audit: true },
  });
  return readSourceWatches(report, now);
}
