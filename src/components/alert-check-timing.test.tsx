import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { AlertCheckTiming } from "./alert-check-timing";

afterEach(() => { cleanup(); vi.useRealTimers(); });

it("counts down from the server observation, then stops at due without claiming a successful check", () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "performance"] });
  const observed = Date.parse("2026-12-15T13:00:00Z");
  render(<AlertCheckTiming observed={observed} due={observed + 70_000} zone="America/Phoenix" />);
  expect(screen.getByText("Next check in about 2 minutes").getAttribute("datetime")).toBe("2026-12-15T13:01:10.000Z");
  act(() => { vi.advanceTimersByTime(10_000); });
  expect(screen.getByText("Next check within a minute")).toBeTruthy();
  act(() => { vi.advanceTimersByTime(60_000); });
  expect(screen.getByText("Next check due now")).toBeTruthy();
  expect(vi.getTimerCount()).toBe(0);
});

it("preserves a distant retry date and time zone", () => {
  const observed = Date.parse("2026-12-15T13:00:00Z");
  render(<AlertCheckTiming observed={observed} due={observed + 3_600_000} zone="America/Phoenix" retry />);
  expect(screen.getByText(/Next attempt Dec 15.*7:00 AM/)).toBeTruthy();
});
