import { setTimeout as delay } from "node:timers/promises";
import type { Prisma } from "@prisma/client";

import sitemap from "@/app/sitemap";
import { prisma } from "@/lib/prisma";
import { connect, GoogleIssue, type googleSettings } from "./google";
import { prepareReport, recordInspection, reportSchema, type Report } from "./pages";

const version = "google-search-console-v1";
const dailyBudget = 1500;
const perRun = 400;
const leaseMs = 6 * 60_000;
type Reader = Awaited<ReturnType<typeof connect>>;

export function dayKey(now: Date) {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Los_Angeles" }).format(now);
}

export async function latestReport() {
  const row = await prisma.automationRun.findFirst({
    where: { promptVersion: version, auditSchemaVersion: 1 },
    orderBy: { startedAt: "desc" },
    select: { audit: true }
  });
  return row ? reportSchema.parse(row.audit) : null;
}

export async function inspectBatch(report: Report, api: Reader, save: () => Promise<void>, until: number) {
  report.issue = null;
  if (report.analytics !== "ready") {
    try {
      const traffic = await api.traffic(report.date);
      for (const page of report.pages) page.performance = traffic.get(page.url) ?? null;
      report.analytics = "ready";
    } catch (e) {
      report.analytics = "unavailable";
      if (e instanceof GoogleIssue && e.kind !== "temporary") throw e;
    }
  }

  const pending = report.pages.filter((p) => !p.attempted);
  const count = Math.min(pending.length, perRun, dailyBudget - report.reserved);
  for (let i = 0; i < count; i += 40) {
    if (Date.now() >= until) break;
    const chunk = pending.slice(i, Math.min(i + 40, count));
    // Reserve before calling Google. Even a process crash cannot reuse these calls.
    report.reserved += chunk.length;
    await save();
    for (let j = 0; j < chunk.length; j += 4) {
      if (Date.now() >= until) return;
      const start = Date.now();
      const failures = await Promise.all(
        chunk.slice(j, j + 4).map(async (p) => {
          try {
            recordInspection(p, await api.inspect(p.url), Date.now());
            return null;
          } catch (e) {
            return e instanceof GoogleIssue ? e.kind : "temporary";
          }
        })
      );
      if (failures.includes("quota")) throw new GoogleIssue("quota");
      if (failures.includes("access")) throw new GoogleIssue("access");
      if (failures.every(Boolean)) throw new GoogleIssue("temporary");
      // At most four calls every 600 ms across all workers for this scan.
      await delay(Math.max(0, 600 - (Date.now() - start)));
    }
  }
}

export async function scan(settings: NonNullable<ReturnType<typeof googleSettings>>) {
  const now = new Date();
  const date = dayKey(now);
  const id = version + "-" + date;
  const run = {
    id,
    promptVersion: version,
    kind: "MAINTENANCE" as const,
    heartbeatAt: now,
    startedAt: now
  };
  const created = await prisma.automationRun.createMany({ data: [run], skipDuplicates: true });
  if (!created.count) {
    const acquired = await prisma.automationRun.updateMany({
      where: {
        id,
        promptVersion: version,
        status: "RUNNING",
        heartbeatAt: { lt: new Date(+now - leaseMs) }
      },
      data: { heartbeatAt: now }
    });
    if (!acquired.count) return { status: "already running or finished" };
  }

  const last = await latestReport();
  const report = last?.date === date ? last : prepareReport(await sitemap(), date, last ?? undefined);
  const save = async (changes: Prisma.AutomationRunUpdateManyMutationInput = {}) => {
    const written = await prisma.automationRun.updateMany({
      where: { id, heartbeatAt: now, status: "RUNNING" },
      data: { audit: report, auditSchemaVersion: 1, ...changes }
    });
    if (!written.count) throw new Error("Scan lease lost");
  };

  try {
    await inspectBatch(report, await connect(settings), save, +now + 200_000);
  } catch (e) {
    report.issue = e instanceof GoogleIssue ? e.kind : "temporary";
  }
  const checked = report.pages.filter((p) => p.attempted).length;
  const complete = checked === report.pages.length;
  if (!complete && !report.issue && report.reserved >= dailyBudget) report.issue = "limit";
  const stop = complete || report.issue === "quota" || report.issue === "limit";
  const outcome = report.issue ?? (complete ? "complete" : "in progress");
  await save({
    status: complete ? "COMPLETED" : stop ? "FAILED" : "RUNNING",
    outcome: "Google Search Console: " + outcome,
    completedAt: stop ? new Date() : null
  });
  return { status: outcome, checked, total: report.pages.length, analytics: report.analytics };
}
