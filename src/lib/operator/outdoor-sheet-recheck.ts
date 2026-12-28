import type { Prisma } from "@prisma/client";
import { sheetRechecks } from "@/lib/automation/outdoor-sheet-recheck";
import { loadOperatorReaderReconfirmation, type ReconfirmationDatabase } from "./reader-reconfirmation";

type Database = ReconfirmationDatabase & Pick<Prisma.TransactionClient, "course">;
export async function currentReaderRechecks(db: Database, ids: string[], sheetIds: string[], now: Date) {
  const restored = new Set(ids);
  const [requests, scheduled] = await Promise.all([
    loadOperatorReaderReconfirmation(db, ids, now),
    sheetRechecks(db, sheetIds.filter(id => restored.has(id)), now),
  ]);
  return new Set([...requests, ...scheduled.pending]);
}
