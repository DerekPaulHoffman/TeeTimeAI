import { NextRequest } from "next/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { POST } from "./route";

const mocks = vi.hoisted(() => ({ findFirst: vi.fn(), start: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: { teeSearch: { findFirst: mocks.findFirst } } }));
vi.mock("@/lib/automation/search-scheduler", () => ({ startSearchSchedule: mocks.start }));
const searchId = "cmxnplsxo0000ok1500000000";
const test = { updatedAt: new Date(), alertEmail: "timing@example.org", user: { email: "timing@example.org" } };
function post(key = "test", body: object = { searchId }) {
  return POST(new NextRequest("https://example.org/api/automation/start-test-check",
    { method: "POST", headers: { "x-automation-key": key }, body: JSON.stringify(body) }));
}
beforeEach(() => { vi.stubEnv("AUTOMATION_API_KEY", "test"); vi.resetAllMocks(); });
afterEach(() => vi.unstubAllEnvs());
it("rejects missing authority and extra inputs before any lookup", async () => {
  expect((await post("wrong")).status).toBe(401);
  expect((await post("test", { searchId, email: test.alertEmail })).status).toBe(400);
  expect(mocks.findFirst).not.toHaveBeenCalled();
});
it("cannot start an existing customer alert or a different recipient", async () => {
  for (const row of [null, { ...test, alertEmail: "other@example.com" },
    { ...test, alertEmail: "a@other.test", user: { email: "a@other.test" } }]) {
    mocks.findFirst.mockResolvedValue(row);
    expect((await post()).status).toBe(409);
  }
  expect(mocks.start).not.toHaveBeenCalled();
});
it("starts only a fresh no-send test once under a version guard", async () => {
  vi.stubEnv("SIMULATOR_MODE_ENABLED", "true");
  mocks.findFirst.mockResolvedValue(test);
  mocks.start.mockResolvedValueOnce({ runId: "private" }).mockResolvedValueOnce({ outcome: "not_eligible" });
  const response = await post();
  expect(response.status).toBe(202);
  expect(await response.json()).toEqual({ started: true });
  expect(mocks.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({
    status: "ACTIVE", checkStatus: "IDLE", trafficClass: "TEST", syntheticMultiCycle: true, scheduleVersion: 0,
    mode: { in: ["OUTDOOR", "SIMULATOR"] },
    additionalEmails: { isEmpty: true }, createdAt: { gte: expect.any(Date), lte: expect.any(Date) },
  }) }));
  expect(mocks.start).toHaveBeenCalledWith(searchId, { expectedState: {
    observedAt: expect.any(Date), updatedAt: test.updatedAt, workflowRunId: null, checkStatus: "IDLE", scheduleVersion: 0,
  } });
  expect((await post()).status).toBe(409);
});
it("excludes simulators when the feature is disabled", async () => {
  vi.stubEnv("SIMULATOR_MODE_ENABLED", "false");
  mocks.findFirst.mockResolvedValue(null);
  expect((await post()).status).toBe(409);
  expect(mocks.findFirst).toHaveBeenCalledWith(expect.objectContaining({
    where: expect.objectContaining({ mode: "OUTDOOR", syntheticMultiCycle: true, trafficClass: "TEST" }),
  }));
  expect(mocks.start).not.toHaveBeenCalled();
});
