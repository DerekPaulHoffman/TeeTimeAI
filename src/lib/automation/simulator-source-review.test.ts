import { beforeEach, describe, expect, it, vi } from "vitest";
const reads = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock("./search-monitoring-discovery", () => ({ readOfficialOutdoorPage: reads.read }));
import { inspectSimulatorSource } from "./simulator-source-review";

const source = { name: "Example Golf", website: "http://example.org/about?utm_source=mail", bookingUrl: null };
const page = (html: string, finalUrl = "https://example.org/") => ({ html: `<h1>Example Golf</h1>${html}`, finalUrl });
beforeEach(() => reads.read.mockReset());

describe("diagnostic simulator source review", () => {
  it("reads only the normalized official homepage and one unambiguous related page", async () => {
    reads.read.mockResolvedValueOnce(page('<a href="/golf-simulators?utm_campaign=winter">Golf simulators</a>'))
      .mockResolvedValueOnce(page('<p>Public simulator bay rentals</p><a href="https://booking.example.net/public-booking">Book a simulator</a>', "https://example.org/golf-simulators"));
    const report = await inspectSimulatorSource(source);
    expect(reads.read.mock.calls).toEqual([
      ["https://example.org/", "https://example.org/"],
      ["https://example.org/golf-simulators", "https://example.org/"],
    ]);
    expect(report).toMatchObject({ reason: "CHECK_PUBLIC_SIMULATOR_LINKS", urls: [
      "https://booking.example.net/public-booking", "https://example.org/golf-simulators",
    ], fingerprint: expect.stringMatching(/^[a-f0-9]{64}$/) });
  });

  it("never fetches external booking leads and limits output to four stable candidates", async () => {
    reads.read.mockResolvedValue(page('<p>Indoor golf simulators</p>' + Array.from({ length: 7 }, (_, n) =>
      `<a href="https://booking.example.net/public-booking-${n}">Book a simulator</a>`).reverse().join("")));
    const report = await inspectSimulatorSource(source);
    expect(report.urls).toEqual(Array.from({ length: 4 }, (_, n) => `https://booking.example.net/public-booking-${n}`));
    expect(reads.read).toHaveBeenCalledOnce();
    reads.read.mockResolvedValue(page('<p>Indoor golf simulators</p>' + Array.from({ length: 7 }, (_, n) =>
      `<a href="https://booking.example.net/public-booking-${n}">Book a simulator</a>`).join("")));
    expect((await inspectSimulatorSource(source)).fingerprint).toBe(report.fingerprint);
  });

  it.each(["https://user:password@example.org/", "https://127.0.0.1/", "https://localhost/", "https://example.org/#secret",
    "https://example.org/?session=secret", "https://example.org/checkout", "https://example.org/api/booking", "file:///private"])
    ("does not read unsafe website %s", async website => {
      expect(await inspectSimulatorSource({ ...source, website })).toMatchObject({ reason: "UNSAFE_OFFICIAL_WEBSITE", urls: [] });
      expect(reads.read).not.toHaveBeenCalled();
    });

  it("excludes transactions, credentials, fragments, secrets and unrelated reservations", async () => {
    const links = ["/checkout", "/account", "/api/booking", "/public-booking?token=private", "/public-booking#private",
      "https://user:password@booking.example.net/public-booking", "/public-booking?date=2030-01-01"];
    reads.read.mockResolvedValue(page('<p>Public golf simulator rentals</p>' + links.map(url => `<a href="${url}">Book simulator</a>`).join("") +
      '<a href="/restaurant-booking">Book a dining table</a>'));
    const report = await inspectSimulatorSource(source);
    expect(report).toMatchObject({ reason: "SIMULATOR_DETAILS_WITHOUT_BOOKING_LINK", urls: [] });
    expect(reads.read).toHaveBeenCalledOnce();
  });

  it("does not pick an arbitrary details page or read beyond its one-page budget", async () => {
    reads.read.mockResolvedValue(page('<a href="/simulator-east">East golf simulator</a><a href="/simulator-west">West golf simulator</a>'));
    await inspectSimulatorSource(source);
    expect(reads.read).toHaveBeenCalledOnce();
  });

  it("distinguishes absent source, failed read, unsafe redirect, missing identity and sign-in evidence", async () => {
    expect((await inspectSimulatorSource({ ...source, website: null })).reason).toBe("NO_OFFICIAL_WEBSITE");
    reads.read.mockRejectedValueOnce(Error("private transport failure"));
    expect((await inspectSimulatorSource(source)).reason).toBe("OFFICIAL_SITE_UNAVAILABLE");
    reads.read.mockResolvedValueOnce(page("simulator", "https://unrelated.example.net/"));
    expect((await inspectSimulatorSource(source)).reason).toBe("OFFICIAL_REDIRECT_REJECTED");
    reads.read.mockResolvedValueOnce({ html: "Another venue simulator", finalUrl: "https://example.org/" });
    expect((await inspectSimulatorSource(source)).reason).toBe("VERIFY_SIMULATOR_IDENTITY");
    reads.read.mockResolvedValueOnce(page("Indoor golf simulator: account required"));
    expect((await inspectSimulatorSource(source)).reason).toBe("CHECK_SIMULATOR_SIGN_IN");
  });

  it("ignores cosmetic text changes but fingerprints changed relevant booking evidence", async () => {
    reads.read.mockResolvedValue(page('<p>Golf simulator rentals</p><a href="https://booking.example.net/public-booking?utm_source=one">Book simulator</a>'));
    const first = await inspectSimulatorSource(source);
    reads.read.mockResolvedValue(page('<p>Different footer. Golf simulator rentals</p><a href="https://booking.example.net/public-booking?utm_source=two">Book simulator</a>'));
    expect((await inspectSimulatorSource(source)).fingerprint).toBe(first.fingerprint);
    reads.read.mockResolvedValue(page('<p>Golf simulator rentals</p><a href="https://other.example.net/public-booking">Book simulator</a>'));
    expect((await inspectSimulatorSource(source)).fingerprint).not.toBe(first.fingerprint);
  });
});
