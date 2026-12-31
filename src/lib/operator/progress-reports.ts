import { progressSampleAt, progressVersion } from "@/lib/automation/responder-progress";
import { prisma } from "@/lib/prisma";

// One request-local read supplies both the overview and its simulator
// evidence. The responder tab only needs the latest report.
export async function loadProgressReports(now: Date, take: 1 | 2 = 2) {
  const start = Date.now();
  const reports = await prisma.automationRun.findMany({
    where: { promptVersion: progressVersion, status: "COMPLETED" },
    orderBy: [{ startedAt: "desc" }, { id: "desc" }], take,
    select: { startedAt: true, completedAt: true, audit: true },
  });
  const latest = progressSampleAt(reports[0], +now, { start, end: Date.now() });
  return { latest, previous: latest ? progressSampleAt(reports[1], latest.checked) : null };
}

export type ProgressReports = Promise<Awaited<ReturnType<typeof loadProgressReports>> | null>;
