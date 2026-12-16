import { randomUUID } from "node:crypto";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { expandWeeklyAlertDates } from "@/lib/dates/weekly-alert-dates";
import { MAX_ALERT_DATES } from "@/lib/searches/alert-dates";
import { teeSearchInputSchema } from "@/lib/validation/search";
import { listFavorites, removeFavorite, saveFavorite } from "./favorites";

const url = process.env.FAVORITES_TEST_DATABASE_URL;
let db: PrismaClient;
vi.mock("@/lib/prisma", () => ({ get prisma() { return db; } }));
const prefix = `favorite-${randomUUID()}`;
const coordinates = { latitude: 41.24, longitude: -73.2 };

describe.skipIf(!url)("favorites in isolated Postgres", () => {
  beforeAll(async () => {
    const parsed = new URL(url!);
    if (!["127.0.0.1", "localhost"].includes(parsed.hostname) || parsed.pathname !== "/favorites") {
      throw new Error("Use a dedicated local favorites database");
    }
    db = new PrismaClient({ adapter: new PrismaPg({ connectionString: url! }) });
    await db.$connect();
  });
  afterEach(async () => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    const startsWith = prefix;
    await db.teeSearch.deleteMany({ where: { userId: { startsWith } } });
    await db.user.deleteMany({ where: { id: { startsWith } } });
    await db.course.deleteMany({ where: { OR: [{ id: { startsWith } }, { googlePlaceId: { startsWith } }] } });
    await db.googlePlaceReview.deleteMany({ where: { googlePlaceId: { startsWith } } });
  });
  afterAll(async () => { await db?.$disconnect(); });

  async function owner() {
    const id = prefix + randomUUID();
    await db.user.create({ data: { id, clerkUserId: id, email: "golfer@example.invalid" } });
    return id;
  }

  it.each(["single", "multiple", "weekly"])("keeps owner favorites separate and preserves every %s date's rankings after unstarring", async mode => {
    const [a, b] = await Promise.all([owner(), owner()]);
    const root = prefix + "-root", child = prefix + "-child", place = prefix + "-place";
    const bookingMetadata = { sharedFacility: { rootCourseId: root, courseIds: [root, child] } };
    await db.course.createMany({ data: [
      { id: root, googlePlaceId: place, name: "Hill Course", bookingMetadata, ...coordinates },
      { id: child, name: "Glen Course", bookingMetadata, ...coordinates }
    ] });
    await Promise.all([saveFavorite(a, { courseId: root }), saveFavorite(a, { googlePlaceId: place })]);
    await saveFavorite(a, { courseId: child });
    expect(await listFavorites(b)).toEqual([]);
    await saveFavorite(b, { courseId: root });
    await removeFavorite(b, child);
    const saved = await listFavorites(a);
    expect(saved).toHaveLength(2);
    expect(saved.every(c => c.googlePlaceId === place)).toBe(true);
    expect(saved[0]).not.toHaveProperty("bookingMetadata");
    expect(await db.teeSearch.count({ where: { userId: a } })).toBe(0);
    const { createTeeSearchForUser } = await import("@/lib/searches/service");
    const weekly = expandWeeklyAlertDates({ startDate: "2080-06-01", endDate: "2080-06-09", weekdays: [0, 6] },
      { min: "2080-05-01", maxDates: MAX_ALERT_DATES });
    if (!weekly.ok) throw new Error(weekly.error);
    const dates = mode === "weekly" ? weekly.selection.dates : mode === "multiple"
      ? ["2080-06-01", "2080-06-03", "2080-06-12"] : ["2080-06-01"];
    if (mode === "weekly") expect(dates).toEqual(["2080-06-01", "2080-06-02", "2080-06-08", "2080-06-09"]);
    const input = teeSearchInputSchema.parse({
      courses: [child, root].map((id, i) => ({ ...saved.find(c => c.courseId === id), rank: i + 1 })),
      date: dates[0], dates: mode === "single" ? undefined : dates,
      players: 2, startTime: "08:00", endTime: "12:00", alertEmail: "golfer@example.invalid"
    });
    await createTeeSearchForUser(a, input, "TEST");
    const readAlerts = () => db.teeSearch.findMany({
      where: { userId: a }, orderBy: { date: "asc" },
      select: { id: true, date: true, status: true, preferences: {
        select: { courseId: true, rank: true }, orderBy: { rank: "asc" }
      } }
    });
    const alerts = await readAlerts();
    expect(alerts.map(row => row.date.toISOString().slice(0, 10))).toEqual(dates);
    for (const row of alerts) {
      expect(row.preferences).toEqual([{ courseId: child, rank: 1 }, { courseId: root, rank: 2 }]);
    }
    await removeFavorite(a, root);
    await removeFavorite(a, root);
    expect((await listFavorites(a)).map(c => c.courseId)).toEqual([child]);
    expect((await listFavorites(b)).map(c => c.courseId)).toEqual([root]);
    expect(await readAlerts()).toEqual(alerts);
    await db.teeSearch.deleteMany({ where: { userId: a } });
    expect(await listFavorites(a)).toHaveLength(1);
    await db.user.delete({ where: { id: a } });
    expect(await listFavorites(a)).toEqual([]);
    expect(await listFavorites(b)).toHaveLength(1);
  }, 30000);

  it("confirms a new place on the server, reloads current layout, and prevents reuse after a private review", async () => {
    const id = await owner(), googlePlaceId = prefix + "-new";
    vi.stubEnv("GOOGLE_PLACES_API_KEY", "fixture");
    const lookup = vi.fn(async () => Response.json({
      id: googlePlaceId, displayName: { text: "Woodhaven Golf Course" }, location: coordinates,
      primaryType: "golf_course", types: ["golf_course"]
    }));
    vi.stubGlobal("fetch", lookup);
    const saved = await saveFavorite(id, { googlePlaceId });
    expect(saved).toMatchObject({ googlePlaceId, name: "Woodhaven Golf Course", publicAccessStatus: "PUBLIC" });
    await db.course.update({ where: { googlePlaceId }, data: { layoutHoleCounts: [9], layoutHolesVerifiedAt: new Date() } });
    expect(await listFavorites(id)).toMatchObject([{ layoutHoleCounts: [9] }]);
    await db.googlePlaceReview.create({ data: { googlePlaceId, name: "Woodhaven Golf Course", reviewedAt: new Date(),
      classification: "test", accessOverride: "VERIFIED_PRIVATE", evidenceUrl: "https://example.invalid" } });
    expect(await saveFavorite(id, { courseId: saved!.courseId! })).toBeNull();
    expect(await listFavorites(id)).toMatchObject([{ publicAccessStatus: "REVIEW_REQUIRED" }]);
    await removeFavorite(id, saved!.courseId!);
    expect(await listFavorites(id)).toEqual([]);
    expect(lookup).toHaveBeenCalledTimes(1);
  });

  it("rejects unknown or non-public identities without writing them", async () => {
    const id = await owner(), googlePlaceId = prefix + "-private";
    vi.stubEnv("GOOGLE_PLACES_API_KEY", "fixture");
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ id: googlePlaceId, types: ["golf_store"] })));
    expect(await saveFavorite(id, { googlePlaceId })).toBeNull();
    expect(await saveFavorite(id, { courseId: "missing" })).toBeNull();
    expect(await db.course.findUnique({ where: { googlePlaceId } })).toBeNull();
    expect(await listFavorites(id)).toEqual([]);
  });

  it("does not treat a pending simulator as an outdoor golf course", async () => {
    const id = await owner();
    const venue = await db.course.create({ data: {
      id: prefix + "-indoor", googlePlaceId: prefix + "-indoor-place", name: "Indoor Golf", ...coordinates,
      isPublic: null, offerings: { create: { kind: "SIMULATOR" } }
    } });
    expect(await saveFavorite(id, { courseId: venue.id })).toBeNull();
    expect(await listFavorites(id)).toEqual([]);
  });
});
