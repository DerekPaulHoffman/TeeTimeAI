import { afterEach, describe, expect, it, vi } from "vitest";

import {
  DISCOVERY_SOURCE_STORAGE_KEY,
  classifyDiscoverySource,
  detectDiscoverySource,
  referralEntrySource
} from "./discovery-source";

describe("discovery source attribution", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    window.sessionStorage.clear();
    window.history.replaceState({}, "", "/");
  });

  it.each([
    ["https://chatgpt.com/c/example?private=prompt", "AI_CHATGPT"],
    ["https://www.perplexity.ai/search/example", "AI_PERPLEXITY"],
    ["https://claude.ai/new", "AI_CLAUDE"],
    ["https://copilot.microsoft.com/", "AI_COPILOT"],
    ["https://gemini.google.com/app", "AI_GEMINI"],
    ["https://www.google.com/search?q=tee+time+alerts", "SEARCH_GOOGLE"],
    ["https://www.bing.com/search?q=golf", "SEARCH_BING"],
    ["https://www.bing.com/chat?q=golf", "AI_COPILOT"],
    ["https://duckduckgo.com/?q=golf", "SEARCH_OTHER"],
    ["https://www.facebook.com/groups/123/", "SOCIAL_FACEBOOK"],
    ["https://l.facebook.com/l.php?private=excluded", "SOCIAL_FACEBOOK"],
    ["https://notfacebook.com/", "REFERRAL_OTHER"],
    ["https://facebook.com.other.example/", "REFERRAL_OTHER"],
    ["https://example.com/recommendations", "REFERRAL_OTHER"]
  ])("reduces %s to %s", (referrer, expected) => {
    expect(classifyDiscoverySource(referrer, "https://teetimespot.com")).toBe(expected);
  });

  it("attributes tagged links across navigation and gives new tagged arrivals priority", () => {
    vi.spyOn(document, "referrer", "get").mockReturnValue("https://m.facebook.com/");
    window.sessionStorage.setItem(DISCOVERY_SOURCE_STORAGE_KEY, "DIRECT");
    window.history.replaceState({}, "", "/?ref=friend&fbclid=private");
    expect(referralEntrySource()).toBe("REFERRAL_FRIEND");
    expect(detectDiscoverySource()).toBe("REFERRAL_FRIEND");
    window.history.replaceState({}, "", "/search");
    expect(detectDiscoverySource()).toBe("REFERRAL_FRIEND");
    window.history.replaceState({}, "", "/locations/arizona?ref=facebook");
    expect(detectDiscoverySource()).toBe("SOCIAL_FACEBOOK");
    expect(window.sessionStorage.length).toBe(1);
    expect(window.sessionStorage.getItem(DISCOVERY_SOURCE_STORAGE_KEY)).toBe("SOCIAL_FACEBOOK");
  });

  it.each(["?ref=private", "?ref=friend&ref=facebook", "?ref=friend%40example.com"])(
    "ignores unknown or ambiguous labels %s", query => {
      window.history.replaceState({}, "", "/" + query);
      expect(referralEntrySource()).toBeUndefined();
      expect(detectDiscoverySource()).toBe("DIRECT");
    }
  );

  it("works on the landing page when storage is disabled", () => {
    vi.spyOn(window, "sessionStorage", "get").mockImplementation(() => { throw new Error("blocked"); });
    window.history.replaceState({}, "", "/?ref=friend");
    expect(detectDiscoverySource()).toBe("REFERRAL_FRIEND");
  });

  it("classifies same-origin navigation without keeping the URL", () => {
    expect(
      classifyDiscoverySource(
        "https://teetimespot.com/guides?email=golfer@example.com",
        "https://teetimespot.com"
      )
    ).toBe("INTERNAL");
  });

  it("reuses an aggregate source label without creating an identifier", () => {
    window.sessionStorage.setItem(DISCOVERY_SOURCE_STORAGE_KEY, "AI_CHATGPT");

    expect(detectDiscoverySource()).toBe("AI_CHATGPT");
    expect(
      Array.from({ length: window.sessionStorage.length }, (_, index) =>
        window.sessionStorage.key(index)
      )
    ).toEqual([DISCOVERY_SOURCE_STORAGE_KEY]);
  });
});
