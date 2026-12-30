import type { Prisma, PrismaClient } from "@prisma/client";
import { browserFamily, calendarLeaseMs } from "@/lib/simulators/browser-calendar";
import { getSimulatorOfferingSourceFingerprint } from "@/lib/simulators/source-fingerprint";

type Database = Pick<PrismaClient, "$transaction">;

// Prisma may load each relation with a separate SELECT. A calendar refresh
// updates both rows together, so the reader also needs one consistent view.
export function readSimulatorSnapshot(db: Database, where: Prisma.CourseOfferingWhereInput) {
  return db.$transaction(tx => tx.courseOffering.findMany({
    where,
    include: {
      course: { select: { timeZone: true, updatedAt: true } },
      simulatorSupportIncident: { select: { status: true } },
      publicCalendar: true,
    },
  }), { isolationLevel: "RepeatableRead", maxWait: 3000, timeout: 8000 });
}

type Offering = Awaited<ReturnType<typeof readSimulatorSnapshot>>[number];

function refreshing(row: Offering, now: number) {
  const state = row.publicCalendar;
  return row.monitoringMode === "AUTOMATIC" && row.providerFamilyKey === browserFamily &&
    row.monitoringState === "HEALTHY" && state?.offeringId === row.id && !state.failure &&
    state.leaseToken && state.leaseStartedAt && state.leaseExpiresAt &&
    +state.leaseStartedAt <= now && now < +state.leaseExpiresAt &&
    +state.leaseExpiresAt - +state.leaseStartedAt <= calendarLeaseMs &&
    state.leaseSource === getSimulatorOfferingSourceFingerprint(row);
}

export async function loadResponderSimulatorSnapshot(db: Database, ids: string[], waitForRefresh: boolean) {
  const where: Prisma.CourseOfferingWhereInput = {
    active: true, kind: "SIMULATOR",
    OR: [
      { id: { in: ids } },
      { monitoringMode: "AUTOMATIC", OR: [{ providerFamilyKey: browserFamily }, { publicCalendar: { isNot: null } }] },
    ],
  };
  const deadline = Date.now() + 6000;
  let rows = await readSimulatorSnapshot(db, where);
  // Only a scheduled report can wait. Release the transaction before
  // sleeping and always replace the entire snapshot, even on failure.
  if (waitForRefresh) {
    for (const delay of [1000, 2000, 3000]) {
      const now = Date.now();
      if (now >= deadline || !rows.some(row => ids.includes(row.id) && refreshing(row, now))) break;
      await new Promise(resolve => setTimeout(resolve, Math.min(delay, deadline - now)));
      rows = await readSimulatorSnapshot(db, where);
    }
  }
  return {
    rentals: rows.filter(row => ids.includes(row.id)),
    calendars: rows.filter(row => row.monitoringMode === "AUTOMATIC" &&
      (row.providerFamilyKey === browserFamily || row.publicCalendar)),
  };
}
