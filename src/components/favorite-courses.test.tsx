import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearSearchDraft, readSearchDraft, storeSearchDraft } from "@/lib/searches/search-draft";
import type { CourseCandidate } from "@/lib/places/google";
import { TeeTimeIntake } from "./tee-time-intake";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/lib/celebration/alert-confetti", () => ({ fireAlertCreatedConfetti: vi.fn() }));
const owner = { accountEnabled: true, accountSignedIn: true, accountEmail: "a@example.invalid" };
const courses = Array.from({ length: 6 }, (_, i) => ({
  courseId: `course-${i}`, googlePlaceId: i < 2 ? "shared" : `place-${i}`,
  name: `Golf Course ${i}`, latitude: 41.24, longitude: -73.2, timeZone: "America/New_York"
}));

function setup(initial: CourseCandidate[] = courses.slice(1)) {
  let favorites = initial;
  const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
    if (input === "/api/favorites") {
      if (!init?.method) return Response.json({ favorites });
      if (init.method === "PUT") {
        favorites = [courses[0], ...favorites];
        return Response.json({ course: courses[0] });
      }
      favorites = favorites.filter(c => c.courseId !== JSON.parse(String(init.body)).courseId);
      return Response.json({ removed: true });
    }
    if (input === "/api/searches") return Response.json({ search: { id: "alert" } });
    return Response.json({});
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

describe("favorite courses in search", () => {
  beforeEach(() => {
    vi.stubGlobal("matchMedia", vi.fn().mockReturnValue({ matches: false }));
    storeSearchDraft({ date: "2099-12-05", courses: [courses[0]], selectedCourses: [] });
  });
  afterEach(() => {
    cleanup();
    clearSearchDraft();
    clearSearchDraft("SIMULATOR");
    vi.unstubAllGlobals();
  });

  it("stars without creating an alert, reuses the result next visit and ranks up to five independent courses", async () => {
    const fetchMock = setup();
    const first = render(<TeeTimeIntake {...owner} />);
    const favorite = await screen.findByRole("button", { name: "Add Golf Course 0 to favorites" });
    expect(favorite.previousElementSibling).toBe(screen.getByRole("heading", { name: "Golf Course 0" }));
    expect(favorite.querySelector("svg")?.getAttribute("width")).toBe("14");
    fireEvent.click(favorite);
    await screen.findByText("Favorite courses (6)");
    expect(fetchMock).toHaveBeenCalledWith("/api/favorites", expect.objectContaining({
      method: "PUT", body: JSON.stringify({ courseId: "course-0" })
    }));
    expect(fetchMock.mock.calls.some(([url]) => url === "/api/searches")).toBe(false);
    first.unmount();
    clearSearchDraft();
    render(<TeeTimeIntake {...owner} initialValues={{ date: "2099-12-05" }} />);
    fireEvent.click(await screen.findByText("Favorite courses (6)"));
    fireEvent.click(screen.getByRole("button", { name: "Start alert with Golf Course 0" }));
    const dialog = within(await screen.findByRole("dialog"));
    for (const index of [1, 2, 3, 4]) {
      fireEvent.change(dialog.getByLabelText("Add a favorite course"), { target: { value: `course-${index}` } });
    }
    expect(dialog.queryByLabelText("Add a favorite course")).toBeNull();
    fireEvent.click(dialog.getByLabelText("Move Golf Course 1 up"));
    fireEvent.click(dialog.getByLabelText("Remove Golf Course 2 from alert"));
    fireEvent.change(dialog.getByLabelText("Add a favorite course"), { target: { value: "course-5" } });
    await waitFor(() => expect(readSearchDraft()?.selectedCourses).toEqual([]));
    fireEvent.click(dialog.getByRole("button", { name: "Start getting alerts" }));
    await screen.findByText("Your alert is created");
    const post = fetchMock.mock.calls.find(([url]) => url === "/api/searches");
    expect(JSON.parse(String(post?.[1]?.body)).courses).toMatchObject(
      [1, 0, 3, 4, 5].map((index, i) => ({ courseId: `course-${index}`, rank: i + 1 }))
    );
    fireEvent.click(screen.getByRole("button", { name: "Remove Golf Course 0 from favorites" }));
    await screen.findByText("Favorite courses (5)");
    expect(fetchMock.mock.calls.filter(([url]) => url === "/api/searches")).toHaveLength(1);
  });

  it("leaves signed-out browsing alone and clears a private list and pending selection on account change", async () => {
    const fetchMock = setup();
    const view = render(<TeeTimeIntake accountEnabled />);
    await screen.findByRole("button", { name: "Notify me for Golf Course 0" });
    expect(screen.queryByText(/Favorite courses/)).toBeNull();
    expect(fetchMock.mock.calls.some(([url]) => url === "/api/favorites")).toBe(false);
    view.rerender(<TeeTimeIntake {...owner} />);
    fireEvent.click(await screen.findByText("Favorite courses (5)"));
    fireEvent.click(screen.getByRole("button", { name: "Start alert with Golf Course 3" }));
    await screen.findByRole("dialog");
    setup([]);
    view.rerender(<TeeTimeIntake {...owner} accountEmail="b@example.invalid" />);
    await screen.findByText("Favorite courses (0)");
    expect(screen.queryByText(/Golf Course 3/)).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("does not expose outdoor favorites as simulator options or allow incompatible courses", async () => {
    setup([{ ...courses[1], layoutHoleCounts: [9] }, { ...courses[2], publicAccessStatus: "REVIEW_REQUIRED" }]);
    render(<TeeTimeIntake {...owner} simulatorEnabled initialValues={{ holes: "18" }} />);
    fireEvent.click(await screen.findByText("Favorite courses (2)"));
    expect(screen.queryByRole("button", { name: /Start alert with/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Simulator", exact: true }));
    expect(screen.queryByText(/Favorite courses/)).toBeNull();
  });

  it("preserves the original star state if an update fails", async () => {
    const request = setup([]);
    render(<TeeTimeIntake {...owner} />);
    const star = await screen.findByRole("button", { name: "Add Golf Course 0 to favorites" });
    request.mockResolvedValueOnce(Response.json({}, { status: 503 }));
    fireEvent.click(star);
    await screen.findByText(/Couldn’t update favorites/);
    expect(star.getAttribute("aria-pressed")).toBe("false");
  });
});
