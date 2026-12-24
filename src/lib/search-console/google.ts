import { getVercelOidcToken } from "@vercel/oidc";
import { IdentityPoolClient, OAuth2Client } from "google-auth-library";
import { z } from "zod";

import { inspectionResponse, property } from "./pages";

export class GoogleIssue extends Error {
  constructor(readonly kind: "identity" | "access" | "quota" | "temporary") {
    super(kind);
  }
}

const readOnlyScope = "https://www.googleapis.com/auth/webmasters.readonly";
const oauthSettings = z.strictObject({
  clientId: z.string().trim().regex(/^[\w-]+\.apps\.googleusercontent\.com$/),
  clientSecret: z.string().trim().min(1),
  refreshToken: z.string().trim().min(1)
});

export function googleSettings() {
  const oauth = process.env.GSC_READER_OAUTH?.trim();
  if (oauth) {
    if (process.env.VERCEL_ENV !== "production") return null;
    try {
      return oauthSettings.parse(JSON.parse(oauth));
    } catch {
      // Invalid credentials must never appear in diagnostics or select a different account.
      return null;
    }
  }
  const provider = process.env.GSC_PROVIDER?.trim();
  const account = process.env.GSC_SERVICE_ACCOUNT?.trim();
  if (
    !provider ||
    !/^projects\/\d+\/locations\/global\/workloadIdentityPools\/[a-z0-9-]+\/providers\/[a-z0-9-]+$/.test(
      provider
    ) ||
    !account ||
    !/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(account)
  )
    return null;
  return { provider, account };
}

export async function connect(settings: NonNullable<ReturnType<typeof googleSettings>>) {
  try {
    if ("refreshToken" in settings) {
      const client = new OAuth2Client(settings.clientId, settings.clientSecret);
      client.setCredentials({ refresh_token: settings.refreshToken });
      const { token } = await client.getAccessToken();
      if (!token) throw new GoogleIssue("identity");
      const scopes = client.credentials.scope?.trim().split(/\s+/) ??
        (await client.getTokenInfo(token)).scopes;
      if (scopes.length !== 1 || scopes[0] !== readOnlyScope) throw new GoogleIssue("identity");
      return googleReader(token);
    }
    const client = new IdentityPoolClient({
      audience: "//iam.googleapis.com/" + settings.provider,
      subject_token_type: "urn:ietf:params:oauth:token-type:jwt",
      token_url: "https://sts.googleapis.com/v1/token",
      service_account_impersonation_url:
        "https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/" +
        settings.account +
        ":generateAccessToken",
      subject_token_supplier: {
        getSubjectToken: () =>
          getVercelOidcToken({ audience: "https://iam.googleapis.com/" + settings.provider })
      },
      scopes: [readOnlyScope]
    });
    const { token } = await client.getAccessToken();
    if (!token) throw new GoogleIssue("identity");
    return googleReader(token);
  } catch {
    throw new GoogleIssue("identity");
  }
}

const analyticsResponse = z.object({
  rows: z
    .array(
      z.object({
        keys: z.tuple([z.string()]),
        clicks: z.number().nonnegative(),
        impressions: z.number().nonnegative()
      })
    )
    .optional()
});

export function googleReader(token: string) {
  async function post(endpoint: string, body: object): Promise<unknown> {
    const response = await fetch(endpoint, {
      method: "POST",
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: JSON.stringify(body)
    });
    if (!response.ok) {
      if (
        response.status === 429 ||
        (response.status === 403 &&
          /quota|rateLimitExceeded|resource_exhausted/i.test(await response.text()))
      ) {
        throw new GoogleIssue("quota");
      }
      throw new GoogleIssue([401, 403].includes(response.status) ? "access" : "temporary");
    }
    return response.json();
  }
  return {
    async inspect(url: string) {
      const data = await post("https://searchconsole.googleapis.com/v1/urlInspection/index:inspect", {
        siteUrl: property,
        inspectionUrl: url,
        languageCode: "en-US"
      });
      return inspectionResponse.parse(data).inspectionResult;
    },
    async traffic(date: string) {
      const ago = (days: number) =>
        new Date(Date.parse(date) - days * 86_400_000).toISOString().slice(0, 10);
      const data = await post(
        "https://www.googleapis.com/webmasters/v3/sites/" +
          encodeURIComponent(property) +
          "/searchAnalytics/query",
        {
          startDate: ago(30),
          endDate: ago(3),
          dimensions: ["page"],
          type: "web",
          dataState: "final",
          rowLimit: 25000
        }
      );
      return new Map(
        analyticsResponse
          .parse(data)
          .rows?.map(({ keys, clicks, impressions }) => [keys[0], { clicks, impressions }])
      );
    }
  };
}
