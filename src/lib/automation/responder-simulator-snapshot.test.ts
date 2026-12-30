import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { browserFamily, calendarLeaseMs } from "@/lib/simulators/browser-calendar";
import { getSimulatorOfferingSourceFingerprint } from "@/lib/simulators/source-fingerprint";
import { loadResponderSimulatorSnapshot } from "./responder-simulator-snapshot";

const now = Date.UTC(2026, 11, 30, 20, 59, 38);
const row = {
  id: "berlin", kind: "SIMULATOR", active: true, publicAccessStatus: "PUBLIC",
  bookingUrl: null, evidenceUrl: null, verifiedAt: new Date(now - 86400000),
  providerFamilyKey: browserFamily, providerMetadata: { calendar: "berlin" },
  maxPartySize: null, supportedDurationsMinutes: [60], bookingWindowDaysAhead: null,
  bookingReleaseTimeLocal: null, monitoringMode: "AUTOMATIC", monitoringState: "HEALTHY",
};
const source = getSimulatorOfferingSourceFingerprint(row);
const observedAt = new Date(now - 184000), leaseStartedAt = new Date(now - 4000);
const lease = {
  observedAt, sourceFingerprint: source, offeringId: row.id, leaseSource: source,
  leaseToken: "active", leaseStartedAt, leaseExpiresAt: new Date(+leaseStartedAt + calendarLeaseMs),
};
const active = { ...row, publicCalendar: lease, monitoringVerifiedAt: observedAt };
function database() {
  const findMany = vi.fn().mockResolvedValue([active]);
  const transaction = vi.fn(async read => read({ courseOffering: { findMany } }));
  const db = { $transaction: transaction } as unknown as Parameters<typeof loadResponderSimulatorSnapshot>[0];
  return { db, findMany, transaction };
}
beforeEach(() => { vi.useFakeTimers({ now }); });
afterEach(() => { vi.useRealTimers(); });

it("reads roster and fleet together and keeps their different membership rules", async () => {
  const { db, findMany, transaction } = database();
  const rental = { ...row, id: "other", publicCalendar: null, providerFamilyKey: "ACUITY" };
  const browser = { ...row, id: "new", publicCalendar: null };
  const manual = { ...active, id: "manual", monitoringMode: "MANUAL" };
  const linked = { ...active, id: "linked", providerFamilyKey: "OTHER" };
  findMany.mockResolvedValue([active, rental, browser, manual, linked]);
  const ids = [row.id, "other", "manual"];
  const result = await loadResponderSimulatorSnapshot(db, ids, false);
  expect(result.rentals).toEqual([active, rental, manual]);
  expect(result.calendars).toEqual([active, browser, linked]);
  expect(result.rentals[0]).toBe(result.calendars[0]);
  expect(transaction).toHaveBeenCalledExactlyOnceWith(expect.any(Function),
    expect.objectContaining({ isolationLevel: "RepeatableRead" }));
  expect(findMany).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ where: {
    kind: "SIMULATOR", active: true, OR: [{ id: { in: ids } },
      { monitoringMode: "AUTOMATIC", OR: [{ providerFamilyKey: browserFamily }, { publicCalendar: { isNot: null } }] }],
  } }));
});

it.each([true, false])("uses the whole committed refresh including a failure (success %s)", async success => {
  const { db, findMany, transaction } = database();
  const completed = { ...active, monitoringState: success ? "HEALTHY" : "DEGRADED_RETRYING",
    monitoringVerifiedAt: success ? leaseStartedAt : observedAt,
    publicCalendar: { ...lease, leaseToken: null, observedAt: leaseStartedAt, failure: success ? null : "READ_FAILED" } };
  findMany.mockImplementation(async () => Date.now() - now < 5000 ? [active] : [completed]);
  const snapshot = loadResponderSimulatorSnapshot(db, [row.id], true);
  await vi.advanceTimersByTimeAsync(6000);
  expect(await snapshot).toEqual({ rentals: [completed], calendars: [completed] });
  expect(transaction).toHaveBeenCalledTimes(4);
});

it("bounds a stalled lease without turning it into an observation", async () => {
  const { db, transaction } = database();
  const snapshot = loadResponderSimulatorSnapshot(db, [row.id], true);
  await vi.advanceTimersByTimeAsync(6000);
  expect(await snapshot).toEqual({ rentals: [active], calendars: [active] });
  expect(transaction).toHaveBeenCalledTimes(4);
  expect(vi.getTimerCount()).toBe(0);
});

it("skips unrelated, failed, expired and mismatched claims", async () => {
  for (const change of [{ leaseSource: "other" }, { leaseToken: null }, { failure: "READ_FAILED" },
    { leaseStartedAt: new Date(now + 1000) }, { leaseExpiresAt: new Date(now) },
    { leaseExpiresAt: new Date(now + calendarLeaseMs) }, { offeringId: "other" }]) {
    const { db, findMany } = database();
    findMany.mockResolvedValue([{ ...active, publicCalendar: { ...lease, ...change } }]);
    await loadResponderSimulatorSnapshot(db, [row.id], true);
    expect(findMany).toHaveBeenCalledTimes(1);
  }
  const { db, findMany } = database();
  await loadResponderSimulatorSnapshot(db, ["unrelated"], true);
  expect(findMany).toHaveBeenCalledTimes(1);
});
