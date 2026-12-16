import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { WeeklyAlertPicker } from "./weekly-alert-picker";

function setup(initialDates: readonly string[] = ["2030-05-18"]) {
  const props = {
    initialDates, min: "2030-05-16", maxDates: 12,
    onApply: vi.fn(), onCancel: vi.fn()
  };
  const view = render(<WeeklyAlertPicker {...props} />);
  return { ...props, ...view };
}

const button = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;
const setDate = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

describe("weekly alert picker", () => {
  it("previews the exact list before applying all occurrences as one selection", () => {
    const { onApply } = setup();
    expect(button("Saturday").getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(button("Sunday"));
    setDate("Start date", "2030-05-17");
    setDate("End date", "2030-05-26");
    const dates = ["2030-05-18", "2030-05-19", "2030-05-25", "2030-05-26"];
    expect(Array.from(screen.getByRole("status").querySelectorAll("time"), time => time.dateTime))
      .toEqual(dates);
    expect(onApply).not.toHaveBeenCalled();
    fireEvent.click(button("Use 4 dates"));
    expect(onApply).toHaveBeenCalledExactlyOnceWith({ date: dates[0], dates });
  });

  it("keeps invalid rules local, including after the course-local minimum advances", () => {
    const { rerender, initialDates, maxDates, onApply, onCancel } = setup();
    fireEvent.click(button("Saturday"));
    expect(button("Use dates").disabled).toBe(true);
    fireEvent.click(button("Sunday"));
    setDate("End date", "2030-05-18");
    expect(button("Use dates").disabled).toBe(true);
    setDate("End date", "2031-05-18");
    expect(screen.getByRole("status").textContent).toContain("12 dates");
    fireEvent.click(button("Use dates"));
    setDate("End date", "2030-05-19");
    expect(button("Use 1 date").disabled).toBe(false);
    rerender(<WeeklyAlertPicker {...{ initialDates, maxDates, onApply, onCancel }} min="2030-05-19" />);
    expect(screen.getByLabelText("Start date").getAttribute("aria-invalid")).toBe("true");
    expect(button("Use dates").disabled).toBe(true);
    fireEvent.click(button("Cancel"));
    expect(onCancel).toHaveBeenCalledOnce();
    expect(onApply).not.toHaveBeenCalled();
  });

  it("opens a previous weekly selection for editing without changing it on cancel", () => {
    const original = ["2030-05-18", "2030-05-19", "2030-05-25"];
    const { onApply, onCancel } = setup(Object.freeze(original));
    expect(button("Saturday").getAttribute("aria-pressed")).toBe("true");
    expect(button("Sunday").getAttribute("aria-pressed")).toBe("true");
    expect(button("Use 3 dates")).toBeTruthy();
    fireEvent.click(button("Sunday"));
    fireEvent.click(button("Cancel"));
    expect(onCancel).toHaveBeenCalledOnce();
    expect(onApply).not.toHaveBeenCalled();
  });
});
