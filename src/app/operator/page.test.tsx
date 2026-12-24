import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { summarizeCourseInventory } from "@/lib/operator/course-status";
import { loadOperatorOverview, type OperatorOverview } from "@/lib/operator/overview";
import OperatorPage from "./page";

vi.mock("@clerk/nextjs/server", () => ({ auth: async () => ({ userId: "operator" }) }));
vi.mock("@/lib/operator/auth", () => ({ getCurrentOperator: async () => ({ email: "test@example.invalid" }) }));
vi.mock("@/lib/env", () => ({ hasClerkConfig: () => true }));
vi.mock("@/lib/operator-notifications/config", () => ({ getOperatorNotificationConfig: () => null }));
vi.mock("@/lib/prisma", () => ({ prisma: { automationRun: { findFirst: async () => null } } }));
vi.mock("@/lib/operator/overview", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/operator/overview")>(),
  loadOperatorOverview: vi.fn()
}));

type Worker = OperatorOverview["operations"]["workers"][number];
const now = new Date("2026-12-24T20:00:00Z");
const prior = new Date(+now - 300_000);
const worker: Worker = {
  workerKey: "course-support-responder",
  desiredState: "ACTIVE",
  graceSeconds: 180,
  monitoringStartedAt: prior,
  lastCompletedAt: prior,
  lastHeartbeatAt: prior,
  nextExpectedAt: new Date(+now + 300_000),
  lastOutcome: "completed",
  overdueSince: null,
  runtimeVersion: null
};
async function show(patch: Partial<Worker> | null) {
  vi.mocked(loadOperatorOverview).mockResolvedValueOnce({
    generatedAt: now, range: { days: 7 }, dailyActivity: [], incidents: [], resolvedIncidents: [],
    courseFleet: { courses: [], counts: summarizeCourseInventory([]) },
    health: { unresolvedFeedbackCount: 0 },
    operations: {
      workers: patch ? [{ ...worker, ...patch }] : [], recentRuns: [],
      activeSearches: { public: 0, test: 0 }, pendingDeliveries: 0
    }
  } as unknown as OperatorOverview);
  render(await OperatorPage({ searchParams: Promise.resolve({ tab: "responder" }) }));
  return screen.getByRole("link", { name: /^Responder / }).textContent;
}

afterEach(cleanup);

it("shows the latest signal separately from completion and ignores a stale overdue flag", async () => {
  const summary = await show({ lastHeartbeatAt: now, overdueSince: prior });
  expect(summary).toMatch(/Scheduled · Last completed Dec 24, 2:55 PM EST · Last signal Dec 24, 3:00 PM EST · Next expected Dec 24, 3:05 PM EST/);
  expect(screen.getByText("Scheduled")).toBeTruthy();
});

it("distinguishes a due worker from an overdue worker before the next health sweep", async () => {
  expect(await show({ nextExpectedAt: now })).toContain("Due now");
  cleanup();
  const summary = await show({ nextExpectedAt: new Date(+now - 180_000), lastOutcome: "run_failed" });
  expect(summary).toContain("Overdue · Last failed");
  expect(screen.getByText("Overdue").closest(".is-warning")).toBeTruthy();
});

it("avoids promising another run while paused or when worker evidence is missing", async () => {
  const summary = await show({ desiredState: "PAUSED", overdueSince: prior, lastOutcome: "paused_by_control_plane" });
  expect(summary).toContain("Paused");
  expect(summary).not.toContain("Last completed");
  expect(summary).not.toContain("Next expected");
  cleanup();
  expect(await show(null)).toBe("Responder health unavailable");
});

it("keeps Chrome signals distinct from a completed calendar check", async () => {
  await show({ workerKey: "local-tee-time-reader", lastOutcome: "reader_heartbeat" });
  expect(screen.getByText(/^Last signal Dec 24, 2:55 PM EST/)).toBeTruthy();
  expect(screen.queryByText(/^Last completed/)).toBeNull();
});
