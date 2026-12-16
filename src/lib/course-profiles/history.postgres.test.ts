import { randomUUID } from "node:crypto";
import { PrismaClient, type Prisma } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { getCourseHistory } from "./history";

const url = process.env.COURSE_HISTORY_TEST_DATABASE_URL;
let db: PrismaClient;
vi.mock("@/lib/prisma", () => ({ get prisma() { return db; } }));

describe.skipIf(!url)("course history in isolated Postgres", () => {
  const prefix = randomUUID();
  const course = { id: prefix, timeZone: "America/New_York", countryCode: "US" };
  const now = new Date("2026-12-16T19:00:00Z");

  beforeAll(async () => {
    const parsed = new URL(url!);
    if (parsed.hostname !== "127.0.0.1" || parsed.pathname !== "/history") {
      throw new Error("Use a dedicated local history database");
    }
    db = new PrismaClient({ adapter: new PrismaPg({ connectionString: url! }) });
    await db.course.createMany({ data: [prefix, prefix + "-other"].map(id => ({
      ...course, id, name: "Local course", latitude: 41, longitude: -73
    })) });
  });

  afterAll(async () => {
    if (!db) return;
    await db.user.deleteMany({ where: { id: { startsWith: prefix } } });
    await db.course.deleteMany({ where: { id: { startsWith: prefix } } });
    await db.$disconnect();
  });

  async function observe(i: number, options: Partial<Prisma.TeeSearchUncheckedCreateInput> = {},
    courseId = prefix, email = "fixture@local.example") {
    const id = prefix + "-" + i;
    const date = new Date(Date.UTC(2026, 10, 7 + 7 * (i % 3)));
    await db.user.create({ data: { id, clerkUserId: id, email } });
    await db.teeSearch.create({ data: {
      id, userId: id, date, startTime: "08:00", endTime: "16:00",
      players: 1, trafficClass: "PUBLIC", status: "COMPLETED", ...options
    } });
    for (const j of [0, 1]) {
      const startsAt = new Date(+date + (15 + j) * 3600000 + i * 60000);
      const firstSeenAt = new Date(+startsAt - 3600000);
      const observedAt = new Date(+firstSeenAt + 11 * 60000);
      const key = { teeSearchId: id, courseId };
      await db.teeTimeMatch.create({ data: {
        ...key, startsAt, sourceId: "foreup-123-" + j, firstSeenAt,
        lastConfirmedAt: firstSeenAt, lastSeenAt: firstSeenAt, availabilityCycle: 2,
        availableSpots: 4, holes: 18, priceCents: 6100, bookingUrl: "https://local.example/"
      } });
      await db.courseProbe.create({ data: {
        ...key, observedAt, outcome: j ? "MATCH_FOUND" : "NO_MATCH",
        rawSummary: { publicAvailability: {
          date: date.toISOString().slice(0, 10), confirmedAt: observedAt.toISOString(),
          times: j ? [{ startsAt: startsAt.toISOString(), availableSpots: 2 }] : []
        } }
      } });
    }
  }

  it("isolates real outdoor observations and counts repeat sightings at the same start", async () => {
    await observe(0, { trafficClass: "TEST" });
    await observe(1, { trafficClass: "AUTOMATION" });
    await observe(2, { trafficClass: "UNCLASSIFIED" });
    await observe(3, { syntheticMultiCycle: true });
    await observe(4, { syntheticTestWindow: { active: true } });
    await observe(5, { mode: "SIMULATOR" });
    await observe(6, {}, prefix + "-other");
    await observe(7, {}, prefix, "fixture@example.com");
    await observe(8, { alertEmail: "fixture+tts-stress-1@local.example" });
    expect(await getCourseHistory(course, now)).toEqual({ status: "sparse" });
    for (const i of [9, 10, 11]) await observe(i);
    const result = await getCourseHistory(course, now);
    expect(result).toMatchObject({
      status: "ready", firstSeen: { count: 6 }, eighteen: { typical: 6100 },
      foursomes: { typical: 1 }, repeats: { total: 3, count: 6 }
    });
    expect(JSON.stringify(result)).not.toMatch(/fixture|https|foreup|local\.example/);
  }, 15_000);
});
