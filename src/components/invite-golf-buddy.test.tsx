import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { trackWebsiteEvent } from "@/lib/engagement/client";
import { InviteGolfBuddy } from "./invite-golf-buddy";

vi.mock("@/lib/engagement/client", () => ({ trackWebsiteEvent: vi.fn() }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  window.history.replaceState({}, "", "/");
});

describe("invite a golf buddy", () => {
  const link = "https://teetimespot.com/?ref=friend";

  it("shares only the public invite even on a private route", async () => {
    window.history.replaceState({}, "", "/dashboard?created=private&email=a@example.com#secret");
    const share = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { share });
    render(<InviteGolfBuddy />);
    fireEvent.click(screen.getByRole("button", { name: "Invite a golf buddy" }));
    await waitFor(() => expect(trackWebsiteEvent).toHaveBeenCalledWith({ name: "referral_shared" }));
    expect(share).toHaveBeenCalledWith({
      title: "Tee Time Spot", text: expect.stringContaining("free tee time alert"), url: link
    });
    expect(JSON.stringify(share.mock.calls)).not.toMatch(/dashboard|secret|example.com|private/);
  });

  it("leaves the clipboard untouched and skips analytics on cancellation", async () => {
    const share = vi.fn().mockRejectedValue(new DOMException("Cancelled", "AbortError"));
    const writeText = vi.fn();
    vi.stubGlobal("navigator", { share, clipboard: { writeText } });
    render(<InviteGolfBuddy />);
    fireEvent.click(screen.getByRole("button"));
    await waitFor(() => expect(share).toHaveBeenCalledOnce());
    expect(writeText).not.toHaveBeenCalled();
    expect(trackWebsiteEvent).not.toHaveBeenCalled();
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("counts a clipboard copy only once it succeeds", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    render(<InviteGolfBuddy footer />);
    fireEvent.click(screen.getByRole("button", { name: "Share Tee Time Spot" }));
    await screen.findByText(/Invite link copied/);
    expect(writeText).toHaveBeenCalledWith(link);
    expect(trackWebsiteEvent).toHaveBeenCalledWith({ name: "referral_link_copied" });
  });

  it.each(["share", "clipboard", "missing"])("offers a manual link when %s is unavailable", async api => {
    const denied = vi.fn().mockRejectedValue(new Error("blocked"));
    vi.stubGlobal("navigator", {
      ...(api === "share" && { share: denied }),
      ...(api === "clipboard" && { clipboard: { writeText: denied } })
    });
    render(<InviteGolfBuddy />);
    fireEvent.click(screen.getByRole("button"));
    const field = await screen.findByLabelText("Copy this public invite link") as HTMLInputElement;
    expect(field.value).toBe(link);
    expect(field.readOnly).toBe(true);
    expect(trackWebsiteEvent).not.toHaveBeenCalled();
  });
});
