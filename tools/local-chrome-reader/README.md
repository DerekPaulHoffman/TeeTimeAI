# Local Chrome tee-time reader

Version 1.13.55 stops on public calendar security notices and distinguishes
them from date picker timeouts. A blocked reader cannot verify availability.

The reader handles a date picker that resets while The Meadows loads.
It allows one more selection within the existing time limit. Search runs
only on the public form with the requested date and course selected. A
fresh result is still required even if the page showed no times before.

The reader never creates a desktop Chrome window. On the Windows host
the paired extension claims and submits signed jobs. A local helper renders
the public pages in disposable, sandboxed headless Chromium profiles. The
helper receives only the public observation and a temporary identifier.
The device token, real job ID and lease stay in the paired extension.
The helper checks the installed file hashes before each launch. Repeated
requests for the same observation share one read. Each of the two worker
slots owns a separate process. The helper stops a stuck process and its
disposable browser at the earlier of job expiry and lease expiry. A slot
remains occupied until the process exits. Keep the installed helper in sync
with the released script and restart the task only while idle.

The Windows task **Tee Time Spot Background Reader** starts the installed
copy of `scripts/automation/background-reader.mjs` at sign-in through
`start-reader-hidden.vbs read`. The same launcher accepts `update` for the
five-minute reader updater and `verify` for scheduled outdoor verification.
Keep the local helper beside the existing updater and `installed-reader.json`.
It listens on loopback port 4318 and writes a private per-start key in
`background-reader.json` in the unpacked extension. Never commit this file.
The existing updater still owns port 4317. No new Chrome permissions are needed.

When the helper is configured but unavailable, the reader waits. On machines
without the helper, it can use an inactive tab in an existing regular Chrome
window. With no such window it does not claim a job. Keep **Enable polling**
on in the original paired extension. Verify a fresh signed heartbeat, a real
completed read and no new visible windows after installing.

Version 1.13.19 reads enabled Chronogolf cards when Chrome suspends the
opening animation of an open booking dialog in a background tab. The
selected date, layout visibility and availability checks still apply.

Version 1.13.18 recognizes both native and role-based Chronogolf tee-time
buttons. Readiness and availability use the same visible, enabled cards.
An empty calendar needs a visible provider notice. Course settings continue
to arrive with the server job.

Version 1.13.17 receives course settings with each authenticated job. Deploy
the server before reloading the extension. Edit `src/lib/local-reader/course-key.ts`
for Prophet V3 tenants, date and empty-calendar evidence, or MemberSports
round lengths. Chrome accepts only the packaged rule types and checks the
requested course and date before reading. New hosts and new browser actions
still need a reader release. No permissions were added.

The reader now waits for the same calendar evidence it uses when reading.
On a Prophet week without a date input, only the selected day counts.
Hidden card templates cannot report openings.

This version also stops when a visible verification prompt covers the TenFore
calendar. A hidden frame or corner badge alone does not indicate a prompt.

Version 1.13.16 stops resubmitting rejected calendar evidence after an explicit
server rejection. Network and service failures retain the ordinary retry path.

Version 1.13.15 reads dated MemberSports group calendars. Both the page date
and course label must agree with the job. Other courses alone cannot prove a
sold-out day. Deploy the server before reloading the installed extension.

Version 1.13.14 preserves the explicit mismatch result when a page changes
dates while the reader waits for the last tee time details.

Version 1.13.13 waits for the selected TenFore day and a stable notice before
reporting a pause. Blank and incomplete calendars still require a retry.

Version 1.13.12 recognizes TenFore's date-specific notice asking golfers to
call the pro shop. A pause supplies no tee times and leaves the alert on its
normal schedule. Deploy the server that accepts BOOKING_PAUSED before reloading.

Version 1.13.11 recognizes a WebTrac empty result when the search filters are
collapsed. The date, player count and start time must all match the requested
search. A missing or conflicting filter leaves the result unconfirmed.

Version 1.13.10 reads the updated TenFore time cards and their capacity labels.
When the public calendar opens on the wrong day, it selects only the requested
calendar date and requires refreshed results before reading any times.
It checks the selected date and requires an explicit empty notice
on TenFore calendars. A blank page or load error stays unconfirmed.

Version 1.13.8 requires the selected day on a split CPS calendar even when
another date elsewhere on the page matches the request.

Version 1.13.7 recognizes an empty CPS calendar when the month heading,
selected day and explicit no-tee-times message agree for five seconds.

Version 1.13.6 also reads a single listed price on a Choose Rate card.
The reader validates the course, date and time without opening the rate selector.

Version 1.13.5 reads both fixed prices and price ranges on TeeItUp. It
checks the date, course and time on fixed-price cards without clicking them.

Version 1.13.4 requests signed work every 30 seconds and refills free tabs
after successful submissions. At most two jobs run at once. Chronogolf
results require the requested date on the page and an explicit empty state
when there are no cards.

Version 1.13.3 supports both the older TeeItUp root calendar and the newer exact
`/teetimes` public route. Signed jobs retain the verified source route while
binding the same tenant, facility, date and public query fields. Course names
still match exactly after the existing normalization; no transaction route or
account access is added. Existing root calendars remain compatible with version
1 of the parser. Confirm a fresh `TEEITUP_RENDERED:2` heartbeat before enabling
a course that uses `/teetimes`. Preserve installed local changes and the
existing extension identity and settings.

Version 1.12 adds an owner-bound official-source observation purpose for the
approved `https://parks.cityofomaha.org/*` origin. It reads visible course
identity, address and public booking links, following only matching course
links within the origin (at most 12 pages through depth two). It does not open
the booking destination. The server validates the signed job, current batch,
incident cycle, source snapshot and expiry before the normal verifier resolves
the provider directory and applies course knowledge. Source observations never
count as availability or send email; a fresh provider check is still required.

Rollout requires the additive official-source migration and compatible backend
before this installed extension is reloaded. Preserve the existing extension ID
and settings. Adding this origin does not grant access to arbitrary websites.

This worker separates a backend job from a local, rendered-page read:

```text
signed backend job -> local Chrome page -> normalized slots -> signed backend result
```

It reads only signed backend jobs for exact, signed-out CPS tee-time search
routes, exact TenFore tenant routes, safe public Chronogolf club profiles,
safe one-label EZLinks tenant search pages, safe one-label MyVSCloud WebTrac
golf-search pages, and the exact Frear Park and Simsbury Farms legacy Prophet
tee sheets. CPS
tenants are accepted automatically only when the URL
is HTTPS, uses one `*.cps.golf` tenant host, and stays on
`/onlineresweb/search-teetime`. TenFore tenants are accepted only on
`fox.tenfore.golf/<tenant>` with the signed job's exact tenant and date. It
normalizes rendered start time, hole options, public golfer capacity, price,
and cart labels from current and legacy CPS card layouts, TenFore's public
cards, and Chronogolf's public tee-time cards. It does not inspect cookies or
browser storage, call private provider APIs, click a tee time, sign in, enter a
cart, or continue to checkout.

New CPS tenants do not require an extension release or a course-specific
allowlist entry. Authentication, email verification, CAPTCHA, queue, unexpected
redirect, and unrecognized page shapes still fail closed and return evidence
instead of being bypassed.

New TenFore tenants use the same rendered-card parser only when the exact signed
job URL remains on `fox.tenfore.golf`, contains one safe tenant path, and renders
the requested date. The local reader never generates, reads, or replays
TenFore's underlying CAPTCHA token.

Parser capability `TENFORE_RENDERED:2` requires every visible recognized card to
parse before player filtering or duplicate-time removal. A partially rendered
card must not disappear into partial availability or a false empty result.
Known cards are identified even before their time/details render; recognized
fallback cards are included alongside the current layout. Explicitly hidden
clones are ignored, while accessibility attributes or missing layout geometry
alone do not prove that a card is hidden.

The shared content script preserves each reader's existing preparation hook and
then passively rechecks `READER_ERROR` snapshots using the time remaining from
the original 25-second readiness deadline. It does not restart that deadline.
Valid, empty, route-mismatch and challenge results return immediately; a malformed
snapshot remains `READER_ERROR` at the deadline. Existing preparation hooks keep
their own separate bounded execution limits, so 25 seconds is not a new total
deadline for the entire job. No additional provider request or control action is
performed by snapshot settlement.

Chronogolf pages are accepted only on the public `chronogolf.com/club/<slug>`
route with one safe slug. Those pages are opened with a date, tee-time step,
and public player-count selection; unrelated paths and unexpected page shapes
fail closed. A newly discovered safe public club profile can therefore use the
existing generic parser without a course-specific extension release.

EZLinks pages are accepted only on an HTTPS, one-label `*.ezlinksgolf.com`
tenant and the exact rendered `index.html#!/search` route. The reader uses the
public date and player controls, verifies the rendered course and date, and
normalizes only the visible result cards. Cloudflare verification is never
bypassed: a challenge remains an explicit access result, and the reader never
calls or replays transaction endpoints.

MyVSCloud WebTrac pages are accepted only on an HTTPS, one-label
`*.myvscloud.com` tenant and the exact `/webtrac/web/search.html` route. The
signed job supplies only the target date, public player count, detail display,
and golf-search parameters. The reader normalizes visible result-table rows,
returns the stable public search URL, and never clicks Add To Cart or reads a
session token.

Legacy Prophet jobs use only the exact public rendered tee sheet, course IDs,
date, player count, and 18-hole filter recorded for Frear Park or Simsbury
Farms. The reader ignores session-bearing links on individual tee-time cards,
returns the stable public search URL, and never clicks a tee time or enters the
transaction flow.

## Place in the monitoring playbook

The local reader is the last automatic path, not the preferred path for CPS,
Chronogolf, or another normally runnable provider. A new or materially changed
course first receives official identity validation, typed-adapter execution,
bounded official HTTP discovery and adapter retry, then ordinary Playwright
discovery and another adapter retry. Only an unresolved course with a safe,
compatible reader capability reaches this worker. Independent confirmation
follows the reader result.

Each reader attempt has one five-minute window. The backend distinguishes an
active job, a successful completed job, and a terminal completed job. A
completed `ACCESS_CHALLENGE`, `PAGE_MISMATCH`, or `READER_ERROR` remains terminal
evidence for that attempt and must never be shown or queued again as
`CHECK_PENDING`. It is not by itself an automatic technical final: technical
finality also requires the complete current playbook and a matching independent
current observation. Otherwise the course enters human review at the truthful
30-minute endpoint and its alert remains active for six-hour safe rechecks.

## Run the local proof backend

Set a temporary device token without committing it, then start the loopback-only
server:

```powershell
$env:LOCAL_READER_DEVICE_TOKEN = '<at-least-16-random-characters>'
npx tsx tools/local-chrome-reader/mock-backend.ts
```

The proof backend binds only to `127.0.0.1:4317`. It keeps jobs in memory and
exists to verify the signed job, lease, rendered-page result, and completion
flow. It is not a production queue and does not write tee-time matches or send
alerts. POST `/jobs` accepts `courseKey`, `targetDate`, and `players`;
`courseKey` defaults to `cps:grassyhill.cps.golf`.

## Install the production worker

1. Open `chrome://extensions`, enable Developer mode, and choose **Load unpacked**.
2. Select this `tools/local-chrome-reader` folder.
3. In the options page, enter the device token configured as
   `LOCAL_READER_DEVICE_TOKEN` in production, check **Enable polling**, and save.
4. Leave Chrome running. The extension polls outbound every 30 seconds and
   reads only signed, allowlisted work.

The worker reports its build and parser capabilities with every poll. The
backend leases only compatible work and automatically requeues exact
verification when a required capability appears. CPS, TenFore, Chronogolf,
EZLinks, and WebTrac course identity and booking URLs come from the signed
database-backed job and are checked against provider-family host and route
rules. Courses that fit an existing parser do not require a course-specific
allowlist entry or extension release.
The backend acknowledges a changed reader build/capability only after its
incident-requeue handoff succeeds. An interrupted handoff is retried by the
next ordinary signed poll without duplicating already-requeued incidents;
successfully acknowledged unchanged polls do not repeat the scan. A delayed
older heartbeat cannot overwrite a newer accepted reader registration or claim
work under that superseded heartbeat.
The First user installation uses a per-user Windows task running a pinned copy
of `scripts/automation/update-local-reader.mjs`. The helper checks the deployed
version every five minutes. It requires production to match the repository's
main commit and the installed files to match their enrolled hashes. Bump the
manifest version for every reader code change. Changes to permissions, file
lists or other manifest settings require a separate review and installation.

The helper writes a short-lived request to `update-request.json` in the
installed extension. The reader drains both slots and retries unsent results
before acknowledging the request over loopback. Only the existing reader ID
can acknowledge the one-time request. The helper replaces the manifest last.
Chrome reloads the extension once the new version is present. If Chrome is
offline or busy, the offer expires and a later task retries. Confirm the new
version from the signed heartbeat. Leave options and paired credentials intact.

Version 1.11.2 recognizes the CPS visitor-verification protection page before
player/date selection. It reports ACCESS_CHALLENGE rather than a selector error
or empty availability. Require a fresh signed chrome-extension-1.11.2 heartbeat
after reloading the installed extension; a Git or Vercel release alone is not
evidence that the reader has updated. The backend still requires independent
current evidence before any conclusive course limitation.

For the complete-card parser rollout, update and reload the actual installed
extension first, then require a fresh signed heartbeat reporting build
`chrome-extension-1.11.1` and `TENFORE_RENDERED:2` before publishing the backend's
minimum-version change. This worker can finish existing version-1 jobs during
that transition. The newer backend requires version 2 for new/reused evidence;
historical legacy handshakes remain version 1, and older completed results must
not become proof of the new parser. Git/Vercel readiness alone does not establish
that the installed Chrome extension changed.

The production backend persists short-lived jobs and leases in Neon. The
extension signs every request with HMAC-SHA256 and accepts only jobs whose
required parser capability, course key, course name, card filter, host, and
route match its bounded public-route rules.
A completed read requeues the normal search workflow, which owns match
persistence and alert email delivery.

The worker may run two isolated tabs globally. The backend prioritizes active
customer jobs ahead of detached verification and leases no more than one job
for the same provider family at a time. A stalled or failed tab therefore does
not block an unrelated provider job, and each job retains its own lease and
five-minute deadline.

Every compatible signed poll records reader worker health. The expected
heartbeat cadence is two minutes with three minutes of grace, so five minutes
without a compatible reader heartbeat is an operator-visible outage. Each
outage and later recovery is notified once when operator email is configured.
The deployed recovery cron also expires individual reader jobs at five minutes;
job expiry is terminal evidence and never suppresses recovery for searches or
other reader jobs.

## Security and product boundary

Reader 1.12.4 reads Chronogolf's public tee-time cards without opening player
filters or clicking a tee time. Each card's minimum and maximum group size
determine whether it can serve the requested party. The dated public tee sheet
still has to render before results are accepted.

Official-source reader 1.12.2 records a visibly restricted parks page after a
same-origin `bm-verify` redirect as `ACCESS_RESTRICTED`, without retaining the
verification query. That URL remains forbidden for navigation and successful
discovery. The owned responder consumes the signed restriction as one bounded
stage observation and does not launch a second browser for it. Existing
independent-confirmation requirements still govern a final technical outcome;
this observation does not establish monitoring or reopen exhausted courses.

The home machine polls outbound; the backend never opens an inbound connection
to the machine or submits arbitrary URLs, prompts, or commands. The reader does
not inspect cookies or browser storage, sign in, choose a tee time, enter a cart,
book, reserve, pay, or continue to checkout. Chrome must be running and the
extension enabled when a local-reader job is queued.

The reader never solves or bypasses CAPTCHA, Turnstile, Cloudflare, login,
waiting-room, or queue controls and never replays challenge tokens. Do not pair
it with stealth drivers, proxy rotation, CAPTCHA solvers, FlareSolverr, or a
browser-bypass vendor. Ordinary page JavaScript and a bounded passive wait are
allowed; a persistent access control is returned as evidence.
