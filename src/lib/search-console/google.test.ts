// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import { connect, googleReader, googleSettings } from "./google";
import { property } from "./pages";

const mocks = vi.hoisted(() => ({ create: vi.fn(), getAccessToken: vi.fn(), oidc: vi.fn() }));
vi.mock("@vercel/oidc", () => ({ getVercelOidcToken: mocks.oidc }));
vi.mock("google-auth-library", () => ({
  IdentityPoolClient: class {
    constructor(options: unknown) {
      mocks.create(options);
    }
    getAccessToken = mocks.getAccessToken;
  }
}));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

it("uses a provider-specific production identity and read-only scope", async () => {
  const provider = "projects/12345/locations/global/workloadIdentityPools/test-pool/providers/test-issuer";
  const account = "reader@sample.iam.gserviceaccount.com";
  vi.stubEnv("GSC_SERVICE_ACCOUNT", account);
  vi.stubEnv("GSC_PROVIDER", provider + "?evil");
  expect(googleSettings()).toBeNull();
  vi.stubEnv("GSC_PROVIDER", provider);
  expect(googleSettings()).toEqual({ account, provider });
  mocks.getAccessToken.mockResolvedValueOnce({ token: "example" });
  await connect({ account, provider });
  const options = mocks.create.mock.calls[0][0];
  expect(options.scopes).toEqual(["https://www.googleapis.com/auth/webmasters.readonly"]);
  await options.subject_token_supplier.getSubjectToken();
  expect(mocks.oidc).toHaveBeenCalledWith({ audience: "https://iam.googleapis.com/" + provider });
  mocks.getAccessToken.mockRejectedValueOnce(new Error("private token"));
  await expect(connect({ account, provider })).rejects.toThrow(/^identity$/);
});

it("uses only aggregate page traffic and Google index reads with exact property URLs", async () => {
  const url = property + "courses/a";
  const mock = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ rows: [{ keys: [url], impressions: 45, clicks: 3 }] }))
    .mockResolvedValueOnce(
      Response.json({
        inspectionResult: { indexStatusResult: { verdict: "PASS", referringUrls: ["private"] } }
      })
    );
  vi.stubGlobal("fetch", mock);
  const api = googleReader("test");
  expect((await api.traffic("2026-12-24")).get(url)).toEqual({ impressions: 45, clicks: 3 });
  expect(await api.inspect(url)).toEqual({ indexStatusResult: { verdict: "PASS" } });
  expect(JSON.parse(mock.mock.calls[0][1].body)).toMatchObject({
    dimensions: ["page"],
    startDate: "2026-11-24",
    endDate: "2026-12-21"
  });
  expect(mock.mock.calls[1][0]).toBe("https://searchconsole.googleapis.com/v1/urlInspection/index:inspect");
  expect(JSON.parse(mock.mock.calls[1][1].body)).toEqual({
    siteUrl: property,
    inspectionUrl: url,
    languageCode: "en-US"
  });
  expect(mock.mock.calls[1][1]).toMatchObject({
    cache: "no-store",
    redirect: "error",
    headers: { Authorization: "Bearer test" }
  });
});
it.each([
  [429, "quota"],
  [403, "quota"],
  [401, "access"],
  [500, "temporary"]
] as const)("reports %i without exposing diagnostics", async (status, kind) => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("private quota detail", { status })));
  await expect(googleReader("test").inspect(property)).rejects.toMatchObject({ kind, message: kind });
});
