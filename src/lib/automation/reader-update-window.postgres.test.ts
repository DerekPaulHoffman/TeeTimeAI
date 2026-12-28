// @vitest-environment node
import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { freshMaintenanceHeartbeat, readerCalendarQueries } from "./reader-update-window";

const url = process.env.SIMULATOR_TEST_DATABASE_URL;

it.skipIf(!url)("finds the current Chrome heartbeat even when it lands after the desktop cutoff", async () => {
  const target = new URL(url!);
  if (!["localhost","127.0.0.1","[::1]"].includes(target.hostname) ||
      target.pathname !== "/simulator_preview" || url !== process.env.DATABASE_URL) {
    throw Error("Use an isolated local simulator database");
  }
  const rollback = new Error("rollback reader fixtures");
  const prefix = "reader-window-" + randomUUID();
  await expect(prisma.$transaction(async tx => {
    const [stamp] = await tx.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS "now"`;
    const desktop = new Date(+stamp.now - 1500);
    const { chrome } = readerCalendarQueries(desktop);
    const fixture = { ...chrome.where, capabilities: [] };
    const signed = new Date(+stamp.now - 300);
    await tx.localReaderAgent.createMany({ data: [
      { ...fixture, deviceId: prefix + "-stale", lastSeenAt: new Date(+stamp.now - 120001) },
      { ...fixture, deviceId: prefix + "-current", lastSeenAt: signed },
      { ...fixture, deviceId: prefix + "-wrong-build", lastSeenAt: stamp.now, buildId: "wrong-build" },
      { ...fixture, deviceId: prefix + "-wrong-version", lastSeenAt: stamp.now, readerVersion: "wrong-version" },
    ] });
    const latest = await tx.localReaderAgent.findFirst(chrome);
    const [clock] = await tx.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS "now"`;
    expect(latest?.lastSeenAt).toEqual(signed);
    expect(freshMaintenanceHeartbeat(latest, desktop)).toBe(false);
    expect(freshMaintenanceHeartbeat(latest, clock.now)).toBe(true);
    await tx.localReaderAgent.delete({ where: { deviceId: prefix + "-current" } });
    expect(freshMaintenanceHeartbeat(await tx.localReaderAgent.findFirst(chrome), clock.now)).toBe(false);
    throw rollback;
  }, { isolationLevel: "RepeatableRead" })).rejects.toThrow(rollback);
  expect(await prisma.localReaderAgent.count({ where: { deviceId: { startsWith: prefix } } })).toBe(0);
});
