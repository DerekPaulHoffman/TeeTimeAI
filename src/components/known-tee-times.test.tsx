import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { KnownTeeTimes, SimulatorSessions, useCourseTimeChecks, CourseTimeCheckStatus } from "./known-tee-times";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const time = { startsAt: "2026-10-02T14:00:00Z", availableSpots: 3, holes: 18,
  priceCents: 4500, bookingUrl: "https://example.com/tee-times", confirmedAt: "2026-10-02T13:55:00Z" };
const props = { times: [time], timeZone: "America/New_York", date: "2026-10-02", startTime: "09:00", endTime: "11:00", players: 2 };
describe("known tee-time links", () => {
  it("explains how to check a different group size", () => {
    render(<CourseTimeCheckStatus check={{ status: "UNSUPPORTED_PLAYERS", times: [] }} />);
    expect(screen.getByRole("status").textContent).toContain("Change the player count or call the course.");
  });
  it("tells golfers where to check when online booking is paused", () => {
    render(<CourseTimeCheckStatus check={{ status: "BOOKING_PAUSED", times: [] }} />);
    expect(screen.getByRole("status").textContent).toContain("Online booking is paused for this date. Check the official site or call the course.");
  });
  it("shows the verified room, full minutes and direct link for simultaneous simulator openings", () => {
    const sessions = ["Widescreen", "Curve"].map(roomName => ({ roomName, startsAt: time.startsAt,
      endsAt: "2026-10-02T14:50:00Z", bookingUrl: `https://example.com/${roomName}`, confirmedAt: time.confirmedAt }));
    render(<SimulatorSessions {...props} sessions={sessions} endTime="11:00" durationMinutes={null} />);
    for (const session of sessions) {
      const link = screen.getByRole("link", { name: `10:00 AM, ${session.roomName}, 50 minutes` });
      expect(link.getAttribute("href")).toBe(session.bookingUrl);
      expect(link.textContent).toContain(session.roomName);
      expect(link.textContent).not.toContain("50 minutes");
    }
    fireEvent.click(screen.getByRole("button", { name: "Show session lengths" }));
    expect(screen.getAllByText("50 minutes")).toHaveLength(2);
  });

  it("shows simulator starts in venue time without outdoor capacity, holes or price", () => {
    render(<SimulatorSessions sessions={[{ startsAt: time.startsAt, endsAt: "2026-10-02T15:00:00Z", bookingUrl: time.bookingUrl, confirmedAt: time.confirmedAt }]}
      timeZone={props.timeZone} date={props.date} startTime="09:00" endTime="11:00" durationMinutes={null} />);
    const region = screen.getByRole("region", { name: "Available simulator sessions" });
    expect(screen.getByRole("link").textContent).toBe("10:00 AM");
    expect(region.textContent).not.toMatch(/spots|holes|\$/);
    expect(screen.getByRole("link").getAttribute("href")).toBe(time.bookingUrl);
    expect(screen.getByRole("link").getAttribute("title")).toContain("60 minutes");
  });
  it("counts unique simulator starts and lists only lengths inside the window", () => {
    const sessions = [0, 30, 60, 90].flatMap(offset => [60, 90, 120].map(minutes => ({
      ...time,
      startsAt: new Date(Date.parse(time.startsAt) + offset * 60_000).toISOString(),
      endsAt: new Date(Date.parse(time.startsAt) + (offset + minutes) * 60_000).toISOString(),
    })));
    render(<SimulatorSessions {...props} sessions={sessions} endTime="12:30" durationMinutes={null} />);
    expect(screen.getAllByRole("link").map(link => link.textContent)).toEqual(["10:00 AM", "10:30 AM", "11:00 AM", "11:30 AM"]);
    expect(screen.getByRole("link", { name: "10:00 AM, 60, 90, 120 minutes" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "11:30 AM, 60 minutes" })).toBeTruthy();
    expect(screen.queryByText("View times")).toBeNull();
    fireEvent.click(screen.getByText("Show session lengths"));
    expect(screen.getAllByText("60, 90, 120 minutes")).toHaveLength(2);
  });
  it("summarizes unique local starts, flags gaps and groups sorted options after expansion", () => {
    const times = ["21:00", "13:00", "13:30", "16:00", "16:30", "20:30"].map(hour => ({
      ...time, startsAt: `2026-10-02T${hour}:00Z`,
    }));
    const { rerender } = render(<KnownTeeTimes {...props} endTime="18:00" times={[...times, { ...times[0], holes: 9 }]} />);
    expect(screen.getByText("6 available start times")).toBeTruthy();
    expect(screen.getByText("First 9:00 AM · Last 5:00 PM")).toBeTruthy();
    expect(screen.getByText("Largest gap 12:30 PM – 4:30 PM")).toBeTruthy();
    expect(screen.queryByRole("link")).toBeNull();
    fireEvent.click(screen.getByText("View times"));
    expect(screen.getAllByRole("link").map(link => link.textContent)).toEqual([
      "9:00 AM", "9:30 AM", "12:00 PM", "12:30 PM", "4:30 PM", "5:00 PM · 18 holes", "5:00 PM · 9 holes",
    ]);
    for (const period of ["Morning", "Afternoon", "Evening"]) expect(screen.getByText(period)).toBeTruthy();
    fireEvent.click(screen.getByText("Show fewer times"));
    expect(screen.queryByRole("link")).toBeNull();
    rerender(<KnownTeeTimes {...props} endTime="16:30" times={times} />);
    expect(screen.getAllByRole("link")).toHaveLength(5);
    expect(screen.queryByRole("button")).toBeNull();
  });
  it("requires the entire session to fit and supports end-of-day midnight", () => {
    const sessions = [{ startsAt: "2026-10-03T03:00:00Z", endsAt: "2026-10-03T04:00:00Z", bookingUrl: time.bookingUrl, confirmedAt: time.confirmedAt }];
    const { rerender } = render(<SimulatorSessions sessions={sessions} timeZone={props.timeZone} date={props.date} startTime="23:00" endTime="24:00" durationMinutes={60} />);
    expect(screen.getByRole("link").textContent).toBe("11:00 PM");
    rerender(<SimulatorSessions sessions={sessions} timeZone={props.timeZone} date={props.date} startTime="23:00" endTime="23:59" durationMinutes={60} />);
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.getByText(/No matching sessions/)).toBeTruthy();
  });
  it("keeps unsupported simulator checks distinct from successfully checked empty sessions", () => {
    const { rerender } = render(<CourseTimeCheckStatus simulator check={{ status: "UNAVAILABLE", times: [] }} />);
    expect(screen.getByText("Live sessions aren't available here yet. Check the official site.")).toBeTruthy();
    expect(screen.queryByText(/No matching sessions/)).toBeNull();
    rerender(<CourseTimeCheckStatus simulator check={{ status: "FAILED", times: [] }} />);
    expect(screen.getByText("We couldn't check current sessions. Use the official site.")).toBeTruthy();
    rerender(<CourseTimeCheckStatus simulator check={{ status: "UNSUPPORTED_DURATION", times: [] }} />);
    expect(screen.getByText("No supported session length fits these filters. Change the time window or session length.")).toBeTruthy();
    expect(screen.queryByText(/No matching sessions/)).toBeNull();
  });
  it("retries only unclaimed simulator checks once after the first pass and cancels stale retries", async () => {
    vi.useFakeTimers();
    try {
      const calls: string[] = [];
      vi.stubGlobal("fetch", async (path: string) => {
        const id = new URL(path, "https://example.org").searchParams.get("offeringId")!;
        const second = calls.includes(id);
        calls.push(id);
        const status = id === "failed" ? "FAILED" : id === "ok" || (id === "later" && second) ? "CHECKED" : "BUSY";
        return { ok: true, json: async () => ({ status, times: [], sessions: [] }) };
      });
      function Harness() {
        const checks = useCourseTimeChecks(["later", "ok", "full", "failed"], "2026-12-19", 1, 0, undefined,
          { startTime: "09:00", endTime: "12:00", durationMinutes: null });
        return <span>{[checks.later?.status, checks.full?.status].join("/")}</span>;
      }
      const first = render(<Harness />);
      await act(async () => { await vi.advanceTimersByTimeAsync(200); });
      expect(calls).toEqual(["later", "ok", "full", "failed"]);
      expect(screen.getByText("LOADING/LOADING")).toBeTruthy();
      await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
      expect(calls).toEqual(["later", "ok", "full", "failed", "later", "full"]);
      expect(screen.getByText("CHECKED/BUSY")).toBeTruthy();
      first.unmount();
      calls.length = 0;
      const next = render(<Harness />);
      await act(async () => { await vi.advanceTimersByTimeAsync(200); });
      next.unmount();
      await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
      expect(calls).toHaveLength(4);
    } finally { vi.useRealTimers(); }
  });
  it("uses offering-scoped session reads and invalidates old data when the session length changes", async () => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json({ status: "CHECKED", times: [], sessions: [] }));
    vi.stubGlobal("fetch", fetchMock);
    function Harness({ duration }: { duration: number | null }) {
      const checks = useCourseTimeChecks(["rental"], "2026-10-03", 1, 0, undefined,
        { startTime: "09:00", endTime: "12:00", durationMinutes: duration });
      return <CourseTimeCheckStatus simulator check={checks.rental} />;
    }
    const { rerender } = render(<Harness duration={null} />);
    await waitFor(() => expect(screen.getByText("Sessions checked just now")).toBeTruthy());
    const firstUrl = new URL(fetchMock.mock.calls[0][0], "https://example.com");
    expect(firstUrl.pathname).toBe("/api/courses/check-sessions");
    expect(firstUrl.searchParams.get("offeringId")).toBe("rental");
    expect(firstUrl.searchParams.has("courseId")).toBe(false);
    expect(firstUrl.searchParams.has("durationMinutes")).toBe(false);
    fetchMock.mockImplementation(() => new Promise(() => {}));
    rerender(<Harness duration={120} />);
    expect(screen.queryByText("Sessions checked just now")).toBeNull();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(new URL(fetchMock.mock.calls[1][0], "https://example.com").searchParams.get("durationMinutes")).toBe("120");
  });
  it("distinguishes alert-only monitoring from a failed preview", () => {
    const unavailable = { status: "UNAVAILABLE" as const, times: [] };
    const { rerender } = render(<CourseTimeCheckStatus check={unavailable} alertsReady />);
    expect(screen.getByRole("status").textContent).toBe("See the official site for current tee times.");
    rerender(<CourseTimeCheckStatus check={unavailable} simulator alertsReady />);
    expect(screen.getByRole("status").textContent).toMatch(/Save an alert to check sessions/);
    rerender(<CourseTimeCheckStatus check={unavailable} simulator />);
    expect(screen.getByRole("status").textContent).toMatch(/Live sessions aren't available here yet/);
    rerender(<CourseTimeCheckStatus check={unavailable} alertsReady alertSupport="PHONE_ONLY" />);
    expect(screen.getByText("Call the course for tee times.")).toBeTruthy();
    rerender(<CourseTimeCheckStatus check={{ status: "FAILED", times: [] }} alertsReady />);
    expect(screen.getByText(/couldn't check current tee times/)).toBeTruthy();
  });

  it("uses the known phone-only action when a live check is unavailable", () => {
    const { rerender } = render(<CourseTimeCheckStatus check={{ status: "UNAVAILABLE", times: [] }} alertSupport="PHONE_ONLY" />);
    expect(screen.getByText("Call the course for tee times.")).toBeTruthy();
    expect(screen.queryByText(/couldn't check/)).toBeNull();
    expect(screen.queryByText(/No matching/)).toBeNull();
    rerender(<CourseTimeCheckStatus check={{ status: "FAILED", times: [] }} alertSupport="PHONE_ONLY" />);
    expect(screen.getByText("We couldn't check current tee times. Use the official site.")).toBeTruthy();
    expect(screen.queryByText("Call the course for tee times.")).toBeNull();
  });
  it("checks each course independently and completes the successful course while another fails", async () => {
    let complete: ((value: Response) => void) | undefined;
    const fetchMock = vi.fn((url: string) => url.includes("courseId=good") ? new Promise<Response>(resolve => { complete = resolve; }) : Promise.reject(new Error("provider failed")));
    vi.stubGlobal("fetch", fetchMock);
    function Harness() {
      const checks = useCourseTimeChecks(["good", "bad"], "2026-10-03", 4, 0);
      return <><div data-testid="good"><CourseTimeCheckStatus check={checks.good} /></div><div data-testid="bad"><CourseTimeCheckStatus check={checks.bad} /></div></>;
    }
    render(<Harness />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(screen.getByTestId("good").textContent).toContain("Checking latest tee times");
    expect(screen.getByTestId("good").querySelector(".course-check-spinner")?.getAttribute("aria-hidden")).toBe("true");
    expect(screen.getByTestId("bad").textContent).toContain("couldn't check");
    expect(screen.getByTestId("bad").querySelector(".course-check-spinner")).toBeNull();
    await act(async () => complete!(Response.json({ status: "CHECKED", times: [time] })));
    await waitFor(() => expect(screen.getByTestId("good").textContent).toContain("checked just now"));
    expect(screen.getByTestId("good").querySelector(".course-check-spinner")).toBeNull();
  });
  it("shows an honest empty result after a completed check", () => {
    render(<KnownTeeTimes {...props} players={4} showEmpty />);
    expect(screen.getByText("No matching public tee times found for this date and time window.")).toBeTruthy();
  });
  it("shows local time, rate, capacity, freshness, and an official link", () => {
    render(<KnownTeeTimes {...props} />);
    const link = screen.getByRole("link");
    expect(link.getAttribute("href")).toBe(time.bookingUrl);
    expect(link.textContent).toBe("10:00 AM");
    expect(link.getAttribute("title")).toContain("3 spots · 18 holes · $45.00");
    expect(link.getAttribute("title")).toContain("9:55 AM");
    expect(link.textContent).not.toContain("Checked");
  });
  it("hides slots outside the window or with too few spots without claiming no availability", () => {
    const { rerender } = render(<KnownTeeTimes {...props} players={4} />);
    expect(screen.queryByRole("link")).toBeNull();
    rerender(<KnownTeeTimes {...props} startTime="11:00" />);
    expect(screen.queryByRole("link")).toBeNull();
  });
});
