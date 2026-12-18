import { prisma } from "@/lib/prisma";
import { stopOwnedTeeSearchFromEmail } from "@/lib/searches/email-actions";
import { loadCoverage } from "@/lib/operator/coverage";
import { setTimeout as wait } from "node:timers/promises";
import { isForeupMetadata } from "@/lib/adapters/foreup";
import { readForeupStandardPublicSchedule } from "@/lib/automation/foreup-public-configuration";
import type { Prisma } from "@prisma/client";

const owner = "synthetic-outdoor-verification-v1";
const email = "outdoor-verification@example.org";
const args = process.argv.slice(2);
const apply = args.includes("--apply");
const responder = args.includes("--responder");
const names = args.filter((a) => !a.startsWith("--"));
const test = {
  trafficClass: "TEST",
  syntheticMultiCycle: true,
  mode: "OUTDOOR",
  alertEmail: email,
  user: { clerkUserId: owner, email },
} as const;

// Recheck only independently readable calendars. A catalog is selection
// evidence, never a repair. Only the deployed workflow can restore monitoring.
async function reviewCandidates(db: Pick<Prisma.TransactionClient, "$queryRaw">) {
  return db.$queryRaw<{ id: string; name: string; timeZone: string; bookingMetadata: unknown }[]>`
    SELECT c.id,c.name,c."timeZone",c."bookingMetadata"
    FROM "Course" c JOIN "CourseSupportIncident" i ON i."courseId"=c.id
    WHERE c."isPublic" AND c."automationEligibility"='ALLOWED' AND c."automationReason"='NONE'
      AND c."monitoringMode"='AUTOMATIC' AND c."bookingMethod"='PUBLIC_ONLINE'
      AND c."providerFamilyKey"='FOREUP' AND c."detectedPlatform"='FOREUP'
      AND c."bookingMetadata"->>'scheduleId' IS NOT NULL
      AND i.status='AUTO_INVESTIGATING' AND i."engineeringOnly" AND i."activeBatchId" IS NULL
      AND i."activeRealSearchCount"=0 AND i."nextAttemptAt" <= (now() AT TIME ZONE 'UTC')
      AND i.resolution IS NULL AND i."decisionAt" IS NULL AND i."resolvedAt" IS NULL
      AND EXISTS (SELECT FROM "CourseOffering" o WHERE o."courseId"=c.id AND o.active
        AND o.kind='OUTDOOR' AND o."publicAccessStatus"='PUBLIC')
      AND NOT EXISTS (SELECT FROM "CourseOffering" o WHERE o."courseId"=c.id AND o.active AND o.kind!='OUTDOOR')
      AND NOT EXISTS (SELECT FROM "CoursePreference" p JOIN "TeeSearch" t ON t.id=p."teeSearchId"
        WHERE p."courseId"=c.id AND (t.status IN ('ACTIVE','PAUSED') OR
          (t."trafficClass"='TEST' AND t."createdAt" > (now() AT TIME ZONE 'UTC') - interval '12 hours')))
      AND NOT EXISTS (SELECT FROM "AutomationRun" a WHERE a.status='RUNNING'
        AND a."promptVersion"='course-support-course-dispatch-v1' AND a.audit->'target'->>'courseId'=c.id)
    ORDER BY (c."stateCode"='CT') DESC NULLS LAST, i."updatedAt", c.id LIMIT 10`;
}

async function main() {
  if (
    !process.env.DATABASE_URL ||
    args.some((a) => a.startsWith("--") && a !== "--apply" && a !== "--responder")
  )
    throw Error("Check database and arguments");
  const now = new Date();
  const approved = new Set<string>();
  if (responder) {
    const date = new Date(now.toISOString().slice(0, 10) + "T00:00:00Z");
    date.setUTCDate(date.getUTCDate() + 1);
    for (const c of await reviewCandidates(prisma)) {
      if (names.length && !names.includes(c.name)) continue;
      const m = c.bookingMetadata;
      if (!isForeupMetadata(m)) continue;
      try {
        const schedule = await readForeupStandardPublicSchedule({
          bookingUrl: m.bookingBaseUrl, courseName: c.name, timeZone: c.timeZone,
          scheduleId: m.scheduleId, bookingClassId: m.bookingClassId, date,
        });
        if (schedule) approved.add(c.id);
      } catch {
        // A disabled calendar or maintenance page cannot prove a provider read.
        continue;
      }
      if (approved.size >= 5) break;
    }
    if (!approved.size && !names.length) {
      console.log({ apply, courses: [] });
      return;
    }
    if (apply && !names.length) throw Error("Review the exact responder names before applying");
  }
  const { rows } = await loadCoverage(now);
  const eligible = new Set(
    (
      await prisma.courseOffering.findMany({
        where: {
          kind: "OUTDOOR",
          active: true,
          publicAccessStatus: "PUBLIC",
          course: {
            isPublic: true,
            OR: [
              { supportIncident: null },
              { supportIncident: { activeBatchId: null } },
            ],
          },
        },
        select: { courseId: true },
      })
    ).map((o) => o.courseId),
  );
  const available = rows.filter(
    (r) =>
      eligible.has(r.id) &&
      (!responder || approved.has(r.id)) &&
      r.mode === "OUTDOOR" &&
      r.access === "PUBLIC" &&
      r.active === 0,
  );
  const oldest = (a: (typeof rows)[number], b: (typeof rows)[number]) =>
    (a.testing?.getTime() ?? 0) - (b.testing?.getTime() ?? 0);
  const picks = names.length
    ? available.filter((r) => names.includes(r.name))
    : responder ? available : [
        ...available
          .filter((r) => r.demand > 0)
          .sort(oldest)
          .slice(0, 3),
        ...available
          .filter((r) => !r.demand)
          .sort(oldest)
          .slice(0, 2),
      ];
  if (
    !picks.length ||
    picks.length > 5 ||
    (names.length &&
      (picks.length !== names.length ||
        names.some((n) => picks.filter((p) => p.name === n).length !== 1)))
  )
    throw Error(
      "Supply up to five unique public outdoor offerings without active demand",
    );
  const courses = await prisma.courseOffering.findMany({
    where: {
      courseId: { in: picks.map((r) => r.id) },
      kind: "OUTDOOR",
      active: true,
      publicAccessStatus: "PUBLIC",
      course: {
        isPublic: true,
        OR: [
          { supportIncident: null },
          { supportIncident: { activeBatchId: null } },
        ],
      },
    },
    select: { id: true, courseId: true },
  });
  console.log({ apply, courses: picks.map((r) => r.name) });
  if (courses.length !== picks.length)
    throw Error("Private, inactive or owned course. Refresh selection");
  if (!apply) return;
  const key = process.env.AUTOMATION_API_KEY?.trim();
  if (!key) throw Error("Missing automation key");
  const run = await prisma.$transaction(
    async (tx) => {
      if (responder) {
        const ready = new Set((await reviewCandidates(tx)).map(c => c.id));
        if (courses.some(c => !ready.has(c.courseId))) throw Error("Responder ownership or demand changed");
      }
      const user = await tx.user.upsert({
        where: { clerkUserId: owner },
        update: {},
        create: { clerkUserId: owner, email },
      });
      if (
        user.email !== email ||
        (await tx.teeSearch.count({
          where: { userId: user.id, status: "ACTIVE" },
        }))
      )
        throw Error("Test owner unavailable");
      // Use the same time source as the schedule, even with workstation clock drift.
      const [{ createdAt }] = await tx.$queryRaw<Array<{ createdAt: Date }>>`SELECT clock_timestamp() AS "createdAt"`;
      const date = new Date(
        createdAt.toISOString().slice(0, 10) + "T00:00:00Z",
      );
      date.setUTCDate(date.getUTCDate() + 1);
      return tx.teeSearch.create({
        data: {
          createdAt,
          userId: user.id,
          date,
          startTime: "06:00",
          endTime: "17:00",
          players: 2,
          mode: "OUTDOOR",
          trafficClass: "TEST",
          syntheticMultiCycle: true,
          alertEmail: email,
          additionalEmails: [],
          syntheticTestWindow: {
            schemaVersion: 1,
            alertGeneration: 0,
            activatedAt: createdAt.toISOString(),
            expiresAt: new Date(+createdAt + 15 * 60000).toISOString(),
          },
          preferences: {
            create: courses.map((o, i) => ({
              courseId: o.courseId,
              offeringId: o.id,
              rank: i + 1,
            })),
          },
        },
        select: { id: true, createdAt: true },
      });
    },
    { isolationLevel: "Serializable" },
  );
  let launched = false;
  try {
    await wait(1500);
    const response = await fetch(
      "https://teetimespot.com/api/automation/start-test-check",
      {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(30000),
        headers: {
          "Content-Type": "application/json",
          "x-automation-key": key,
        },
        body: JSON.stringify({ searchId: run.id }),
      },
    );
    if (response.status !== 202)
      throw Error("Test launch status " + response.status);
    launched = true;
    let previous = 0;
    while (Date.now() - run.createdAt.getTime() < 410000) {
      await wait(6000);
      const probes = await prisma.courseProbe.findMany({
        where: { teeSearchId: run.id },
        orderBy: { observedAt: "asc" },
        select: {
          courseId: true,
          observedAt: true,
          outcome: true,
          message: true,
        },
      });
      if (probes.length !== previous) {
        console.log(
          probes
            .slice(previous)
            .map((p) => [
              picks.find((r) => r.id === p.courseId)?.name,
              p.outcome,
              Math.round((+p.observedAt - +run.createdAt) / 1000),
              p.message?.startsWith("Booking for ") ? "release pending" : "",
            ]),
        );
        previous = probes.length;
      }
      if (
        courses.every(
          (o) => probes.filter((p) => p.courseId === o.courseId).length >= 2,
        )
      )
        break;
    }
  } finally {
    const current = await prisma.teeSearch.findFirstOrThrow({
      where: { ...test, id: run.id },
      select: { id: true },
    });
    await stopOwnedTeeSearchFromEmail(current.id, "cancelled", owner);
    const result = await prisma.teeSearch.findFirstOrThrow({
      where: { ...test, id: run.id },
      select: {
        status: true,
        checkStatus: true,
        emailDeliveries: { select: { status: true } },
        probes: {
          select: {
            courseId: true,
            outcome: true,
            message: true,
            runtimeVersion: true,
            rawSummary: true,
          },
        },
      },
    });
    console.log(
      result.status,
      result.checkStatus,
      "Notices",
      result.emailDeliveries.map((d) => d.status),
    );
    if (responder) {
      for (const pick of picks) {
        const observations = result.probes.filter(p => p.courseId === pick.id);
        console.log(pick.name, observations.length, observations.some(p =>
          (p.rawSummary as { reservationsPaused?: boolean } | null)?.reservationsPaused) ? "reservations paused" : "check results above");
      }
    }
    if (
      result.status === "ACTIVE" ||
      result.checkStatus !== "STOPPED" ||
      result.emailDeliveries.some((d) => d.status !== "SUPPRESSED")
    )
      throw Error("Check cleanup and delivery evidence");
    if (
      launched && !courses.every(
        (o) =>
          new Set(
            result.probes
              .filter((p) => p.courseId === o.courseId)
              .map((p) => p.runtimeVersion),
          ).size === 1 &&
          result.probes.filter(
            (p) =>
              p.courseId === o.courseId &&
              !!p.runtimeVersion &&
              !/^(Booking for |Based on recent releases, online tee times)/.test(
                p.message ?? "",
              ) &&
              ["MATCH_FOUND", "NO_MATCH"].includes(p.outcome),
          ).length >= 2,
      )
    )
      throw Error("Incomplete or unsuccessful observations");
  }
}
main()
  .catch((e) => {
    console.error(
      e instanceof Error ? e.message.split("\n").at(-1) : "Verification failed",
    );
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
