// @vitest-environment node
import { createHmac, randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { expect, it, vi } from "vitest";
import { POST } from "@/app/api/course-discovery/public-calendars/route";
import { GET } from "@/app/api/courses/check-sessions/route";
import { prisma } from "@/lib/prisma";
import { claimProviderRequestLease, GLOBAL_PROVIDER_REQUEST_KEY, releaseProviderRequestLease,
  tryBackgroundProviderRead,tryScheduledSimulatorResource } from "@/lib/automation/provider-request-lease";
import { browserFamily, calendars } from "./browser-calendar";
import { readBrowserCalendar } from "./browser-calendar-availability";
import { calendarFailureVersion } from "./browser-calendar-service";
import { calendarRestorationOutcome, calendarRestorationSchema, calendarRestorationVersion } from "./calendar-restoration";
import { calendarRecoveryVersion } from "./calendar-recovery";
import { firstReturnVersion, transitionVersion } from "./calendar-reader-transition";
import { calendarCoverageGapSchema, calendarCoverageGapVersion, hasCalendarCoverageGapSince } from "./calendar-coverage-gap";

const url = process.env.SIMULATOR_TEST_DATABASE_URL;
it.skipIf(!url)(
  "leases once, verifies signed results, and hides stale, superseded and failed dates",
  async () => {
    const target = new URL(url!);
    if (
      !["127.0.0.1", "localhost", "[::1]"].includes(target.hostname) ||
      target.pathname !== "/simulator_preview" ||
      url !== process.env.DATABASE_URL
    )
      throw Error("Use an isolated local simulator database");
    const device = randomUUID();
    vi.stubEnv("COURSE_DISCOVERY_DEVICE_TOKEN", device);
    vi.stubEnv("SIMULATOR_MODE_ENABLED", "true");
    const runtime = "d".repeat(40);
    vi.stubEnv("VERCEL_GIT_COMMIT_SHA", runtime);
    const path = "/api/course-discovery/public-calendars";
    const post = (data: unknown, token = device) => {
      const body = JSON.stringify(data);
      const stamp = String(Date.now());
      const signature = createHmac("sha256", token).update(["POST", path, stamp, body].join("\n")).digest("hex");
      return POST(
        new NextRequest("http://localhost" + path, {
          body,
          method: "POST",
          headers: {
            "x-local-reader-signature": signature,
            "x-local-reader-timestamp": stamp,
          },
        }),
      );
    };
    const bookingUrl = calendars.anthony.booking;
    const course = await prisma.course.create({ data: { name: "Isolated calendar", latitude: 42, longitude: -72 } });
    let offeringId:string|undefined;
    try {
      const { id } = await prisma.courseOffering.create({
        data: {
          courseId: course.id,
          kind: "SIMULATOR",
          publicAccessStatus: "PUBLIC",
          bookingUrl,
          evidenceUrl: bookingUrl,
          verifiedAt: new Date(Date.now() - 86400000),
          providerFamilyKey: browserFamily,
          providerMetadata: { calendar: "anthony" },
          supportedDurationsMinutes: [60],
        },
      });
      offeringId=id;
      const restorations=()=>prisma.automationRun.findMany({where:{promptVersion:calendarRestorationVersion,
        audit:{path:["offeringId"],equals:id}}});
      expect((await post({ next: true }, randomUUID())).status).toBe(401);
      const history = randomUUID();
      await prisma.providerRequestLease.create({data:{
        providerFamilyKey:GLOBAL_PROVIDER_REQUEST_KEY, slot:1, leaseToken:history,
        leaseExpiresAt:new Date(Date.now()+60000),
      }});
      try {
        expect(await (await post({ next: true })).json()).toEqual({job:null,retryCalendar:true});
        expect(await prisma.providerRequestLease.count({where:{providerFamilyKey:GLOBAL_PROVIDER_REQUEST_KEY,slot:0}})).toBe(0);
        expect(await prisma.simulatorCalendar.findUnique({where:{offeringId:id}})).toBeNull();
        const resource=()=>tryScheduledSimulatorResource("MINDBODY",async()=>true);
        expect((await tryBackgroundProviderRead("MINDBODY",async()=>true)).acquired).toBe(false);
        expect((await resource()).acquired).toBe(true);
        // Exercise the new transaction's actual database view in this
        // isolated, disposable database. No workflow or delivery is started.
        const user=await prisma.user.create({data:{clerkUserId:randomUUID(),email:"isolated@example.invalid"}});
        try {
          await prisma.teeSearch.create({data:{userId:user.id,date:new Date(Date.now()+86400000),
            startTime:"10:00",endTime:"12:00",players:1,status:"ACTIVE",trafficClass:"TEST"}});
          expect((await resource()).acquired).toBe(false);
        } finally {
          await prisma.teeSearch.deleteMany({where:{userId:user.id}});
          await prisma.user.delete({where:{id:user.id}});
        }
        expect((await resource()).acquired).toBe(true);
        expect(await prisma.providerRequestLease.count({where:{providerFamilyKey:GLOBAL_PROVIDER_REQUEST_KEY,slot:0}})).toBe(0);
      } finally {
        await prisma.providerRequestLease.deleteMany({where:{leaseToken:history}});
      }
      const { job } = await (await post({ next: true })).json();
      expect(job.offeringId).toBe(id);
      expect(await (await post({ next: true })).json()).toEqual({ job: null });
      const date = job.dates[1];
      const sessions = async (day = date) =>
        (
          await GET(
            new NextRequest(
              "http://localhost/api/courses/check-sessions?offeringId=" +
                id +
                "&date=" +
                day +
                "&startTime=08:00&endTime=10:00",
            ),
          )
        ).json();
      const report = {
        job,
        version: "c".repeat(40),
        result: {
          days: [
            {
              date,
              starts: [
                { time: "08:00", resource: "1703" },
                { time: "08:00", resource: "1704" },
                { time: "11:00", resource: "1704" },
              ],
            },
          ],
        },
      };
      expect((await post({ ...report, job: { ...job, leaseToken: randomUUID() } })).status).toBe(409);
      expect((await post(report)).status).toBe(200);
      expect((await post(report)).status).toBe(409);
      const first = await prisma.courseOffering.findUniqueOrThrow({ where: { id } });
      expect(first.monitoringState).toBe("VERIFYING");
      expect(first.monitoringVerifiedAt).toBeNull();
      const firstCalendar=await prisma.simulatorCalendar.findUniqueOrThrow({where:{offeringId:id}});
      expect(+firstCalendar.nextCheckAt-+firstCalendar.observedAt!).toBe(210000);
      expect(await readBrowserCalendar(first, date, "America/New_York")).toBeNull();
      expect((await sessions()).status).toBe("UNAVAILABLE");
      await prisma.simulatorCalendar.update({ where: { offeringId: id }, data: { nextCheckAt: new Date() } });
      const second = await (await post({ next: true })).json();
      expect(second.job.leaseToken).not.toBe(job.leaseToken);
      expect((await post({ ...report, job: second.job })).status).toBe(200);
      const entry = await prisma.courseOffering.findUniqueOrThrow({ where: { id } });
      expect(entry.monitoringState).toBe("HEALTHY");
      const healthyCalendar=await prisma.simulatorCalendar.findUniqueOrThrow({where:{offeringId:id}});
      expect(+healthyCalendar.nextCheckAt-+healthyCalendar.observedAt!).toBe(180000);
      const read = await readBrowserCalendar(entry, date, "America/New_York");
      expect(read?.slots.length).toBe(3);
      expect(await readBrowserCalendar({ ...entry, verifiedAt: new Date(0) }, date, "America/New_York")).toBeNull();
      const response = await sessions();
      expect(response.status).toBe("CHECKED");
      expect(response.sessions).toHaveLength(1);
      expect(response.sessions[0].bookingUrl).toBe(bookingUrl);
      expect((await sessions(job.dates[2])).status).toBe("UNAVAILABLE");
      const checkHistory = () => tryBackgroundProviderRead("CHRONOGOLF", async () => true);
      expect(await checkHistory()).toEqual({ acquired: true, value: true });
      await prisma.simulatorCalendar.update({ where: { offeringId: id },
        data: { nextCheckAt: new Date(Date.now() + 10_000) } });
      expect(await checkHistory()).toEqual({ acquired: false });
      await prisma.simulatorCalendar.update({ where: { offeringId: id }, data: { nextCheckAt: new Date() } });
      expect(await checkHistory()).toEqual({ acquired: false });
      const alert = await claimProviderRequestLease("CHRONOGOLF");
      try {
        expect(alert?.globalSlot).toBe(0);
        const due = await (await post({ next: true })).json();
        expect(due.job.offeringId).toBe(id);
        expect((await post({ ...report, job: due.job })).status).toBe(200);
      } finally {
        if (alert) await releaseProviderRequestLease(alert);
      }
      expect(await checkHistory()).toEqual({ acquired: true, value: true });
      const sampleBefore=new Date();
      const stale = new Date(Date.now() - 301000);
      await prisma.courseOffering.update({ where: { id }, data: { monitoringVerifiedAt: stale } });
      await prisma.simulatorCalendar.update({
        where: { offeringId: id },
        data: { observedAt: stale, nextCheckAt: stale },
      });
      expect(await checkHistory()).toEqual({ acquired: true, value: true });
      expect((await sessions()).status).toBe("UNAVAILABLE");
      const refresh = await (await post({ next: true })).json();
      expect((await post({ ...report, job: refresh.job })).status).toBe(200);
      const fresh=await prisma.courseOffering.findUniqueOrThrow({where:{id}});
      expect(fresh.monitoringState).toBe("HEALTHY");
      expect(fresh.lastFailureAt).toBeNull();
      expect((await sessions()).status).toBe("CHECKED");
      const gapRuns=await prisma.automationRun.findMany({where:{promptVersion:calendarCoverageGapVersion,
        audit:{path:["offeringId"],equals:id}},orderBy:{startedAt:"desc"}});
      expect(gapRuns).toHaveLength(1);
      const gap=calendarCoverageGapSchema.parse(gapRuns[0].audit);
      expect(gap.previousObservedAt).toBe(stale.toISOString());
      expect(gap.gapMilliseconds).toBeGreaterThanOrEqual(1000);
      const sampleAfter=new Date();
      expect(await hasCalendarCoverageGapSince(sampleBefore,sampleAfter)).toBe(true);
      expect(await hasCalendarCoverageGapSince(sampleAfter,new Date(+sampleAfter+1))).toBe(false);
      expect((await post({ ...report, job: refresh.job })).status).toBe(409);
      expect(await prisma.automationRun.count({where:{promptVersion:calendarCoverageGapVersion,
        audit:{path:["offeringId"],equals:id}}})).toBe(1);
      expect(await restorations()).toHaveLength(0);
      await prisma.courseOffering.update({ where: { id }, data: { monitoringVerifiedAt: stale } });
      await prisma.simulatorCalendar.update({where:{offeringId:id},data:{observedAt:stale,nextCheckAt:stale}});
      const next = await (await post({ next: true })).json();
      expect((await post({ ...report, job: next.job, result: { failure: "PAGE" } })).status).toBe(200);
      expect((await sessions()).status).toBe("UNAVAILABLE");
      expect((await prisma.simulatorCalendar.findUniqueOrThrow({ where: { offeringId: id } })).days).toBeNull();
      const failedCalendar=await prisma.simulatorCalendar.findUniqueOrThrow({where:{offeringId:id}});
      expect(+failedCalendar.nextCheckAt-+failedCalendar.observedAt!).toBe(210000);
      const recheck = async () => {
        await prisma.simulatorCalendar.update({ where: { offeringId: id }, data: { nextCheckAt: new Date() } });
        return (await (await post({ next: true })).json()).job;
      };
      expect((await post({ ...report, job: await recheck(), result: { failure: "TIMEOUT" } })).status).toBe(200);
      const before = Date.now();
      expect((await post({ ...report, job: await recheck() })).status).toBe(200);
      const verifying = await prisma.simulatorCalendar.findUniqueOrThrow({ where: { offeringId: id } });
      const returned=await prisma.automationRun.findMany({where:{promptVersion:firstReturnVersion,
        audit:{path:["offeringId"],equals:id}}});
      expect(returned).toMatchObject([{status:"COMPLETED",outcome:"calendar_first_return",
        startedAt:verifying.observedAt,audit:{readerVersion:verifying.readerVersion,offeringId:id}}]);
      expect(+verifying.nextCheckAt).toBeGreaterThanOrEqual(before + 60_000);
      expect(+verifying.nextCheckAt).toBeLessThanOrEqual(Date.now() + 60_000);
      expect((await sessions()).status).toBe("UNAVAILABLE");
      expect(await restorations()).toHaveLength(0);
      expect((await post({ ...report, job: await recheck() })).status).toBe(200);
      expect((await sessions()).status).toBe("CHECKED");
      const failures=await prisma.automationRun.findMany({ where: { promptVersion: calendarFailureVersion,
        audit: { path: ["offeringId"], equals: id } } });
      expect(failures).toMatchObject([
        { outcome: "public_calendar_read_failed", audit: { calendar: "anthony", failure: "PAGE" } },
      ]);
      const restored=await prisma.courseOffering.findUniqueOrThrow({where:{id}});
      const runs=await restorations();
      expect(runs).toHaveLength(1);
      expect(runs[0]).toMatchObject({runtimeVersion:runtime,startedAt:restored.monitoringVerifiedAt,
        status:"COMPLETED",outcome:calendarRestorationOutcome});
      expect(calendarRestorationSchema.parse(runs[0].audit)).toEqual({
        key:"anthony",offeringId:id,revision:restored.monitoringRevision,source:verifying.sourceFingerprint,
        date,version:report.version,previous:verifying.observedAt!.toISOString(),current:restored.monitoringVerifiedAt!.toISOString(),
        failure:"PAGE",failureRunId:failures[0].id,failureObservedAt:failures[0].startedAt.toISOString(),
        lastFailureAt:restored.lastFailureAt!.toISOString(),
      });
      expect((await post({ ...report, job: await recheck() })).status).toBe(200);
      const updatedReader="e".repeat(40);
      const change = {...report,version:updatedReader,job:await recheck()};
      expect((await post(change)).status).toBe(200);
      expect((await post(change)).status).toBe(409);
      expect((await post({...change,job:await recheck()})).status).toBe(200);
      const updates=await prisma.automationRun.findMany({where:{promptVersion:transitionVersion,
        audit:{path:["offeringId"],equals:id}}});
      expect(updates).toHaveLength(1);
      expect(updates[0]).toMatchObject({runtimeVersion:runtime,outcome:"calendar_reader_changed",
        audit:{previousVersion:report.version,readerVersion:updatedReader,observedAt:+updates[0].startedAt,
          lastFailure:+restored.lastFailureAt!}});
      expect(await restorations()).toHaveLength(1);
      expect(await prisma.simulatorSupportIncident.count({where:{offeringId:id}})).toBe(0);
      expect(await prisma.automationRun.count({where:{promptVersion:calendarRecoveryVersion,
        audit:{path:["offeringId"],equals:id}}})).toBe(0);
    } finally {
      if (offeringId) await prisma.automationRun.deleteMany({where:{promptVersion:{in:[calendarCoverageGapVersion,calendarFailureVersion,calendarRestorationVersion,transitionVersion,firstReturnVersion]},
        audit:{path:["offeringId"],equals:offeringId}}});
      await prisma.course.delete({ where: { id: course.id } });
      vi.unstubAllEnvs();
    }
  },
  30000,
);
