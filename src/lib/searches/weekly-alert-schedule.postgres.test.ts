import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { NextRequest } from "next/server";
import { expect, it, vi } from "vitest";
import { getWorkflowMetadata } from "workflow";
import { createWorld, setWorld } from "workflow/runtime";

import { POST } from "@/app/api/searches/route";
import { PATCH } from "@/app/api/searches/[id]/route";
import { expandWeeklyAlertDates } from "@/lib/dates/weekly-alert-dates";
import { prisma } from "@/lib/prisma";
import { searchScheduleWorkflow } from "@/workflows/search-schedule";
import { MAX_ALERT_DATES } from "./alert-dates";

// Keep the actual routes, transactions, schedule launcher, Workflow handlers,
// leases and next-check calculation. No account, provider or email calls.
const owner = vi.hoisted(() => vi.fn());
const checks = vi.hoisted(() => new Map<string, string>());
vi.mock("@/lib/auth/current-user", () => ({ getRequiredAppUser: owner }));
vi.mock("@/lib/env", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/env")>(), hasClerkConfig: () => true
}));
vi.mock("next/server", async importOriginal => ({
  ...await importOriginal<typeof import("next/server")>(), after: vi.fn()
}));
vi.mock("@/lib/automation/search-check", () => ({
  runSearchCheck: async (searchId: string) => {
    checks.set(getWorkflowMetadata().workflowRunId, searchId);
    return { outcome: "success", availableMatches: 0, newlyAlertedMatches: 0, courseResults: [] };
  }
}));

const db = process.env.ALERT_DATES_TEST_DATABASE_URL;
const handlers = resolve("src/app/.well-known/workflow/v1");

it.skipIf(!db || process.env.WEEKLY_LOCAL_WORKFLOW !== "1").each(["OUTDOOR", "SIMULATOR"])(
  "persists and runs each weekly %s date on create and edit",
  async mode => {
    const url = new URL(db!);
    if (process.env.DATABASE_URL !== db || url.hostname !== "127.0.0.1" ||
        url.pathname !== "/alert_dates_test" || url.search) {
      throw new Error("Use an isolated loopback alert_dates_test database");
    }
    const dataDir = await mkdtemp(join(tmpdir(), "weekly-workflow-"));
    vi.stubEnv("WORKFLOW_TARGET_WORLD", "local");
    vi.stubEnv("WORKFLOW_LOCAL_DATA_DIR", dataDir);
    vi.stubEnv("RESEND_API_KEY", "");
    vi.stubEnv("SIMULATOR_MODE_ENABLED", "true");
    const world = createWorld();
    const key = randomUUID();
    try {
      if (!("registerHandler" in world) || typeof world.registerHandler !== "function") {
        throw new Error("Expected the local Workflow runtime");
      }
      setWorld(world);
      await world.start?.();
      // Vitest does not run the Next.js Workflow compiler. Use the compiler's
      // real entrypoints and the workflow ID from the same local build.
      const manifest = JSON.parse(await readFile(join(handlers, "manifest.json"), "utf8"));
      const { workflowId } = manifest.workflows["src/workflows/search-schedule.ts"].searchScheduleWorkflow;
      Object.assign(searchScheduleWorkflow, { workflowId });
      for (const [kind, folder] of [["workflow", "flow"], ["step", "step"]]) {
        const route = await import(join(handlers, folder, "route.js"));
        world.registerHandler(`__wkf_${kind}_`, route.POST);
      }

      const user = await prisma.user.create({ data: { clerkUserId: key, email: `${key}@example.test` } });
      owner.mockResolvedValue(user);
      const course = await prisma.course.create({ data: {
        googlePlaceId: key, name: "Weekly Test Course", isPublic: true,
        latitude: 41, longitude: -73, timeZone: "America/New_York"
      } });
      const offering = mode === "SIMULATOR" ? await prisma.courseOffering.create({ data: {
        courseId: course.id, kind: "SIMULATOR", publicAccessStatus: "UNVERIFIED", supportedDurationsMinutes: []
      } }) : null;
      const details = { mode, startTime: "09:00", endTime: "12:00", players: 2 };
      const weekends = [
        "2030-05-18", "2030-05-19", "2030-05-25", "2030-05-26",
        "2030-06-01", "2030-06-02", "2030-06-08", "2030-06-09",
        "2030-06-15", "2030-06-16", "2030-06-22", "2030-06-23"
      ];
      const previousRuns = new Set<string>();
      let id = "";
      for (const weekdays of [[6, 0], [0]]) {
        const expected = weekdays.length === 2 ? weekends : weekends.filter((_, i) => i % 2 === 1);
        const rule = expandWeeklyAlertDates({
          startDate: "2030-05-17", endDate: "2030-06-23", weekdays
        }, { min: "2030-05-16", maxDates: MAX_ALERT_DATES });
        if (!rule.ok) throw new Error(rule.error);
        const request = new NextRequest(`http://localhost/api/searches${id ? "/" + id : ""}`, {
          method: id ? "PATCH" : "POST",
          headers: { "x-tee-time-spot-traffic-class": "TEST", "x-tee-time-spot-synthetic-multi-cycle": "true" },
          body: JSON.stringify({
            ...details, ...rule.selection,
            ...(!id && { courses: [{ courseId: course.id, offeringId: offering?.id, name: course.name, rank: 1,
              latitude: course.latitude, longitude: course.longitude }] })
          })
        });
        const response = id ? await PATCH(request, { params: Promise.resolve({ id }) }) : await POST(request);
        const body = await response.json();
        expect(response.status, body.error).toBe(id ? 200 : 201);
        expect(body.schedule).toBeTruthy();
        id = body.search.id;
        const readRows = () => prisma.teeSearch.findMany({
          where: { userId: user.id, status: "ACTIVE" }, orderBy: { date: "asc" },
          include: { preferences: true }
        });
        const rows = await readRows();
        expect(rows.map(row => row.date.toISOString().slice(0, 10))).toEqual(expected);
        expect(rows[0].alertGroupId).toBeTruthy();
        expect(new Set(rows.map(row => row.alertGroupId)).size).toBe(1);
        for (const row of rows) {
          expect(row.mode).toBe(mode);
          expect(row.preferences.map(pref => pref.courseId)).toEqual([course.id]);
          expect(row.preferences[0].offeringId).toBe(offering?.id ?? null);
          expect(row.workflowRunId).toBeTruthy();
          const run = await world.runs.get(row.workflowRunId!);
          expect(run.workflowName).toBe(workflowId);
          expect(previousRuns.has(run.runId)).toBe(false);
          previousRuns.add(run.runId);
        }
        // A queued row alone doesn't prove that its own workflow checked the
        // right search and recorded a sleep for the next scheduled check.
        await expect.poll(async () => {
          const ready = await Promise.all((await readRows()).map(async row => {
            if (!row.workflowRunId || checks.get(row.workflowRunId) !== row.id ||
                row.checkStatus !== "WAITING" || !row.lastCheckedAt || !row.nextCheckAt ||
                row.nextCheckAt <= row.lastCheckedAt || row.checkLeaseToken) return false;
            const events = await world.events.list({ runId: row.workflowRunId });
            return events.data.some(event => event.eventType === "wait_created" &&
              event.eventData.resumeAt.getTime() === row.nextCheckAt!.getTime());
          }));
          return ready.filter(Boolean).length;
        }, { timeout: 15000 }).toBe(expected.length);
        console.info("Verified saved dates, local runs and next checks", mode, expected);
        expect(await prisma.searchEmailDelivery.count({ where: { teeSearchId: { in: rows.map(row => row.id) } } })).toBe(0);
      }
    } finally {
      await world.close?.();
      setWorld(undefined);
      checks.clear();
      vi.unstubAllEnvs();
      await prisma.user.deleteMany({ where: { clerkUserId: key } });
      await prisma.course.deleteMany({ where: { googlePlaceId: key } });
      await rm(dataDir, { recursive: true, force: true, maxRetries: 3 });
    }
  }, 45000
);
