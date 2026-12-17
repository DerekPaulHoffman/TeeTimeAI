import { afterEach, describe, expect, it, vi } from "vitest";

import { recordSignInReturn, trackWebsiteEvent } from "./client";

describe("trackWebsiteEvent", () => {
  afterEach(() => {
    window.sessionStorage.clear();
    Reflect.deleteProperty(navigator, "webdriver");
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("falls back to keepalive fetch when sendBeacon declines the payload", async () => {
    const sendBeacon = vi.fn().mockReturnValue(false);
    Object.defineProperty(navigator, "sendBeacon", {
      configurable: true,
      value: sendBeacon
    });
    Object.defineProperty(navigator, "webdriver", {
      configurable: true,
      value: false
    });
    window.history.replaceState({}, "", "/search?email=golfer@example.com#results");
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 201 }));
    vi.stubGlobal("fetch", fetchMock);

    trackWebsiteEvent({ name: "page_viewed" });
    await Promise.resolve();

    expect(sendBeacon).toHaveBeenCalledOnce();
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/analytics/events",
      expect.objectContaining({
        method: "POST",
        keepalive: true,
        body: expect.any(String)
      })
    );
    const payload = () => JSON.parse(fetchMock.mock.calls.at(-1)![1].body);
    const first = payload();
    expect(first).toEqual({
      name: "page_viewed", page: "/search", discoverySource: "DIRECT", trafficClass: "PUBLIC",
      visit: { id: expect.any(String), seq: 1 }
    });
    trackWebsiteEvent({ name: "alert_sign_in_clicked", metadata: { players: 1, selectedCourseCount: 1 } });
    recordSignInReturn();
    recordSignInReturn();
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(payload()).toMatchObject({ name: "alert_sign_in_completed", visit: { id: first.visit.id, seq: 3 } });
    vi.useFakeTimers();
    vi.advanceTimersByTime(30 * 60_000);
    trackWebsiteEvent({ name: "page_viewed" });
    expect(payload().visit.id).not.toBe(first.visit.id);
    expect(payload().visit.seq).toBe(1);
    window.sessionStorage.setItem("tee-time-spot:traffic-class", "AUTOMATION");
    trackWebsiteEvent({ name: "page_viewed" });
    expect(payload().visit).toBeUndefined();
  });
});
