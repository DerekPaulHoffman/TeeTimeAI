import { Prisma } from "@prisma/client";

// Serialize membership changes before discovering siblings. A stop link and an
// edit that adds a date must agree about the entire set, even across workflows.
export async function lockAlertOwner(tx: Prisma.TransactionClient, userId: string) {
  await tx.$queryRaw(Prisma.sql`SELECT id FROM "User" WHERE id = ${userId} FOR UPDATE`);
}

export const groupTransactionOptions = { timeout: 30_000 };

export function groupMemberWhere(userId: string, id: string, alertGroupId?: string | null) {
  return alertGroupId ? { userId, alertGroupId } : { userId, id };
}
