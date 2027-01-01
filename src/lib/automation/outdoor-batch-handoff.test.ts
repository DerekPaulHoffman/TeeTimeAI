// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { scheduledOutdoorSearch } from "./outdoor-recovery";
import { outdoorVerificationEmail } from "./outdoor-verification-owner";

const { db, tx, venues, run, receive, rows } = vi.hoisted(() => {
  const venues = ["North", "South"].map((name, i) => ({
    id: "c" + String(i).repeat(24), name, mode: "OUTDOOR", access: "PUBLIC", active: 0,
    website: null, detectedBookingUrl: null, family: "FOREUP", timeZone: "America/New_York",
    bookingMetadata: { scheduleId: 10 + i, bookingBaseUrl: "https://foreupsoftware.com/index.php/booking/1234" },
  }));
  const run = { id: "c" + "a".repeat(24), createdAt: new Date("2027-01-01T12:00:00Z") };
  const runtimeVersion = "a".repeat(40);
  const rows = [1, 2].map(i => {
    const observedAt = new Date(+run.createdAt + i * 1000);
    return {
      courseId: venues[1].id, teeSearchId: run.id, automationRunId: "check-" + i,
      automationRun: { status: "COMPLETED", runtimeVersion }, runtimeVersion, observedAt, outcome: "NO_MATCH",
      rawSummary: { providerExecution: "RUNNABLE_PROVIDER_CHECK", providerObservedAt: observedAt.toISOString(),
        publicAvailability: { date: "2027-01-02", confirmedAt: observedAt.toISOString(), times: [] } },
    };
  });
  const tx = {
    $queryRaw: vi.fn(), user: { upsert: vi.fn() }, teeSearch: { count: vi.fn(), create: vi.fn() },
  };
  const db = {
    $transaction: (fn: (tx: unknown) => Promise<unknown>) => fn(tx),
    $queryRaw: vi.fn(), courseOffering: { findMany: vi.fn() }, courseProbe: { findMany: vi.fn() },
    teeSearch: { count: vi.fn(), findFirst: vi.fn(), findFirstOrThrow: vi.fn() },
  };
  return { db, tx, venues, run, rows, receive: vi.fn() };
});

vi.mock("@/lib/prisma", () => ({ prisma: db }));
vi.mock("node:fs", async original => ({ ...await original<typeof import("node:fs")>(), readFileSync: () => "[]" }));
vi.mock("node:timers/promises", () => ({ setTimeout: vi.fn(async () => undefined) }));
vi.mock("@/lib/automation/outdoor-opening-check", () => ({ dueOpeningChecks: async () => [] }));
vi.mock("@/lib/automation/reviewed-outdoor-round", () => ({ reviewedCalendars: async () => [] }));
vi.mock(import("./foreup-public-configuration"), async original => ({
  ...await original(), readForeupStandardPublicSchedule: vi.fn().mockResolvedValue({}),
}));
vi.mock("@/lib/operator/coverage", () => ({ loadCoverage: async () => ({ rows: venues }) }));
vi.mock("@/lib/searches/email-actions", () => ({ stopOutdoorVerification: async () => run }));

const original = { argv: process.argv, exitCode: process.exitCode, send: process.send };
beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(+run.createdAt + 3000);
  vi.stubEnv("DATABASE_URL", "postgresql://unused.invalid/fixture");
  vi.stubEnv("AUTOMATION_API_KEY", "test");
  vi.stubEnv("SCHEDULED_VERIFICATION", "1");
  vi.stubEnv("OUTDOOR_RECOVERY_IDS", venues.map(c => c.id).join(","));
  vi.stubEnv("OUTDOOR_OPENING_RELEASE", "");
  vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 202 })));
  process.argv = ["node", "fixture.ts", "--apply", "--responder", "--rotation", ...venues.map(c => c.name)];
  process.exitCode = 0;
  process.send = receive;
  db.teeSearch.count.mockResolvedValue(0);
  db.teeSearch.findFirst.mockResolvedValue(null);
  db.teeSearch.findFirstOrThrow.mockResolvedValue({ status: "CANCELLED", checkStatus: "STOPPED", emailDeliveries: [], probes: rows });
  db.courseProbe.findMany.mockResolvedValue(rows);
  db.$queryRaw.mockResolvedValue(venues);
  db.courseOffering.findMany.mockResolvedValue(venues.map(c => ({ courseId: c.id, id: "offer-" + c.id })));
  tx.teeSearch.count.mockResolvedValue(0);
  tx.teeSearch.create.mockResolvedValue(run);
  tx.user.upsert.mockResolvedValue({ id: "test-owner", email: outdoorVerificationEmail });
  tx.$queryRaw.mockResolvedValueOnce([{ createdAt: run.createdAt }]);
});

afterEach(() => {
  Object.assign(process, original);
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("keeps the surviving course's stopped receipt when its sibling is no longer eligible at commit", async () => {
  tx.$queryRaw.mockResolvedValueOnce(venues.slice(1));
  const { verifyOutdoor } = await import("../../../scripts/automation/verify-outdoor");
  await verifyOutdoor();
  expect(tx.teeSearch.create.mock.calls[0][0].data.preferences.create).toEqual([
    { courseId: venues[1].id, offeringId: "offer-" + venues[1].id, rank: 1 },
  ]);
  expect(scheduledOutdoorSearch(receive.mock.calls.map(([message]) => message), Number(process.exitCode))).toBe(run.id);
});

it("cannot start a test or issue a receipt when all courses lose eligibility", async () => {
  tx.$queryRaw.mockResolvedValueOnce([]);
  const { verifyOutdoor } = await import("../../../scripts/automation/verify-outdoor");
  await expect(verifyOutdoor()).rejects.toThrow("No eligible responder courses remain");
  expect(tx.teeSearch.create).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
  expect(receive).not.toHaveBeenCalled();
});

it("withholds the receipt if the surviving search is not stopped cleanly", async () => {
  tx.$queryRaw.mockResolvedValueOnce(venues.slice(1));
  db.teeSearch.findFirstOrThrow.mockResolvedValueOnce({ status: "ACTIVE", checkStatus: "CHECKING", emailDeliveries: [], probes: rows });
  const { verifyOutdoor } = await import("../../../scripts/automation/verify-outdoor");
  await expect(verifyOutdoor()).rejects.toThrow("Check cleanup and delivery evidence");
  expect(receive).not.toHaveBeenCalled();
});
