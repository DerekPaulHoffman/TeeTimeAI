# Monitor Google indexing

Open [Google indexing](https://teetimespot.com/operator/search-console) from the private site overview. A verified operator account is required. This is an inspection and prioritization report. It cannot submit URLs, inspect Google's pending request queue, or guarantee indexing.

## Read the report

- **Request next** lists only current inspection results that Google describes as unknown, discovered but unindexed, or crawled but unindexed. Check the inspection link for a recent request before submitting once in Search Console.
- **Fix first** separates blocked pages, canonical conflicts, redirects, failed fetches and other indexing errors. **Review** holds unfamiliar results. **Waiting** includes missed or stale readings. **Indexed** requires a passing index verdict without a conflicting signal.
- A lost indexed page gets 100 priority points. Edits since the last crawl add 35. Web search impressions add up to 30 on a logarithmic scale and clicks add 20. Discovery pages add 15 and an old or missing crawl adds 10. Ties use the oldest crawl and then the URL. Traffic is aggregated by page for 28 days ending three days before the scan, using finalized data only. Missing rows receive no traffic points.
- The report uses the current public sitemap generator at the start of each Pacific day. Newly published pages join the next snapshot. The API reports Google's stored version. A live check is still useful before requesting a recrawl.

## Production setup

Use one of the two methods below. Both query only the exact URL-prefix property `https://teetimespot.com/`. The scheduled endpoint requires the existing cron secret. Remove the reader settings and redeploy to disable monitoring.

### Read-only user access

Create a dedicated Google OAuth desktop client in the existing production project with Search Console enabled. Use an installed-app loopback flow with PKCE, a random state and offline consent for `https://www.googleapis.com/auth/webmasters.readonly` alone. This Google permission covers all properties available to the consenting account, including future ones. Verify the refreshed scope and the property before activating.

Pass the resulting JSON object with fields `clientId`, `clientSecret` and `refreshToken` through standard input to Vercel as the sensitive production-only variable `GSC_READER_OAUTH`. Never put credentials in command arguments, files in the repository or client code. Redeploy and verify a completed scan. Renew revoked or expired grants with fresh consent. This configuration takes priority over federation and fails closed on malformed credentials or additional scopes.

### Federated service account

Use the existing Google Cloud project. Enable Search Console, IAM, Security Token Service and IAM Service Account Credentials. Give a dedicated service account Restricted access to the exact URL-prefix property `https://teetimespot.com/` in Search Console. No project role or JSON key is required.

Follow [Vercel's Google Cloud federation instructions](https://vercel.com/docs/oidc/gcp) using the team issuer and Google's default audience. Map `google.subject` to `assertion.sub`. Restrict the provider to the production subject, immutable Vercel project ID and team ID. Grant Workload Identity User on the reader service account to that exact subject only. Set two server-side variables for production only and redeploy.

- `GSC_PROVIDER` holds `projects/NUMBER/locations/global/workloadIdentityPools/POOL/providers/PROVIDER`.
- `GSC_SERVICE_ACCOUNT` holds the reader service account email.

The Google client exchanges a Vercel identity for a short-lived token scoped to `webmasters.readonly`.

## Operation and recovery

Vercel calls `/api/cron/search-console` at minute 17 each hour. A unique daily maintenance run in Postgres reserves calls before dispatch. A six-minute lease covers the four-minute function. Each invocation checks up to 400 pages in groups of four, spaced at least 600 ms apart. The 1,500 daily reservation cap leaves headroom under [Google's API limits](https://developers.google.com/webmaster-tools/limits). Older results rotate first. Completed days and quota stops are skipped until the next Pacific day. A timeout can cost one reserved group of 40. Unfinished pages resume on the next invocation.

The latest `AutomationRun` for `google-search-console-v1` stores sanitized page results, aggregate traffic and progress. Inspect the operator report for identity, permission or quota errors. Verify the binding for identity errors and check API activation and property membership for access errors. After a repair, use Run in Vercel Cron Jobs after the lease expires. Confirm checked counts and Google inspection links before treating setup as complete. Do not log raw Google responses or credentials.

Run the isolated Postgres test against a freshly migrated, disposable local database named `tts_gsc_test` by setting `GSC_TEST_DATABASE_URL` and `DATABASE_URL` to its local connection and invoking `npx vitest run src/lib/search-console/scan.postgres.test.ts`.
