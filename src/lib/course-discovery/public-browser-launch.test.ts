// @vitest-environment node
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Browser, type BrowserContext } from "@playwright/test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { launchPublicReadBrowser, withSimulatorRecoveryChrome } from "./public-browser-launch";

afterEach(() => vi.restoreAllMocks());
describe("owned public browser profile", () => {
  it("isolates only headed simulator recovery reads and preserves browser restrictions", async () => {
    const cleanup = vi.fn(async () => {});
    const prepare = vi.fn(async () => ({ executablePath: "isolated.exe", env: { TEMP: "temp" }, cleanup }));
    const launch = vi.spyOn(chromium, "launchPersistentContext").mockImplementation(async () => ({
      browser: () => ({ close: vi.fn(async () => {}), on: vi.fn() }),
    } as unknown as BrowserContext));
    const options = { channel: "chrome", headless: false, args: ["--disable-quic"], proxy: { server: "http://localhost:1234" } };
    const [isolated, outdoor, headless] = await Promise.all([
      withSimulatorRecoveryChrome(prepare, () => launchPublicReadBrowser(options)),
      launchPublicReadBrowser(options),
      withSimulatorRecoveryChrome(prepare, () => launchPublicReadBrowser({ ...options, headless: true })),
    ]);
    try {
      expect(prepare).toHaveBeenCalledOnce();
      expect(launch.mock.calls.map(call => call[1])).toEqual(expect.arrayContaining([
        expect.objectContaining({ ...options, channel: undefined, executablePath: "isolated.exe", env: { TEMP: "temp" },
          serviceWorkers: "block", acceptDownloads: false }),
        expect.objectContaining(options),
        expect.objectContaining({ ...options, headless: true }),
      ]));
      expect(cleanup).not.toHaveBeenCalled();
    } finally { await Promise.all([isolated.close(), outdoor.close(), headless.close()]); }
    expect(cleanup).toHaveBeenCalledOnce();
  });

  it("never retries on the desktop after simulator isolation or launch fails", async () => {
    const cleanup = vi.fn(async () => {});
    const launch = vi.spyOn(chromium, "launchPersistentContext").mockRejectedValue(new Error("launch failed"));
    const read = () => launchPublicReadBrowser({ headless: false, channel: "chrome" });
    await expect(withSimulatorRecoveryChrome(async () => { throw new Error("isolation failed"); }, read))
      .rejects.toThrow("isolation failed");
    expect(launch).not.toHaveBeenCalled();
    await expect(withSimulatorRecoveryChrome(async () => ({ executablePath: "isolated.exe", env: {}, cleanup }), read))
      .rejects.toThrow("launch failed");
    expect(launch).toHaveBeenCalledOnce();
    expect(cleanup).toHaveBeenCalledOnce();
  });

  it("disables preloading before launch and cleans the profile on idempotent close", async () => {
    let profile = "";
    const close = vi.fn(async () => {});
    const browser = { close, on: vi.fn() } as unknown as Browser;
    const launch = vi.spyOn(chromium, "launchPersistentContext").mockImplementation(async (directory, options) => {
      profile = directory;
      expect(JSON.parse(readFileSync(join(profile, "Default", "Preferences"), "utf8"))).toEqual({ net: { network_prediction_options: 2 } });
      expect(options).toMatchObject({ serviceWorkers: "block", acceptDownloads: false, headless: true });
      expect(options?.args).toEqual(["--disable-quic"]);
      return { browser: () => browser } as BrowserContext;
    });
    const opened = await launchPublicReadBrowser({ headless: true, args: ["--disable-quic"] });
    expect(opened).toBe(browser); expect(launch).toHaveBeenCalledOnce(); expect(existsSync(profile)).toBe(true);
    await Promise.all([opened.close(), opened.close()]);
    expect(close).toHaveBeenCalledOnce(); expect(existsSync(profile)).toBe(false);
  });

  it("removes only its new profile and preserves launch failure", async () => {
    let profile = "";
    const error = new Error("BROWSER_START_FAILED");
    vi.spyOn(chromium, "launchPersistentContext").mockImplementation(async directory => { profile = directory; throw error; });
    await expect(launchPublicReadBrowser({ headless: true })).rejects.toBe(error);
    expect(profile).toContain("tee-time-public-browser-"); expect(existsSync(profile)).toBe(false);
  });

  it("preserves a live profile and original close failure until actual disconnect", async () => {
    let profile = "";
    let disconnected: () => void = () => {};
    const error = new Error("BROWSER_CLOSE_FAILED");
    const browser = { close: async () => { throw error; }, on: vi.fn((_event, callback) => { disconnected = callback; }) } as unknown as Browser;
    vi.spyOn(chromium, "launchPersistentContext").mockImplementation(async directory => {
      profile = directory; return { browser: () => browser } as BrowserContext;
    });
    const opened = await launchPublicReadBrowser({ headless: true });
    await expect(opened.close()).rejects.toBe(error);
    expect(existsSync(profile)).toBe(true);
    disconnected();
    await vi.waitFor(() => expect(existsSync(profile)).toBe(false));
  });
});
