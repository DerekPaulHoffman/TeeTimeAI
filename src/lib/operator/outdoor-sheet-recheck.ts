import type { Prisma } from "@prisma/client";
import { sheetRechecks } from "@/lib/automation/outdoor-sheet-recheck";
import { loadOperatorReaderReconfirmation, outdoorReaderReconfirmationCampaignStart, type ReconfirmationDatabase } from "./reader-reconfirmation";

export function recentRestorationIds(courses: readonly { id: string; providerFamilyKey: string; supportIncident: {
  status: string; resolution: string | null; resolvedAt: Date | null; engineeringOnly: boolean; activeRealSearchCount: number;
} | null }[], now: Date) {
  return courses.filter(({ supportIncident: i, providerFamilyKey }) => i?.status === "RESOLVED" && i.resolution === "MONITORING_RESTORED" &&
    i.activeRealSearchCount === 0 && i.resolvedAt && i.resolvedAt <= now &&
    (providerFamilyKey === "PUBLIC_SHEET" || +i.resolvedAt >= Date.parse(outdoorReaderReconfirmationCampaignStart)))
    .map(course => course.id);
}

type Database = ReconfirmationDatabase & Pick<Prisma.TransactionClient, "course">;
export async function currentReaderRechecks(db: Database, ids: string[], sheetIds: string[], now: Date,
  confirmed?: Map<string, {first: Date; last: Date}>) {
  const restored = new Set(ids);
  const [requests, scheduled] = await Promise.all([
    loadOperatorReaderReconfirmation(db, ids, now, confirmed),
    sheetRechecks(db, sheetIds.filter(id => restored.has(id)), now),
  ]);
  for (const id of scheduled.pending) confirmed?.delete(id);
  return new Set([...requests, ...scheduled.pending]);
}
