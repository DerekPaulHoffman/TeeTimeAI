// @vitest-environment node
import { createHmac, randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { expect, it, vi } from "vitest";
import { POST } from "@/app/api/course-discovery/public-calendars/route";
import { GET } from "@/app/api/courses/check-sessions/route";
import { prisma } from "@/lib/prisma";
import { browserFamily, calendars } from "./browser-calendar";
import { readBrowserCalendar } from "./browser-calendar-availability";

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
    try {
      const { id } = await prisma.courseOffering.create({
        data: {
          courseId: course.id,
          kind: "SIMULATOR",
          publicAccessStatus: "PUBLIC",
          bookingUrl,
          evidenceUrl: bookingUrl,
          verifiedAt: new Date(),
          providerFamilyKey: browserFamily,
          providerMetadata: { calendar: "anthony" },
          supportedDurationsMinutes: [60],
        },
      });
      expect((await post({ next: true }, randomUUID())).status).toBe(401);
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
      expect(await readBrowserCalendar(first, date, "America/New_York")).toBeNull();
      expect((await sessions()).status).toBe("UNAVAILABLE");
      await prisma.simulatorCalendar.update({ where: { offeringId: id }, data: { nextCheckAt: new Date() } });
      const second = await (await post({ next: true })).json();
      expect(second.job.leaseToken).not.toBe(job.leaseToken);
      expect((await post({ ...report, job: second.job })).status).toBe(200);
      const entry = await prisma.courseOffering.findUniqueOrThrow({ where: { id } });
      expect(entry.monitoringState).toBe("HEALTHY");
      const read = await readBrowserCalendar(entry, date, "America/New_York");
      expect(read?.slots.length).toBe(3);
      expect(await readBrowserCalendar({ ...entry, verifiedAt: new Date(0) }, date, "America/New_York")).toBeNull();
      const response = await sessions();
      expect(response.status).toBe("CHECKED");
      expect(response.sessions).toHaveLength(1);
      expect(response.sessions[0].bookingUrl).toBe(bookingUrl);
      expect((await sessions(job.dates[2])).status).toBe("UNAVAILABLE");
      const stale = new Date(Date.now() - 301000);
      await prisma.courseOffering.update({ where: { id }, data: { monitoringVerifiedAt: stale } });
      await prisma.simulatorCalendar.update({
        where: { offeringId: id },
        data: { observedAt: stale, nextCheckAt: stale },
      });
      expect((await sessions()).status).toBe("UNAVAILABLE");
      const next = await (await post({ next: true })).json();
      expect((await post({ ...report, job: next.job, result: { failure: "PAGE" } })).status).toBe(200);
      expect((await sessions()).status).toBe("UNAVAILABLE");
      expect((await prisma.simulatorCalendar.findUniqueOrThrow({ where: { offeringId: id } })).days).toBeNull();
    } finally {
      await prisma.course.delete({ where: { id: course.id } });
      vi.unstubAllEnvs();
    }
  },
  30000,
);
