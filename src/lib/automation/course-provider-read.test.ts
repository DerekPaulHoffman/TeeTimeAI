import { beforeEach, describe, expect, it, vi } from "vitest";

const adapterMocks = vi.hoisted(() => ({
  fetchAgilysysTeeSheet: vi.fn(),
  fetchCpsTeeSheet: vi.fn(),
  fetchChelseaTeeSheet: vi.fn(),
  fetchChronogolfSlots: vi.fn(),
  fetchClubCaddieTeeSheet: vi.fn(),
  fetchForeupTeeSheet: vi.fn(),
  fetchGolfBackTeeSheet: vi.fn(),
  fetchGolfNowTeeSheet: vi.fn(),
  fetchQuick18TeeSheet: vi.fn(),
  fetchGolfWithAccessTeeSheet: vi.fn(),
  fetchTeeItUpTeeSheet: vi.fn(),
  fetchTeesnapTeeSheet: vi.fn(),
  fetchWebTracTeeSheet: vi.fn(),
  fetchWhooshTeeSheet: vi.fn(),
  isAgilysysMetadata: vi.fn(),
  isCpsMetadata: vi.fn(),
  isChelseaMetadata: vi.fn(),
  isChronogolfMetadata: vi.fn(),
  isClubCaddieMetadata: vi.fn(),
  isForeupMetadata: vi.fn(),
  isGolfBackMetadata: vi.fn(),
  isGolfNowMetadata: vi.fn(),
  isQuick18Metadata: vi.fn(),
  isGolfWithAccessMetadata: vi.fn(),
  isTeeItUpMetadata: vi.fn(),
  isTeesnapMetadata: vi.fn(),
  isWebTracMetadata: vi.fn(),
  isWhooshMetadata: vi.fn()
}));

const capabilityMocks = vi.hoisted(() => ({
  resolveProviderCapability: vi.fn()
}));
const foreupPublicMocks = vi.hoisted(() => ({ readForeupStandardPublicSchedule: vi.fn() }));
const facilityMocks = vi.hoisted(() => ({ save: vi.fn() }));
vi.mock("@/lib/courses/detect-and-save-facility", () => ({ detectAndSaveFacilityCourses: facilityMocks.save }));
vi.mock("@/lib/automation/foreup-public-configuration", () => foreupPublicMocks);

vi.mock("@/lib/adapters/agilysys", () => ({
  fetchAgilysysTeeSheet: adapterMocks.fetchAgilysysTeeSheet,
  isAgilysysMetadata: adapterMocks.isAgilysysMetadata
}));
vi.mock("@/lib/adapters/cps", () => ({
  fetchCpsTeeSheet: adapterMocks.fetchCpsTeeSheet,
  isCpsMetadata: adapterMocks.isCpsMetadata
}));
vi.mock("@/lib/adapters/chelsea", () => ({
  fetchChelseaTeeSheet: adapterMocks.fetchChelseaTeeSheet,
  isChelseaMetadata: adapterMocks.isChelseaMetadata
}));
vi.mock("@/lib/adapters/chronogolf", () => ({
  fetchChronogolfSlots: adapterMocks.fetchChronogolfSlots,
  isChronogolfMetadata: adapterMocks.isChronogolfMetadata
}));
vi.mock("@/lib/adapters/clubcaddie", () => ({
  fetchClubCaddieTeeSheet: adapterMocks.fetchClubCaddieTeeSheet,
  isClubCaddieMetadata: adapterMocks.isClubCaddieMetadata
}));
vi.mock("@/lib/adapters/foreup", () => ({
  fetchForeupTeeSheet: adapterMocks.fetchForeupTeeSheet,
  isForeupMetadata: adapterMocks.isForeupMetadata
}));
vi.mock("@/lib/adapters/golfback", () => ({
  fetchGolfBackTeeSheet: adapterMocks.fetchGolfBackTeeSheet,
  isGolfBackMetadata: adapterMocks.isGolfBackMetadata
}));
vi.mock("@/lib/adapters/golfnow", () => ({
  fetchGolfNowTeeSheet: adapterMocks.fetchGolfNowTeeSheet,
  isGolfNowMetadata: adapterMocks.isGolfNowMetadata
}));
vi.mock("@/lib/adapters/quick18", () => ({
  fetchQuick18TeeSheet: adapterMocks.fetchQuick18TeeSheet,
  isQuick18Metadata: adapterMocks.isQuick18Metadata
}));
vi.mock("@/lib/adapters/golf-with-access", () => ({
  fetchGolfWithAccessTeeSheet: adapterMocks.fetchGolfWithAccessTeeSheet,
  isGolfWithAccessMetadata: adapterMocks.isGolfWithAccessMetadata
}));
vi.mock("@/lib/adapters/teeitup", () => ({
  fetchTeeItUpTeeSheet: adapterMocks.fetchTeeItUpTeeSheet,
  isTeeItUpMetadata: adapterMocks.isTeeItUpMetadata
}));
vi.mock("@/lib/adapters/teesnap", () => ({
  fetchTeesnapTeeSheet: adapterMocks.fetchTeesnapTeeSheet,
  isTeesnapMetadata: adapterMocks.isTeesnapMetadata
}));
vi.mock("@/lib/adapters/webtrac", () => ({
  fetchWebTracTeeSheet: adapterMocks.fetchWebTracTeeSheet,
  isWebTracMetadata: adapterMocks.isWebTracMetadata
}));
vi.mock("@/lib/adapters/whoosh", () => ({
  fetchWhooshTeeSheet: adapterMocks.fetchWhooshTeeSheet,
  isWhooshMetadata: adapterMocks.isWhooshMetadata
}));
vi.mock("@/lib/automation/provider-capabilities", () => capabilityMocks);

import {
  fetchCourseTeeSheet,
  type AutomationCourseProviderRead
} from "./course-provider-read";

const date = new Date("2026-07-24T00:00:00.000Z");
const metadata = { provider: "TEST", facilityId: "facility-1" };
const providerResult = {
  slots: [],
  targetDateStatus: "OPEN" as const,
  bookingWindowEvidence: null
};

function buildCourse(
  providerFamilyKey: string,
  overrides: Partial<AutomationCourseProviderRead> = {}
): AutomationCourseProviderRead {
  return {
    id: "course-1",
    name: "Test Golf Course",
    timeZone: "America/New_York",
    website: "https://course.example",
    detectedBookingUrl: "https://booking.example",
    providerFamilyKey,
    detectedPlatform: "CUSTOM",
    bookingMetadata: metadata,
    bookingWindowEvidenceUrl: null,
    ...overrides
  };
}

describe("fetchCourseTeeSheet", () => {
  it("validates the calendar but never exposes displayed times during a reservation pause", async () => {
    foreupPublicMocks.readForeupStandardPublicSchedule.mockResolvedValueOnce({ bookingClassId: 10638,
      calendarOnly: true, bookingBaseUrl: "https://foreupsoftware.com/index.php/booking/21519/8117#teetimes" });
    adapterMocks.fetchForeupTeeSheet.mockResolvedValueOnce({ slots: [{ availableSpots: 4 }],
      targetDateStatus: "OPEN", bookingWindowEvidence: null });
    expect(await fetchCourseTeeSheet(buildCourse("FOREUP"), date, 2, true))
      .toMatchObject({ slots: [], reservationsPaused: true });
    expect(adapterMocks.fetchForeupTeeSheet).toHaveBeenCalledWith(expect.objectContaining({
      requireMatchingIds: true, discoverBookingWindow: false
    }));
  });
  it("saves detected facility members after a successful ordinary read and returns their public card data", async () => {
    const detection = { method: "FOREUP_PUBLIC_CATALOG", courses: [{ key: "792" }, { key: "793" }] };
    foreupPublicMocks.readForeupStandardPublicSchedule.mockResolvedValueOnce({ bookingClassId: 4931,
      bookingBaseUrl: "https://foreupsoftware.com/index.php/booking/19021/792#/teetimes", detectedFacility: detection });
    facilityMocks.save.mockResolvedValueOnce([{ courseId: "course-1" }, { courseId: "other-course" }]);
    const result = await fetchCourseTeeSheet(buildCourse("FOREUP"), date, 2, false);
    expect(facilityMocks.save).toHaveBeenCalledWith("course-1", detection);
    expect(result).toMatchObject({ ...providerResult, facilityCourses: [{ courseId: "course-1" }, { courseId: "other-course" }] });
    expect(adapterMocks.fetchForeupTeeSheet.mock.invocationCallOrder[0]).toBeLessThan(facilityMocks.save.mock.invocationCallOrder[0]);
  });

  it.each([1, 2])("defers only eligible shared-facility detections from a successful provider read (members=%s)", async memberCount => {
    const detection = { method: "FOREUP_PUBLIC_CATALOG", courses: Array.from({ length: memberCount }, (_, index) => ({ key: String(792 + index) })) };
    foreupPublicMocks.readForeupStandardPublicSchedule.mockResolvedValueOnce({ bookingClassId: 4931,
      bookingBaseUrl: "https://foreupsoftware.com/index.php/booking/19021/792#/teetimes", detectedFacility: detection });
    const onSharedFacilityDetected = vi.fn();

    await expect(fetchCourseTeeSheet(buildCourse("FOREUP"), date, 2, false, { onSharedFacilityDetected })).resolves.toBe(providerResult);

    expect(facilityMocks.save).not.toHaveBeenCalled();
    if (memberCount === 2) expect(onSharedFacilityDetected).toHaveBeenCalledExactlyOnceWith("course-1", detection);
    else expect(onSharedFacilityDetected).not.toHaveBeenCalled();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    capabilityMocks.resolveProviderCapability.mockImplementation((course) => ({
      providerFamilyKey: course.providerFamilyKey
    }));
    adapterMocks.isAgilysysMetadata.mockReturnValue(true);
    adapterMocks.isCpsMetadata.mockReturnValue(true);
    adapterMocks.isChelseaMetadata.mockReturnValue(true);
    adapterMocks.isChronogolfMetadata.mockReturnValue(true);
    adapterMocks.isClubCaddieMetadata.mockReturnValue(true);
    adapterMocks.isForeupMetadata.mockReturnValue(true);
    adapterMocks.isGolfBackMetadata.mockReturnValue(true);
    adapterMocks.isGolfNowMetadata.mockReturnValue(true);
    adapterMocks.isQuick18Metadata.mockReturnValue(true);
    adapterMocks.isGolfWithAccessMetadata.mockReturnValue(true);
    adapterMocks.isTeeItUpMetadata.mockReturnValue(true);
    adapterMocks.isTeesnapMetadata.mockReturnValue(true);
    adapterMocks.isWebTracMetadata.mockReturnValue(true);
    adapterMocks.isWhooshMetadata.mockReturnValue(true);
    adapterMocks.fetchAgilysysTeeSheet.mockResolvedValue(providerResult);
    adapterMocks.fetchCpsTeeSheet.mockResolvedValue(providerResult);
    adapterMocks.fetchChelseaTeeSheet.mockResolvedValue(providerResult);
    adapterMocks.fetchChronogolfSlots.mockResolvedValue([]);
    adapterMocks.fetchClubCaddieTeeSheet.mockResolvedValue(providerResult);
    adapterMocks.fetchForeupTeeSheet.mockResolvedValue(providerResult);
    foreupPublicMocks.readForeupStandardPublicSchedule.mockResolvedValue({
      bookingClassId: 4931, bookingBaseUrl: "https://foreupsoftware.com/index.php/booking/19021/792#/teetimes"
    });
    adapterMocks.fetchGolfBackTeeSheet.mockResolvedValue(providerResult);
    adapterMocks.fetchGolfNowTeeSheet.mockResolvedValue(providerResult);
    adapterMocks.fetchQuick18TeeSheet.mockResolvedValue(providerResult);
    adapterMocks.fetchGolfWithAccessTeeSheet.mockResolvedValue(providerResult);
    adapterMocks.fetchTeeItUpTeeSheet.mockResolvedValue(providerResult);
    adapterMocks.fetchTeesnapTeeSheet.mockResolvedValue(providerResult);
    adapterMocks.fetchWebTracTeeSheet.mockResolvedValue(providerResult);
    adapterMocks.fetchWhooshTeeSheet.mockResolvedValue(providerResult);
  });

  it("does not turn an unverified ForeUP class into an empty tee sheet", async () => {
    foreupPublicMocks.readForeupStandardPublicSchedule.mockResolvedValueOnce(null);
    const course = buildCourse("FOREUP", { bookingMetadata: {
      scheduleId: 792, bookingBaseUrl: "https://foreupsoftware.com/index.php/booking/19021#/teetimes"
    } });
    await expect(fetchCourseTeeSheet(course, date, 2, false)).rejects.toThrow(/Public class could not be verified/u);
    expect(foreupPublicMocks.readForeupStandardPublicSchedule).toHaveBeenCalledWith({
      bookingUrl: course.bookingMetadata && (course.bookingMetadata as { bookingBaseUrl: string }).bookingBaseUrl,
      courseName: course.name, scheduleId: 792, bookingClassId: undefined, timeZone: course.timeZone, date,
    });
    expect(adapterMocks.fetchForeupTeeSheet).not.toHaveBeenCalled();
  });

  it("delegates to every supported provider with the original input shape", async () => {
    const evidenceUrl = "https://course.example/booking-policy";
    const foreupCourse = buildCourse("FOREUP", {
      bookingWindowEvidenceUrl: evidenceUrl
    });
    await expect(fetchCourseTeeSheet(foreupCourse, date, 3, true)).resolves.toBe(
      providerResult
    );
    expect(adapterMocks.fetchForeupTeeSheet).toHaveBeenCalledWith({
      courseId: "course-1",
      date,
      players: 3,
      metadata: { ...metadata, bookingClassId: 4931,
        bookingBaseUrl: "https://foreupsoftware.com/index.php/booking/19021/792#/teetimes",
        bookingWindowEvidenceUrl: evidenceUrl },
      discoverBookingWindow: true,
      requireMatchingIds: true
    });

    await expect(
      fetchCourseTeeSheet(buildCourse("TEEITUP"), date, 3, true)
    ).resolves.toBe(providerResult);
    expect(adapterMocks.fetchTeeItUpTeeSheet).toHaveBeenCalledWith({
      courseId: "course-1",
      date,
      players: 3,
      timeZone: "America/New_York",
      metadata
    });

    await expect(
      fetchCourseTeeSheet(buildCourse("CHRONOGOLF"), date, 3, true)
    ).resolves.toEqual({
      slots: [],
      targetDateStatus: "OPEN",
      bookingWindowEvidence: null
    });
    expect(adapterMocks.fetchChronogolfSlots).toHaveBeenCalledWith({
      courseId: "course-1",
      date,
      players: 3,
      metadata
    });

    await expect(fetchCourseTeeSheet(buildCourse("CPS"), date, 3, true)).resolves.toBe(
      providerResult
    );
    expect(adapterMocks.fetchCpsTeeSheet).toHaveBeenCalledWith({
      courseId: "course-1",
      date,
      players: 3,
      timeZone: "America/New_York",
      metadata,
      discoverBookingWindow: true
    });

    await expect(
      fetchCourseTeeSheet(buildCourse("CHELSEA"), date, 3, true)
    ).resolves.toBe(providerResult);
    expect(adapterMocks.fetchChelseaTeeSheet).toHaveBeenCalledWith({
      courseId: "course-1",
      date,
      players: 3,
      timeZone: "America/New_York",
      metadata
    });

    await expect(
      fetchCourseTeeSheet(buildCourse("GOLFBACK"), date, 3, true)
    ).resolves.toBe(providerResult);
    expect(adapterMocks.fetchGolfBackTeeSheet).toHaveBeenCalledWith({
      courseId: "course-1",
      date,
      players: 3,
      timeZone: "America/New_York",
      metadata,
      discoverBookingWindow: true
    });

    await expect(
      fetchCourseTeeSheet(buildCourse("GOLFNOW"), date, 3, true)
    ).resolves.toBe(providerResult);
    expect(adapterMocks.fetchGolfNowTeeSheet).toHaveBeenCalledWith({
      courseId: "course-1",
      date,
      players: 3,
      metadata
    });

    await expect(
      fetchCourseTeeSheet(buildCourse("QUICK18"), date, 3, true)
    ).resolves.toBe(providerResult);
    expect(adapterMocks.fetchQuick18TeeSheet).toHaveBeenCalledWith({
      courseId: "course-1",
      date,
      players: 3,
      metadata
    });

    await expect(
      fetchCourseTeeSheet(buildCourse("AGILYSYS"), date, 3, true)
    ).resolves.toBe(providerResult);
    expect(adapterMocks.fetchAgilysysTeeSheet).toHaveBeenCalledWith({
      courseId: "course-1",
      date,
      players: 3,
      metadata
    });

    await expect(
      fetchCourseTeeSheet(buildCourse("GOLF_WITH_ACCESS"), date, 3, true)
    ).resolves.toBe(providerResult);
    expect(adapterMocks.fetchGolfWithAccessTeeSheet).toHaveBeenCalledWith({
      courseId: "course-1",
      date,
      players: 3,
      metadata
    });

    await expect(
      fetchCourseTeeSheet(buildCourse("WEBTRAC"), date, 3, true)
    ).resolves.toBe(providerResult);
    expect(adapterMocks.fetchWebTracTeeSheet).toHaveBeenCalledWith({
      courseId: "course-1",
      date,
      players: 3,
      metadata,
      discoverBookingWindow: true
    });

    await expect(
      fetchCourseTeeSheet(buildCourse("CLUB_CADDIE"), date, 3, true)
    ).resolves.toBe(providerResult);
    expect(adapterMocks.fetchClubCaddieTeeSheet).toHaveBeenCalledWith({
      courseId: "course-1",
      date,
      players: 3,
      metadata
    });

    await expect(
      fetchCourseTeeSheet(buildCourse("TEESNAP"), date, 3, true)
    ).resolves.toBe(providerResult);
    expect(adapterMocks.fetchTeesnapTeeSheet).toHaveBeenCalledWith({
      courseId: "course-1",
      date,
      players: 3,
      metadata,
      discoverBookingWindow: true
    });
    const saved = { ...metadata, bookingBaseUrl: "https://synthetic.teesnap.net/" };
    const address = "123 Main St, Meriden, CT 06450, USA";
    await fetchCourseTeeSheet(buildCourse("TEESNAP", {
      bookingMetadata: saved, detectedBookingUrl: saved.bookingBaseUrl, address
    }), date, 2, false);
    expect(adapterMocks.fetchTeesnapTeeSheet).toHaveBeenLastCalledWith(expect.objectContaining({
      savedCourse: { address, timeZone: "America/New_York" }
    }));
    await fetchCourseTeeSheet(buildCourse("TEESNAP", { bookingMetadata: saved, address }), date, 2, false);
    expect(adapterMocks.fetchTeesnapTeeSheet.mock.lastCall?.[0]).not.toHaveProperty("savedCourse");

    await expect(
      fetchCourseTeeSheet(buildCourse("WHOOSH"), date, 3, true)
    ).resolves.toBe(providerResult);
    expect(adapterMocks.fetchWhooshTeeSheet).toHaveBeenCalledWith({
      courseId: "course-1",
      date,
      players: 3,
      timeZone: "America/New_York",
      metadata,
      discoverBookingWindow: true
    });
  });

  it("maps Chronogolf slots to the shared result contract", async () => {
    const slots = [{ sourceId: "slot-1" }];
    adapterMocks.fetchChronogolfSlots.mockResolvedValue(slots);

    await expect(
      fetchCourseTeeSheet(buildCourse("CHRONOGOLF"), date, 2, false)
    ).resolves.toEqual({
      slots,
      targetDateStatus: "OPEN",
      bookingWindowEvidence: null
    });
  });

  it("fails closed when provider metadata is invalid or the family is unsupported", async () => {
    adapterMocks.isCpsMetadata.mockReturnValue(false);

    await expect(
      fetchCourseTeeSheet(buildCourse("CPS"), date, 2, false)
    ).rejects.toThrow(/invalid response/u);
    expect(adapterMocks.fetchCpsTeeSheet).not.toHaveBeenCalled();

    adapterMocks.isGolfNowMetadata.mockReturnValue(false);
    await expect(
      fetchCourseTeeSheet(buildCourse("GOLFNOW"), date, 2, false)
    ).rejects.toThrow(/invalid response/u);
    expect(adapterMocks.fetchGolfNowTeeSheet).not.toHaveBeenCalled();
  });

  it.each(["UNKNOWN", "NOT_OPEN"])("requires a verified release before accepting %s", async targetDateStatus => {
    const course = buildCourse("TEEITUP");
    const bookingWindowEvidence = {
      daysAhead: 7, releaseTimeLocal: "09:00", confidence: 0.99,
      source: "PROVIDER_CONFIG", evidenceUrl: "https://booking.example/policy",
    };
    const read = () => fetchCourseTeeSheet(course, date, 2, true);
    adapterMocks.fetchTeeItUpTeeSheet.mockResolvedValueOnce({ ...providerResult, targetDateStatus });
    await expect(read()).rejects.toThrow(/requested date/u);

    const clock = vi.spyOn(Date, "now");
    try {
      adapterMocks.fetchTeeItUpTeeSheet.mockResolvedValue({ ...providerResult, targetDateStatus, bookingWindowEvidence });
      clock.mockReturnValue(Date.parse("2026-07-17T12:59:59Z"));
      await expect(read()).resolves.toMatchObject({ targetDateStatus: "NOT_OPEN", bookingWindowEvidence });
      clock.mockReturnValue(Date.parse("2026-07-17T13:00:00Z"));
      await expect(read()).rejects.toThrow(/requested date/u);
    } finally {
      clock.mockRestore();
    }
  });
});
