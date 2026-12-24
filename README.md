# Tee Time Spot

Tee Time Spot is an alert-only availability assistant for public outdoor golf and verified public simulator rentals. The golfer books direct.

The product helps a golfer answer one practical question: "Where can I play, at the courses I actually like, in the window I am free?" A user enters a location and search distance (15 miles by default), picks nearby public courses, ranks 1 to 5 favorites, chooses a future date, time window, player count, and alert recipients, then receives an email when a matching tee time appears. The first check inspects each official course surface before classifying monitoring coverage. For dates beyond a course's booking window, Tee Time Spot records provider-confirmed release rules when available, tells the golfer when booking opens, and starts checking at that course-local date and time. The user finishes booking directly on the official course website.

Search windows are interpreted in each selected course's IANA timezone. The browser timezone is stored with the search for recipient-facing timestamps; instant alerts show the course-local time as the booking source of truth and also show the golfer's local time when it differs.

Tee Time Spot does not book, hold, reserve, pay for, bypass controls, or enter account-specific checkout flows.

## Current State

- [Private Google indexing report](docs/search-console.md) — sitemap coverage, page traffic and priorities for manual review.
- Product name: `Tee Time Spot`
- Domain: `https://teetimespot.com`
- Vercel project: `teetimeai`
- Production release and recovery guide: see `docs/deployment-status.md`; Git, Vercel, migrations, and structured automation audits hold per-run evidence.
- Production aliases: `https://teetimespot.com`, `https://www.teetimespot.com`, `https://teetimeai.vercel.app`
- App runtime: Next.js on Vercel with Neon Postgres
- Worker runtime: local or scheduled Codex automation using repo scripts and Postgres state
- POC notification channel: email only
- Optional private operator phone notifications for new customer alerts and their five-minute status: [setup and recovery](docs/operator-alert-notifications.md)
- Initial supported booking platform: ForeUP public tee sheets
- Initial known adapters/data: Tashua Knolls, H. Smith Richardson, and Oak Hills style ForeUP metadata

## Product Decision Log

These decisions are the current contract for future work.

### Waitlist Assistant, Not Marketplace

Tee Time Spot is not trying to become GolfNow or a full booking marketplace in v1. The UX should be closer to a waitlist assistant:

- Capture intent once.
- Watch ranked courses.
- Alert only when a matching slot opens.
- Send the golfer to the official course booking page.

Marketplace browsing, deal merchandising, broad inventory search, checkout, loyalty, and payments are intentionally out of scope for the proof of concept.

### Alert Only

The product must always be clear that Tee Time Spot finds openings and sends links. It does not complete tee times for the user.

Allowed:

- Read public, signed-out availability without entering a booking transaction.
- Normalize available slots into `TeeTimeMatch`.
- Send email alerts with official booking links.
- Let users pause, resume, edit, or remove saved searches.

Not allowed:

- Enter checkout.
- Pay.
- Hold or reserve tee times.
- Create course-specific user accounts for booking.
- Use verification codes.
- Bypass captchas, queues, rate limits, or access controls.
- Automate a course that blocks automated retrieval.

### Simulator Mode

Simulator result cards and direct-name matches check public sessions through `/api/courses/check-sessions`, independently of outdoor tee sheets. Each card shows checking progress, complete start/end intervals in venue-local time, or a distinct empty, unopened, unsupported, busy, or failed result. The selected date, time window and session length invalidate prior results; `Any` reads every verified duration that fits, sequentially under the existing provider lease. Missing support never becomes an empty successful calendar. Browsing does not save demand, start workflows, send email, or update offering health, and public responses omit customer and provider configuration data.

The compact search rail separates `Golf` / `Simulator` venue selection from mode-specific filters. Golf shows course layout (`Any`, `9-hole`, `18-hole`); Simulator shows `Number of hours`, defaulting to `Any`. An explicit null `durationMinutes` persists Any, while omitted legacy API values still default to 60 minutes. Any checks every verified published session length that fits the venue-local search window, retains each complete same-bay interval, and reports the actual intervals in alerts. Simulator searches use the same results, ranking, `Notify me` action and dashboard, with up to five ranked venues. The normal 1–4 player selector remains saved context; it is not a simulator capacity or availability filter. `CourseOffering` keeps simulator access, booking links, supported durations, provider configuration and health independent from outdoor golf at the same venue. Existing alerts default to outdoor mode; a saved alert's mode cannot change.

The Connecticut pilot includes the six Golf Lounge 18 locations, ZSTRICT Stamford, and the reviewed X-Golf Stratford offering. Nationwide simulator discovery uses separate Places queries and caches behind the shared UI. Every likely simulator remains visible and can receive a saved alert request before its booking system is supported. The server verifies venue identity, saves unknown rentals as `UNVERIFIED`, and starts the first check immediately. Status emails distinguish missing support from no matching openings; a real support gap enters the offering-scoped engineering queue. Availability emails still require verified public rental access and a complete supported session. Known `maxPartySize` is metadata; player count does not filter simulator availability. See [simulator setup, provider evidence, and rollout](docs/simulator-mode.md). `SIMULATOR_MODE_ENABLED` defaults off until migrations and deployment are complete.

### Public Course Discovery

Course discovery combines Google Places Nearby Search constrained to the `golf_course` primary-type family with a bounded Text Search for `public golf courses`. The text results recover real courses that Google sometimes returns without any golf type, while the requested radius is still enforced locally.

The app currently filters likely non-public or non-course results because Google Places can include stores, simulators, and private clubs in the broader golf surface. Current filters require:

- Normally requires `primaryType === "golf_course"` and `types` to include `golf_course`
- Allows an untyped semantic fallback only when the public-course query returned it, the name explicitly says `Golf Course` or `Golf Links`, an official website is present, and no conflicting primary type exists
- `businessStatus` is absent or `OPERATIONAL`
- Excludes non-course primary types and explicit indoor/simulator surfaces without rejecting a real outdoor course solely because Google attached a noisy secondary indoor tag
- Excludes generic ancillary surfaces such as club fitting, pro shops, general stores, clubhouses, driving ranges, simulators, and junior or disc-golf clubs
- Rejects explicit private/member names and club-first listings that do not identify themselves as golf or a playable course surface
- Collapses separate Place IDs that normalize to the same course identity at the same address or within the same venue, while preserving distinct co-located courses

This is intentionally conservative. False positives, such as stores or private clubs, should be filtered before they reach the ranking UX. False negatives should be fixed carefully with evidence from the real Places result and the official course website.

Evidence-backed exceptions and identity corrections live in `GooglePlaceReview` in Neon, keyed by exact Google Place ID. Active reviews can recover a verified public course, exclude a verified private or non-course result, correct canonical identity fields, or collapse provider aliases without a code deployment. Operators manage these records with the dry-run-first command below; add `--apply` only after reviewing the normalized output:

```powershell
npm run automation:place-review -- upsert --place-id <place-id> --name <review-name> --classification <classification> --evidence-url <https-url> --reviewed-at <YYYY-MM-DD> [options]
```

### One Group, Not an Outing

Searches are capped to `1` through `4` players. This keeps the POC focused on a normal tee-time group and avoids implying large-group or event handling.

### Ranked Course Preferences

Signed-in golfers can star outdoor courses in nearby and direct results, including individual courses at a shared facility. Open **Favorite courses** on the search page to start an alert without another location search. In **Notify me**, add other favorites and move courses up or down. Removing a course from an alert draft leaves its star in place. Removing a star leaves existing alerts unchanged.

Users must select at least 1 course and can select up to 5 courses. Ranking matters:

- Rank 1 is the golfer’s first choice for this alert.
- The automation should prefer higher-ranked courses when presenting/alerting equivalent matches.
- Course preferences are durable data, not temporary UI state.

### Several dates in one alert

Select **Repeat weekly** in the calendar, choose weekdays and an inclusive date range, then review the dates and apply them. This works when setting up or editing an alert. The alert watches only the dates in the preview, up to 12. It ends after the last date. Reopen the calendar to add or skip individual days. Cancel leaves the previous selection intact.

Select **Choose multiple dates** in the calendar to watch up to 12 dates with the same ranked courses, time window, players and recipients. Search previews use the earliest date. The dashboard shows one alert with results by date. Checking, pausing, resuming, editing, removing and confirming a stop from an email apply to the group. A date that reaches the end of its local window expires independently.

Create and full edit requests accept `dates?: string[]` alongside the required `date`. Use calendar strings in `YYYY-MM-DD` format and put the earliest selected day in `date`. The weekly picker submits the same bounded list. The server rejects empty or oversized lists and invalid dates, sorts and deduplicates the list, and checks eligibility in the selected venues' time zones. A full edit of a grouped alert must include the complete desired date list. A status-only change needs no dates.

To verify scheduling, set `DATABASE_URL` and `ALERT_DATES_TEST_DATABASE_URL` to the same isolated, migrated `alert_dates_test` database on `127.0.0.1` without query parameters. Run `npm run dev` until the Workflow handlers have compiled. With `WEEKLY_LOCAL_WORKFLOW=1`, run `npx vitest run src/lib/searches/weekly-alert-schedule.postgres.test.ts`. This test creates and edits outdoor and simulator alerts through the API, runs each date's workflow locally and compares each wake-up with PostgreSQL. It replaces authentication, provider checks and notifications with test fixtures.

Each date uses a separate `TeeSearch` with its own workflow, booking window, probes, matches and delivery retries. Setup and matching emails remain date-specific. The owner and `alertGroupId` identify one alert slot, with a unique date per group. Single-date legacy rows retain a null group. Outdoor matches can retain their exact confirmation across a later successful check of a different date for up to 30 minutes. A failure, a newer check for the same date or a gap in dated evidence invalidates that earlier confirmation.

Apply the additive `20261216190000_group_alert_dates` and `20261216190100_keep_date_confirmations` migrations before deploying this code. To exercise the persistence tests, point both `DATABASE_URL` and `ALERT_DATES_TEST_DATABASE_URL` to the same isolated, migrated local `alert_dates_test` database and run `npx vitest run src/lib/searches/alert-dates.postgres.test.ts`.

### Extra Alert Emails

Each search can include up to `3` additional alert recipients. This supports sending alerts to playing partners without adding SMS or account complexity in v1.

Implementation notes:

- Stored on `TeeSearch.additionalEmails`.
- Normalized to lowercase and deduped.
- Editable from the dashboard.
- Rendered in dashboard cards as an email stat.

### Feedback Flow

The site includes a feedback widget and API because the POC is explicitly about proving whether people will use the product.

The Tee Time Spot Discord at `https://discord.gg/ThexF85xCd` is the public community for longer-form feedback and product suggestions. The site links to it from the global navigation, feedback panel, and footer.

Feedback events are stored in Postgres:

- `WebsiteEvent` for page/interaction events.
- `WebsiteFeedback` for like/dislike/broken feedback, optional details, page, and contact email.

Feedback capture is product data, not cosmetic UI. Do not remove it during design work.

### Branding

Canonical user-facing name: `Tee Time Spot`.

The old project/repo name `TeeTimeAI` still appears in physical paths, GitHub URLs, and some provider project names. User-facing UI, metadata, copy, package name, and docs should use Tee Time Spot unless referring to the historical repo name.

The purchased domain intentionally does not include `ai`.

### Design Direction

The current UI was redesigned from a Figma Make direction. Important visual decisions:

- Image-led, full-bleed golf hero.
- Dark glass navigation.
- Large `Tee Time Spot` first-viewport brand signal.
- Action-focused onboarding, not a marketing landing page.
- Map/list style course discovery with photos when Places returns them.
- Every successful alert course check saves its observed public tee sheet in the existing probe evidence, including slots outside that alert's matching window. The public known-times API can reuse these observations for two hours, with newer empty sheets removing older times. Alert email matching remains scoped to saved demand.
- Search results actively check each persisted public course using `/api/courses/check-times` for the selected date and party size. Two browser workers share the existing server provider concurrency limits. Each course shows waiting/checking progress, then normalized times, an empty result, a closed booking date, or a clear unavailable/busy result. Changing the date/party size or searching again starts fresh checks and cancels stale browser responses. This route reads public availability without creating an alert, starting a workflow, sending email, or changing customer monitoring health. Provider slots are filtered to the course-local date and selected time window. Unsupported or inaccessible courses retain the official-site path. Public responses contain no owner, search, recipient, or provider metadata.
- Dashboard focused on active alerts, ranked courses, status, matches, and controls.
- Email preview that shows the actual alert email and direct official booking link.
- Feedback widget remains available across the app.

Figma Make links are not normal Figma design files. The Figma MCP supports `get_design_context` for `/make/` URLs with node `0:1`, but normal `get_metadata` and `get_screenshot` are not supported for Figma Make files. Use the MCP output for source/assets and browser screenshots of the Figma Make preview for visual parity.

## Tech Stack

- Next.js 16 App Router
- React 19
- TypeScript
- Prisma 7
- Neon Postgres
- Clerk accounts, gated by `CLERK_AUTH_READY`
- Resend email
- Google Places API (New)
- Playwright browser smoke tests
- Vitest unit/integration tests
- Vercel hosting, domains, and environment management
- Local/scheduled Codex automation scripts

## High-Level Architecture

```text
User browser
  -> Next.js app
    -> Google Places discovery and photo proxy
    -> Search validation with Zod
    -> Prisma/Neon persisted searches
    -> Dashboard management and feedback APIs

Codex automation
  -> Reads active TeeSearch rows
  -> Checks Course automation eligibility and policy notes
  -> Runs known course/platform adapters
  -> Records CourseProbe outcomes
  -> Upserts TeeTimeMatch rows
  -> Sends Resend alerts for new pending matches
  -> Marks alerts sent/suppressed idempotently
```

## Data Model

Core models:

- `User`: Clerk user reference; legacy guest-style records are claimed by a matching account when that golfer signs in.
- `Course`: canonical current course profile, including identity/location, official contact details, typed booking method, booking phone, detected booking URL/platform, automation eligibility/reason, provider metadata, course-specific booking-window intelligence, and intelligence verification/review timestamps.
- `TeeSearch`: user, date, start/end time, players, cadence, status, and additional alert emails.
- `CoursePreference`: ranked join from a search to selected courses.
- `FavoriteCourse`: one saved outdoor course per account and course ID, independent of alerts. Apply migration `20261216102000_save_favorite_courses` before deploying the favorites API. The optional Postgres tests use `FAVORITES_TEST_DATABASE_URL` with a dedicated local database named `favorites`.
- `CourseProbe`: per-course automation observation, outcome, message, evidence, raw summary, and optional automation run.
- `CourseAutomationDiscovery`: append-only evidence history for learned booking access, platform metadata, automation classification, sources, and confidence. Accepted findings update the reusable `Course` snapshot.
- `TeeTimeMatch`: normalized available slot evidence, available spots, optional price/holes, booking URL, first/last seen, and alert status.
- `AutomationRun`: durable record for poll/improvement runs, prompt version, outcome, errors, changed files, and notes.
- `WebsiteEvent`: product analytics events.
- `WebsiteFeedback`: feedback submissions.

Important enums:

- `SearchStatus`: `ACTIVE`, `PAUSED`, `COMPLETED`, `CANCELLED`
- `AutomationEligibility`: `UNKNOWN`, `ALLOWED`, `BLOCKED`, `NEEDS_REVIEW`
- `DetectedPlatform`: `UNKNOWN`, `FOREUP`, `GOLFNOW`, `TEEITUP`, `CHRONOGOLF`, `CLUB_CADDIE`, `CUSTOM`
- `BookingMethod`: `UNKNOWN`, `PUBLIC_ONLINE`, `PHONE_ONLY`, `ONLINE_OR_PHONE`, `CONTACT_COURSE`, `WALK_IN`
- `AutomationReason`: `NONE`, `NO_ONLINE_BOOKING`, `UNSUPPORTED_PLATFORM`, `AUTOMATION_PROHIBITED`, `ACCOUNT_REQUIRED`, `CAPTCHA_OR_QUEUE`, `TEMPORARILY_UNAVAILABLE`, `OTHER`
- `ProbeOutcome`: `MATCH_FOUND`, `NO_MATCH`, `BLOCKED_POLICY`, `BLOCKED_AUTH`, `BLOCKED_TOOLING`, `FETCH_FAILED`, `NEEDS_ADAPTER`
- `AlertStatus`: `PENDING`, `SENT`, `SUPPRESSED`
- `FeedbackSentiment`: `LIKE`, `DISLIKE`, `BROKEN`

## Application Surfaces

### Home And Intake

The homepage lets users:

- Understand Tee Time Spot immediately.
- Use browser geolocation or typed city/ZIP fallback.
- Discover nearby likely-public golf courses.
- See course photos, addresses, ratings, and official site links when available.
- Select and rank 1 to 5 courses.
- For outdoor alerts, choose a date after today in every selected course's timezone, start/end time, and 1 to 4 players. Simulator alerts can use today when a full session still fits in every selected venue's local window. Their end time can be Midnight, meaning the end of the selected date. The server's calendar day and the golfer's display timezone do not determine venue-local eligibility.
- Use the signed-in account email for alerts and optionally add extra recipients.
- Sign in or create an account before saving a search, so it can be changed, paused, or stopped later.

The intake should not expose implementation terms like `Codex`, `Postgres`, `Clerk`, `Neon`, `adapter`, or `Google Places` in normal user-facing copy.

### Dashboard

The dashboard shows:

- Active alert count.
- Courses watched.
- Matches found.
- Saved searches.
- Search status.
- Date/time/player details.
- Course ranking and official links.
- Extra recipient count.
- Edit/pause/resume/remove controls when management is available.
- Recent pending matches.

Course discovery remains available while signed out. Creating and managing searches requires a Clerk account, and each dashboard is scoped to its authenticated owner.

### Email Preview

`/email-preview` renders the same alert HTML used by Resend, with fixed sample data and no email side effects.

The email must:

- Look like a Tee Time Spot alert.
- Show course, time, date, player count, and direct booking link.
- Use the Figma-style CTA `Book this tee time`.
- Explain that the link goes to the course's own booking page.
- Avoid implying Tee Time Spot books for the user.
- State availability is first come, first served.

### Feedback Widget

The feedback widget appears globally and lets users report:

- Like
- Dislike
- Broken
- Details
- Optional contact email

It posts to `/api/feedback`. Page/interaction events post to `/api/analytics/events`.

For an approved Facebook group post, use a tagged link such as
`https://teetimespot.com/golf-simulators?ref=facebook&group=ri-golf`.
Use only the short codes in `facebookGroups` in `src/lib/engagement/discovery-source.ts`.
Use `golf-ct` for GOLF CT and `ct-golf` for All Things Golf in Connecticut.
Use `ne-golfers` for Golfers of New England and `new-england` for Golf New England and Beyond.
The operator referral table shows public link opens, completed searches, alert starts,
new app accounts and saved alerts by group. Group rows are included in Facebook totals.
The link identifies the campaign even if forwarded. Untagged Facebook traffic stays
unassigned. No Facebook click IDs, profile details or raw referring URLs are stored.
The code follows the browser tab when storage is available. A first authenticated
favorites load or alert submission can count a new account. Repeat logins do not.
One successful save counts once even for a multi-date alert.
When a direct course-name lookup still returns no result, the search experience automatically
creates an unresolved `[COURSE_LOOKUP_MISS]` feedback item with the query and location context.
`npm run automation:inspect` surfaces unresolved feedback so the developer improvement loop can
investigate real missing-course reports.

## API Surfaces

Public/product APIs:

- `GET /api/location/geocode`
- `GET /api/courses/discover`
- `GET /api/courses/lookup`
- `GET /api/courses/photo`
- `POST /api/searches` (authenticated)
- `GET /api/searches` (authenticated)
- `PATCH /api/searches/[id]` (authenticated owner)
- `DELETE /api/searches/[id]` (authenticated owner)
- `POST /api/feedback`
- `POST /api/analytics/events`

Automation APIs:

- `GET /api/automation/active-searches`
- `POST /api/automation/probes`
- `POST /api/automation/matches`
- `POST /api/automation/alerts/[id]/sent`

Automation APIs require `AUTOMATION_API_KEY`.

## Environment Variables

Required for saved searches:

- `DATABASE_URL`

Useful for Neon/Prisma operations:

- `DATABASE_URL_UNPOOLED`

Required for live Google Places discovery:

- `GOOGLE_PLACES_API_KEY`

Required for the interactive course map:

- `NEXT_PUBLIC_GOOGLE_MAPS_BROWSER_API_KEY`
- `NEXT_PUBLIC_GOOGLE_MAPS_MAP_ID`

The browser key must have Google Maps JavaScript API enabled. Restrict it by HTTP
referrer for the deployed domains after verifying the map loads.

Required for live email sending:

- `RESEND_API_KEY`
- `ALERT_EMAIL_FROM`
- `RESEND_EMAIL_DOMAIN`
- `OPERATOR_ALERT_EMAIL` (receives deduplicated course-monitoring incident, escalation, and resolution emails)
- `OPERATOR_DASHBOARD_EMAILS` (server-only comma-separated allowlist for the read-only operator dashboard)
- `EMAIL_ACTION_SECRET` (signs bounded email alert-control links; keep separate from automation API access)
- `EMAIL_ACTION_SECRET_PREVIOUS` (optional, temporary verification fallback during rotation)

Required for automation endpoints/scripts:

- `AUTOMATION_API_KEY`

Required when the allowlisted local Chrome reader is enabled:

- `LOCAL_READER_DEVICE_TOKEN` (HMAC secret shared only with the operator-owned
  Chrome extension; keep separate from every other application authority)

The extension setup and read-only boundary are documented in
`tools/local-chrome-reader/README.md`.

Historical engagement URLs can be reduced to pathnames and legacy `metadata.searchId` fields removed
with the aggregate-only maintenance utility below. This mutates production data, so run it only with
explicit approval; the confirmation value is intentionally required and the utility never prints row
values:

```powershell
$env:CONFIRM_ENGAGEMENT_PRIVACY_SCRUB = "strip-query-hash-and-search-id"
npx vercel env run -e production -- npm run maintenance:scrub-engagement-privacy
Remove-Item Env:\CONFIRM_ENGAGEMENT_PRIVACY_SCRUB
```

Required for Clerk account mode:

- `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`
- `CLERK_SECRET_KEY`
- `CLERK_AUTH_READY=true`

Site metadata:

- `NEXT_PUBLIC_SITE_URL`
- `GOOGLE_SITE_VERIFICATION` (optional Search Console HTML meta token)
- `BING_SITE_VERIFICATION` (optional Bing Webmaster Tools HTML meta token)

Never commit secret values. Local env files and `.vercel/` are intentionally ignored.

## Local Setup

```powershell
npm install
npx vercel env pull .env.local --yes
npm run prisma:generate
npm run dev
```

Open:

```text
http://127.0.0.1:3000
```

The homepage can preview with demo course data before Google Places is configured. Saving searches requires a migrated database.

## Database Setup

For local schema work:

```powershell
npm run prisma:migrate
npm run seed:foreup
```

For production-style migration deploys, prefer the unpooled Neon URL and Prisma migrate deploy. On Windows, if `.env.local` is not automatically loaded by a command, explicitly set `DATABASE_URL` from `DATABASE_URL_UNPOOLED` before migration.

The seed script adds known ForeUP adapter metadata for the first supported public tee sheets.

ForeUP public checks recognize unrestricted `Online Reservations` and `Nonresident`
classes as well as explicit public-play captions. Generic online and nonresident
classes require affirmative configuration showing no booking protection, no booking
block, no deletion, and no pass requirement. Resident and passholder inventory is
not a fallback; missing flags or multiple eligible public classes remain unverified.

## Automation

Main commands:

```powershell
npm run automation:poll
npm run automation:inspect
npm run automation:improve
npm run automation:durable-operations -- upsert-course-evidence --file <validated-evidence.json>
```

In this workspace, the reliable environment-loaded command shape is:

```powershell
npx vercel env run -- npm run automation:poll
npx vercel env run -- npm run automation:inspect
```

`automation:poll`:

- Is a manual recovery command for due active searches, not the production scheduler.
- Queues only eligible `WAITING` searches with an atomic schedule-version, timestamp, status, and lease guard.
- Persists recovery intent in Postgres and never starts a Vercel Workflow from the local operator process.
- Leaves provider checks, probe recording, match reconciliation, and email delivery to the deployed per-search workflow.

Creating, editing, resuming, or manually checking a search starts its durable workflow. Each run checks only that search, updates Postgres before sending email, calculates `nextCheckAt`, sleeps without active compute, and chains the next run onto the latest deployment. A five-minute recovery cron starts locally queued requests and restarts overdue, stuck, or failed schedules; fresh queued rows without an attached Workflow use a two-minute eligibility threshold, while attached queued runs retain the ten-minute safety threshold.

`automation:inspect` is the preferred truth source for classifying checks. The authoritative state is stored in `TeeSearch` scheduler fields, `AutomationRun`, `CourseProbe`, `TeeTimeMatch`, and pending alerts.

`automation:improve` records a Codex-ready improvement prompt. The hourly loop should inspect recent failures, UI smoke results, and product friction, then ship the highest-leverage safe improvement.

See `docs/codex-automation-loop.md` for the full run contract.

## Automation Outcomes

Use normalized outcomes when reporting runs:

- `success`
- `no new matches`
- `alerts sent/dry-run`
- `no_op`
- `needs_adapter`
- `blocked_policy`
- `blocked_auth`
- `blocked_tooling`
- `blocked_env`
- `needs_human`

Common probe meaning:

- `NO_MATCH`: checked successfully, no qualifying time found.
- `MATCH_FOUND`: qualifying time found and recorded.
- `NEEDS_ADAPTER`: course/platform is not supported yet.
- `BLOCKED_POLICY`: legacy evidence only. Re-check current public read-only access and treat it as `NEEDS_ADAPTER`; policy text alone is never terminal.
- `BLOCKED_AUTH`: access requires auth, captcha, verification, or a restricted account.
- `FETCH_FAILED`: network/provider failure.

## Verification

`npm run test:run` runs both Vitest projects: `node` for server logic and
`dom` for React and browser-state fixtures. Use `--project node` or
`--project dom` with a focused file/directory while editing. Add new DOM fixtures
to `domTests` in `vitest.config.ts`; tests using their own JSDOM or Playwright
browser do not need an additional global jsdom. Per-file environment directives
remain supported. Both projects keep file isolation and all existing assertions.

Run `npm run check:dead-code` to check unused files and dependency declarations.
Standalone operator/design tools must be registered as Knip entry points before
treating an unreferenced file as obsolete.

Before considering a code or UI change complete:

```powershell
npm run test:run
npm run lint
npm run build
npm run ui:smoke
```

For production smoke:

```powershell
$env:UI_SMOKE_BASE_URL = "https://teetimespot.com"
npm run ui:smoke
Remove-Item Env:\UI_SMOKE_BASE_URL
```

The Playwright smoke covers:

- Desktop and mobile onboarding.
- Typed-location discovery.
- Course ranking limit enforcement.
- Save validation and duplicate-submission prevention.
- Dashboard access/setup states.
- Email preview accessibility.
- Browser console/page errors.
- Same-origin failed requests.
- Horizontal overflow.
- Undersized interactive controls.

## Deployment

Normal production deploys are owned by the Vercel Git integration. Push the verified
task-branch commit to `main`, then wait for the Git-created deployment for that exact SHA:

```powershell
git push origin HEAD:main
npm run deployment:wait -- --sha <commit-sha>
```

Do not follow a normal Git push with `npx vercel --prod --yes`; that creates a second
deployment for the same commit and can move the production aliases to the CLI deployment.
Use a direct CLI production deployment only as an explicit recovery action.

Post-deploy checks:

```powershell
Invoke-WebRequest -Uri "https://teetimespot.com/" -UseBasicParsing
Invoke-WebRequest -Uri "https://teetimespot.com/dashboard" -UseBasicParsing
Invoke-WebRequest -Uri "https://teetimespot.com/email-preview" -UseBasicParsing
$env:UI_SMOKE_BASE_URL = "https://teetimespot.com"
npm run ui:smoke
Remove-Item Env:\UI_SMOKE_BASE_URL
npx vercel inspect teetimespot.com --format json
npx vercel logs <deployment-url> --since 30m --level error
```

GitHub's `Verify` workflow runs tests, lint, type checking, and the production build on
pushes and pull requests. For a reviewed same-repository preview, the repository owner can
manually run `Preview Smoke` from `main`; it validates the expected Vercel hostname and uses
a same-origin bootstrap request to store the protection-bypass cookie before the
desktop/mobile Playwright suite starts. Never run the secret-bearing workflow definition or
test harness from an untrusted ref.

Vercel Preview deployments use a Neon branch created for the Git branch. Production-only
Clerk, Google Places, Resend, automation, and email-action credentials are not exposed to
Preview. The trusted Preview Smoke substitutes deterministic discovery responses while still
exercising the deployed application, isolated database connection, and protected Vercel URL.

Keep `docs/deployment-status.md` focused on the current release and recovery process; record per-run evidence in Git, Vercel, migrations, and structured automation audits.

## Known Provider State

- Vercel project and domain are live.
- Neon Postgres is connected and migrated; Git previews receive deployment-scoped Neon branches.
- Google Places API is configured for discovery and photos.
- Resend is configured for email sending.
- Clerk production instance exists, but app account mode is gated behind `CLERK_AUTH_READY=true`.
- Google OAuth production setup for Clerk was the last known auth blocker.
- The Google Places key was shared during setup; keep it API-restricted and rotate after confirming production remains healthy.

Provider state can drift. Verify with current provider dashboards/CLI before making claims.

## Legacy Code

The original Python crawler prototype is preserved under:

```text
legacy/python-crawler
```

Treat it as reference material only. The active application is the TypeScript/Next.js app in this repo root.

## Documentation Map

- `README.md`: product and engineering handbook.
- `AGENTS.md`: operating instructions for Codex/agent work.
- `docs/codex-automation-loop.md`: loop engineering contract.
- `docs/deployment-status.md`: current release and recovery guide.
- `docs/ux-research-notes.md`: UX principles and design-tool guidance.
- `docs/ai-discovery-baseline.md`: fixed AI/search prompt set, measurement scorecard, and webmaster setup.

## Future Work

Highest-leverage next areas:

- Finish Clerk production auth by resolving the Google OAuth blocker or disabling Google OAuth.
- Continue expanding course adapters only when policy allows public availability retrieval.
- Improve public/private course classification with more evidence-backed rules.
- Add better admin visibility for feedback, events, probes, matches, and adapter gaps.
- Add stronger user notification preferences after proving email demand.
- Keep using Figma/Figma Make or another current design workflow when browser screenshots show UI quality issues.
