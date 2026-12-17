import { describe, expect, it, vi } from "vitest";

import {
  fetchSupremeGolfTeeSheet,
  isSupremeGolfMetadata
} from "./supreme-golf";

const metadata = {
  provider: "SUPREME_GOLF" as const,
  bookingBaseUrl:
    "https://sgnavigator.app/portal/gillette-ridge-golf-club/book"
};
const input = { courseId: "course-1", date: new Date("2026-07-30T00:00:00Z"), players: 2,
  metadata: { ...metadata, bookingBaseUrl: `${metadata.bookingBaseUrl}/66` } };

describe("Supreme Golf adapter", () => {
  function capacityGrid(overrides = {}, slot = {}) {
    const props = {
      courseSlug: "gillette-ridge-golf-club", urlTeeSheetId: 66, selectedDay: "2026-07-30",
      initialSlots: [{ time: "11:00", available: true, blocked: false, minPlayers: 2,
        maxPlayers: 4, spotsRemaining: 3, ...slot }], ...overrides
    };
    const line = '41:' + JSON.stringify(["$", "$L46", null, props]) + "\n";
    return `<div data-testid="portal-book-grid">
      <button class="cursor-pointer disabled:opacity-50" data-testid="portal-book-tee-time-card-11:00"><span>11:00 AM</span>
        <p>$85.00</p><span>3 players left</span></button></div>` +
      [line.slice(0, 60), line.slice(60)].map(chunk =>
        `<script>self.__next_f.push(${JSON.stringify([1, chunk])})</script>`).join("");
  }

  it.each([1, 2, 3, 4])("checks the published limits for %i players on a redirected calendar", async players => {
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 307,
        headers: { Location: "/portal/gillette-ridge-golf-club/book/66?day=2026-07-29" } }))
      .mockResolvedValueOnce(new Response(capacityGrid()));
    const result = await fetchSupremeGolfTeeSheet({ ...input, metadata, players }, fetchImpl);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(fetchImpl).toHaveBeenLastCalledWith(new URL(metadata.bookingBaseUrl + "/66?day=2026-07-30"),
      expect.objectContaining({ redirect: "error" }));
    expect(result.targetDateStatus).toBe("OPEN");
    expect(result.slots).toEqual([2, 3].includes(players) ? [expect.objectContaining({
      startsAt: "2026-07-30T11:00", availableSpots: 3, priceCents: 8500
    })] : []);
  });

  it("rejects a disabled card even if its capacity still appears in the calendar", async () => {
    await expect(fetchSupremeGolfTeeSheet(input, async () =>
      new Response(capacityGrid().replace("<button ", "<button disabled "))))
      .rejects.toThrow("capacity");
  });

  it.each(["/portal/other-club/book/66", "https://example.com/portal/gillette-ridge-golf-club/book/66",
    "/portal/gillette-ridge-golf-club/book/66/checkout"])("refuses an unrelated redirect to %s", async location => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response(null,
      { status: 307, headers: { location } }));
    await expect(fetchSupremeGolfTeeSheet({ ...input, metadata }, fetchImpl)).rejects.toThrow("redirected");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it.each([
    [{ selectedDay: "2026-07-31" }, {}], [{ courseSlug: "other" }, {}], [{ urlTeeSheetId: 67 }, {}],
    [{ initialSlots: [] }, {}], [{}, { spotsRemaining: 2 }], [{}, { minPlayers: null }],
    [{}, { available: false }], [{}, { blocked: true }], [{}, { time: "12:00" }]
  ])("rejects conflicting or incomplete remaining capacity %#", async (props, slot) => {
    await expect(fetchSupremeGolfTeeSheet(input, async () => new Response(capacityGrid(props, slot))))
      .rejects.toThrow("capacity");
  });

  it("cannot verify tee-time availability from a grid shell", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response('<div data-testid="portal-book-grid">Loading</div>'));
    await expect(fetchSupremeGolfTeeSheet(input, fetchImpl)).resolves.toMatchObject({ slots: [], targetDateStatus: "UNKNOWN" });
  });

  it("rejects a card that cannot establish availability or filtering", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response(
      '<div data-testid="portal-book-grid"><button data-testid="portal-book-tee-time-card-09:12">Loading</button></div>',
    ));
    await expect(fetchSupremeGolfTeeSheet(input, fetchImpl)).rejects.toThrow("unverified tee-time card");
  });

  it("recognizes an empty result when confirmed cards exclude the requested party", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response(
      '<div data-testid="portal-book-grid"><button data-testid="portal-book-tee-time-card-09:12">3-4 players</button></div>',
    ));
    await expect(fetchSupremeGolfTeeSheet(input, fetchImpl)).resolves.toMatchObject({ slots: [], targetDateStatus: "OPEN" });
  });

  it("validates only public SG Navigator booking routes", () => {
    expect(isSupremeGolfMetadata(metadata)).toBe(true);
    expect(isSupremeGolfMetadata({
      ...metadata,
      bookingBaseUrl: `${metadata.bookingBaseUrl}/66`
    })).toBe(true);
    expect(isSupremeGolfMetadata({
      ...metadata,
      bookingBaseUrl: "https://sgnavigator.app/portal/course/login"
    })).toBe(false);
  });

  it("discovers the course route and reads signed-out server-rendered slots", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(
        `<script>self.__next_f.push(["/portal/gillette-ridge-golf-club/book/66"])</script>`,
        { status: 200 }
      ))
      .mockResolvedValueOnce(new Response(`
        <div data-testid="portal-book-grid">
          <button data-testid="portal-book-tee-time-card-15:59">
            <span>3:59 PM</span><p>$60.00</p><span>1-4 players</span>
          </button>
          <button data-testid="portal-book-tee-time-card-16:08">
            <span>4:08 PM</span><p>$55.50</p><span>1-2 players</span>
          </button>
        </div>
      `, { status: 200 }));

    const result = await fetchSupremeGolfTeeSheet({
      courseId: "course-1",
      date: new Date("2026-07-29T00:00:00.000Z"),
      players: 3,
      metadata
    }, fetchMock);

    expect(result.targetDateStatus).toBe("OPEN");
    expect(result.slots).toEqual([expect.objectContaining({
      sourceId: "supreme-golf-66-1559",
      startsAt: "2026-07-29T15:59",
      availableSpots: 4,
      priceCents: 6000,
      bookingUrl: "https://sgnavigator.app/portal/gillette-ridge-golf-club/book/66"
    })]);
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      new URL("https://sgnavigator.app/portal/gillette-ridge-golf-club/book/66?day=2026-07-29"),
      expect.objectContaining({ redirect: "error" })
    );
  });

  it("uses one provider request when discovery already persisted the course route", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(new Response(`
      <div data-testid="portal-book-grid">
        <button data-testid="portal-book-tee-time-card-09:12">
          <span>9:12 AM</span><p>$45.00</p><span>1-4 players</span>
        </button>
      </div>
    `, { status: 200 }));

    const result = await fetchSupremeGolfTeeSheet({
      courseId: "course-1",
      date: new Date("2026-07-30T00:00:00.000Z"),
      players: 4,
      metadata: {
        ...metadata,
        bookingBaseUrl: `${metadata.bookingBaseUrl}/66`
      }
    }, fetchMock);

    expect(result.slots).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      new URL("https://sgnavigator.app/portal/gillette-ridge-golf-club/book/66?day=2026-07-30"),
      expect.objectContaining({ redirect: "error" })
    );
  });
});
