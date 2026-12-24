// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import { connect, googleReader, googleSettings } from "./google";
import { property } from "./pages";

const mocks = vi.hoisted(() => ({
  create: vi.fn(), getAccessToken: vi.fn(), oidc: vi.fn(),
  credentials: vi.fn(), getTokenInfo: vi.fn(), scope: undefined as string | undefined
}));
vi.mock("@vercel/oidc", () => ({ getVercelOidcToken: mocks.oidc }));
vi.mock("google-auth-library", () => ({
  OAuth2Client: class {
    constructor(id: string, secret: string) {
      mocks.create(id, secret);
    }
    credentials = { scope: mocks.scope };
    setCredentials = mocks.credentials;
    getAccessToken = mocks.getAccessToken;
    getTokenInfo = mocks.getTokenInfo;
  },
  IdentityPoolClient: class {
    constructor(options: unknown) {
      mocks.create(options);
    }
    getAccessToken = mocks.getAccessToken;
  }
}));
afterEach(() => {
  mocks.scope = undefined;
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

const oauth = {
  clientId: "test-client.apps.googleusercontent.com",
  clientSecret: "example",
  refreshToken: "example-refresh"
};
const scope = "https://www.googleapis.com/auth/webmasters.readonly";

it("enables OAuth only in production and never falls back from invalid JSON to another reader", () => {
  vi.stubEnv("GSC_PROVIDER", "projects/12/locations/global/workloadIdentityPools/one/providers/two");
  vi.stubEnv("GSC_SERVICE_ACCOUNT", "reader@sample.iam.gserviceaccount.com");
  vi.stubEnv("GSC_READER_OAUTH", "\uFEFF" + JSON.stringify(oauth));
  vi.stubEnv("VERCEL_ENV", "preview");
  expect(googleSettings()).toBeNull();
  vi.stubEnv("VERCEL_ENV", "production");
  expect(googleSettings()).toEqual(oauth);
  for (const value of ["{", "{}", JSON.stringify({ ...oauth, refreshToken: "  " }),
    JSON.stringify({ ...oauth, endpoint: "https://example.org" })]) {
    vi.stubEnv("GSC_READER_OAUTH", value);
    expect(googleSettings()).toBeNull();
  }
});

it("checks refreshed OAuth scopes and sends only the short-lived access token to Google", async () => {
  mocks.scope = scope;
  mocks.getAccessToken.mockResolvedValueOnce({ token: "short-lived" });
  const api = await connect(oauth);
  expect(mocks.create).toHaveBeenCalledWith(oauth.clientId, oauth.clientSecret);
  expect(mocks.credentials).toHaveBeenCalledWith({ refresh_token: oauth.refreshToken });
  expect(mocks.oidc).not.toHaveBeenCalled();
  const post = vi.fn().mockResolvedValueOnce(Response.json({}));
  vi.stubGlobal("fetch", post);
  await api.traffic("2026-12-24");
  expect(post.mock.calls[0][1].headers.Authorization).toBe("Bearer short-lived");
  expect(JSON.stringify(post.mock.calls)).not.toContain(oauth.refreshToken);
});

it("confirms scopes with Google if missing and rejects additional permissions or revoked grants", async () => {
  mocks.getAccessToken.mockResolvedValueOnce({ token: "one" }).mockResolvedValueOnce({ token: "two" });
  mocks.getTokenInfo.mockResolvedValueOnce({ scopes: [scope] }).mockResolvedValueOnce({ scopes: [scope, "other"] });
  await expect(connect(oauth)).resolves.toHaveProperty("inspect");
  await expect(connect(oauth)).rejects.toThrow(/^identity$/);
  mocks.scope = "https://www.googleapis.com/auth/webmasters";
  mocks.getAccessToken.mockResolvedValueOnce({ token: "three" });
  await expect(connect(oauth)).rejects.toThrow(/^identity$/);
  mocks.getAccessToken.mockRejectedValueOnce(new Error("sensitive diagnostic"));
  await expect(connect(oauth)).rejects.toThrow(/^identity$/);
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
