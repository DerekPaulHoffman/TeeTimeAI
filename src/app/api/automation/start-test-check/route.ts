import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { assertAutomationRequest } from "@/lib/api/automation-auth";
import { startSearchSchedule } from "@/lib/automation/search-scheduler";
import { prisma } from "@/lib/prisma";
import { isSimulatorModeEnabled } from "@/lib/simulators/config";

// Time the deployed initial Workflow independently of the operator recovery
// cron. No caller-supplied recipients, alert creation, or replay of saved work.
export async function POST(request: NextRequest) {
  const error = assertAutomationRequest(request);
  if (error) return error;
  const body = z.object({ searchId: z.string().cuid() }).strict()
    .safeParse(await request.json().catch(() => null));
  if (!body.success) return NextResponse.json({ started: false }, { status: 400 });
  const now = new Date();
  const search = await prisma.teeSearch.findFirst({
    where: {
      id: body.data.searchId, trafficClass: "TEST", syntheticMultiCycle: true,
      mode: isSimulatorModeEnabled() ? { in: ["OUTDOOR", "SIMULATOR"] } : "OUTDOOR",
      createdAt: { gte: new Date(now.getTime() - 60_000), lte: now },
      status: "ACTIVE", checkStatus: "IDLE", scheduleVersion: 0, alertGeneration: 0,
      lastCheckedAt: null, workflowRunId: null, additionalEmails: { isEmpty: true },
    },
    select: { updatedAt: true, alertEmail: true, user: { select: { email: true } } },
  });
  if (!search?.alertEmail || !/^[^@\s]+@example\.(org|net|com)$/i.test(search.alertEmail) ||
      search.user.email !== search.alertEmail) {
    return NextResponse.json({ started: false }, { status: 409 });
  }
  const result = await startSearchSchedule(body.data.searchId, {
    expectedState: { scheduleVersion: 0, updatedAt: search.updatedAt, observedAt: now,
      checkStatus: "IDLE", workflowRunId: null },
  });
  const started = !("outcome" in result);
  return NextResponse.json({ started }, { status: started ? 202 : 409 });
}
