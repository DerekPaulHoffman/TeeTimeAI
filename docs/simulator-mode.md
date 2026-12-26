# Simulator alerts

## Public browser calendars

The Windows discovery supervisor uses idle capacity to refresh the reviewed
one-hour rentals at The Shattuck, Mount Anthony, Mully’s and The Back Nine in
Concord and Berlin. The PC must be awake with the discovery supervisor running
and Chrome installed. No golfer search, provider account or open Chrome tab is
needed. Each check reads the seven dates starting today in Eastern time, then
closes its browser. The only UI actions are selecting dates and expanding the
list of times. A missing date stays unconfirmed.

On Windows each check uses a temporary Chrome profile on a separate desktop.
Minimizing the first window still allowed the calendar to appear on the user's
desktop. Headless Chrome returned HTTP 403 for the TeeSnap and Back Nine pages.
The launcher keeps the existing Chrome session isolated without switching
desktops or changing the signed-out request rules. It requires machine-wide
Chrome under Program Files and the Windows .NET Framework 64-bit compiler.
The supervisor compiles the bundled launcher once per process, keeps the bytes
in memory, and removes each temporary copy after use. If isolation fails, the
check reports a failure without opening a window on the user's desktop.

The separate Windows simulator recovery job also uses this launcher when
it needs the full Chrome browser to verify a rental. Headless reads and
outdoor recovery jobs keep their normal launch settings.

The signed calendar endpoint grants a short lease on one exact rental and
the background provider slot. It accepts only the assigned dates, bay IDs
and local starts. The latest result replaces the previous one. The supervisor
tries again after three and a half minutes. Browsing and alert checks reject
results over five minutes old or from a changed rental. Failed reads clear
the starts. No cookies, raw pages, account information or visitor data are
stored. Apply the public calendar migration before upgrading the app and
supervisor. Enable only the reviewed simulator offerings with the operator
manifest after both releases are confirmed.

## Simulator mode

Simulator mode discovers public venues with rentable golf simulator bays, saves
ranked demand for one bay with a hidden default 60-minute session, and sends official booking
links when a complete matching session is observed. The golfer books on the
official site. Tee Time Spot never selects a slot, holds inventory, reserves,
pays, enters checkout, or sends an email on an operator's behalf.

The feature is disabled unless `SIMULATOR_MODE_ENABLED=true`. Apply both additive
database migrations and verify their readback before deploying code that queries
`CourseOffering`; enable the feature only after the deployed provider path has
been verified. Existing requests and searches default to `OUTDOOR`.

## Shared search experience

`Simulator` is one option beside `Any`, `9-hole` and `18-hole` in the normal
search form. It uses the existing location, radius, date, time window, results,
ranking, `Notify me` action and dashboard. A direct `/search?mode=SIMULATOR`
link selects that option. There is no standalone simulator screen or session
length control.

Simulator alerts can target later today while a complete requested session still
fits between now and the end of the window at every selected venue. Creation and
editing validate canonical venue timezones, including the transaction recheck.
Midnight means the end of the selected calendar date, stored as the explicit
end-only value `24:00`; it includes a session ending at next local midnight.
Other end times remain on the selected date. Outdoor alerts retain their future
calendar-date rule and ordinary clock-time grammar. Availability checks follow
the normal automatic schedule; alert owners do not choose a check interval.
Pending simulator support remains pending after
an edit; accepting a window does not establish provider availability.

The ordinary 1–4 player selector remains as saved context. It does not establish
simulator capacity or decide which sessions qualify. One bay must have a complete
supported 60-minute session inside the venue-local window. Known `maxPartySize`
is venue information; unknown capacity does not block an otherwise verified
public rental or full-session opening. The official site remains responsible
for its group rules. Existing saved match displays retain the actual start, end
and duration of the observed session.

## Identity and access

`Course` remains the shared physical venue identity. Its public-course status,
outdoor booking link, layout, provider metadata and monitoring health retain
their existing meaning. `CourseOffering` owns each venue's `OUTDOOR` or
`SIMULATOR` offering. Simulator public rental access, official simulator URL,
party capacity, supported durations, booking window, provider configuration and
monitoring evidence are separate facts.

An outdoor `VERIFIED_NON_COURSE` simulator correction remains effective outdoors.
It does not negate independently reviewed public simulator rentals. A private
room or bay is not a members-only business. Lessons, fittings, equipment sales,
miniature golf and driving-range products do not establish rentable simulator
inventory. Public simulator discovery displays likely venues in normal distance
order, including venues whose booking systems are not yet supported. They all
use the ordinary `Notify me` flow. Saving demand does not require prior rental
or session-duration verification: the server refreshes a new Google Place
identity, applies exact reviewed exclusions and aliases, and creates an
`UNVERIFIED` simulator offering without changing outdoor knowledge. Known
private, inactive and non-rental offerings remain excluded. Client-supplied
names, coordinates, URLs and capability labels cannot supply source authority.

Saving immediately starts the existing per-search workflow. For an unverified
offering its first check makes one signed-out read of the saved official landing,
records offering-scoped `NEEDS_ADAPTER` evidence, and queues a support incident
due immediately. A successful landing read never establishes session availability.
The first status email explains pending support and retains any safe official-site
link. Mixed selections report the pending venue even if another venue has
matching sessions. Meaningful status changes generate updates; unchanged checks
do not repeat the same status email. Match emails retain all public-rental,
source-fingerprint, complete-session and current-availability proof requirements.
Capacity evidence remains optional metadata and player count is not an
availability predicate.

## Discovery and caching

`/api/courses/discover` and `/api/courses/lookup` accept
`mode=OUTDOOR|SIMULATOR` and retain the `courses[]` response envelope. Simulator
results carry mode, offering ID and reviewed rental capability evidence.
Simulator discovery uses one bounded Nearby query for the
`indoor_golf_course` type and two bounded Text queries. The selected circular
radius is enforced after mapping results. Exact Place IDs and reviewed aliases
identify duplicates; neighboring same-name branches remain distinct.

Simulator cache keys are separate from outdoor keys. Their rental fingerprint
includes identity/access/capability facts, including deactivation, and excludes
monitoring heartbeats and lease state. Current offering health is rebuilt on
each cached response. A provider failure may fall back to persisted active public
or unverified simulator offerings in the requested location, subject to current
exact access reviews; pending offerings never inherit verification. No outdoor prices, hole counts,
par, URLs or monitoring readiness are inherited as simulator proof.

Google Nearby returns at most 20 results; Text Search is also bounded here.
Results are useful discovery candidates rather than a promise of a complete
venue census. The website field uses a higher Google billing tier; measure
query counts and cache effectiveness during the pilot.

## Reviewed Connecticut pilot

The operator manifest is [simulator-pilot.json](../scripts/data/simulator-pilot.json).
Every Place ID was retrieved from Google's current exact venue/address search;
no runtime brand registry or invented IDs are used.

| Venue | Current reviewed capabilities | Public reader |
|---|---|---|
| Golf Lounge 18 Canton, Danbury, Fairfield, Orange, South Windsor, Stamford | Six guests per bay; 60–240 minutes in 30-minute increments; official seven-day booking guidance | `GOLF_LOUNGE_18` |
| ZSTRICT at Chelsea Piers, Stamford | Six guests per bay; public template minimum 60 minutes, maximum 360, increment 30; pilot uses 60–240 minutes | `GOLFBOOK` |
| X-Golf Stratford, 345 Hawley Lane | Conservative six-guest capacity from the official venue; explicit 60, 120, 180 and 240 minute products; add-on products excluded | `ACUITY` |

Golf Lounge 18 uses fresh anonymous session cookies and a same-origin CSRF
nonce to read the official public availability endpoint. These are request-local
and never persisted or copied from an account. Every CT location independently
passed the reusable reader for October 10, 2026, a two-hour session and party
of two; each location's product menu/capacity was separately observed.

GolfBook reads the signed-out booking-sheet HTML. It requires the explicit
booking-template duration constraints and contiguous available intervals on the
same bay. Phone-only cells are excluded. Its source epochs encode visible wall
time; the reader converts the requested date and visible time using the venue's
timezone. Neither reserve links nor the page's booking CAPTCHA are invoked.

X-Golf's official booking page embeds its current Acuity tenant. The older vanity
address points to a paused tenant and is not used. Acuity reads the public
availability GET shown in its scheduler code for explicit duration products, including the
provider's pooled `Any Available` resource. A private room is a rental resource,
not evidence of a private-membership venue. The manifest records six guests as
conservative capacity metadata despite the scheduler's higher value; it does not
use that metadata or the saved player count to qualify availability. No add-on
duration is inferred as a session.

Acuity configuration rejections retain a closed resource-identity reason for
invalid rental calendar lists, malformed or ambiguous calendar matches, an
unverified calendar name, timezone mismatch, and missing aggregate corroboration.
An unverified name is classified only as missing/invalid, equal to the venue name, or
other; raw names, calendar IDs, source values and private fields are excluded.
These diagnostics preserve the existing runtime rejection and make no extra
provider request. Legacy receipts may omit the detail and remain unknown.

Acuity also recognizes an exact hour-labelled `Sim Rental` product when the
label's hours equal the provider's numeric duration. Public service flags,
unambiguous product identity and verified named-bay calendars remain required.
That label does not establish an unlisted shorter duration or bypass the
responder's requested-session verification.

For that exact duration-labelled public rental, one unique calendar whose safe
normalized name equals the current tenant's venue name may use the existing
opaque aggregate reader when its timezone also matches. It remains `ANY` stock;
no physical bay IDs or bay counts are inferred. This source shape records
`DURATION_LABELLED_SIM_RENTAL` separately and supports published 60–240 minute
durations in 30-minute steps. Older aggregate records retain their whole-hour
and explicit hourly per-bay pricing checks. A 90-minute rental cannot satisfy
a 60-minute alert; original saved intent is unchanged.

Complete fresh owned Acuity configuration also produces a candidate facts packet
for the existing guarded configure/adopt/release/verify sequence. It uses only
the validated rental IDs and exact published supported durations, preserves
unknown capacity, and never inserts a missing 60-minute product. The latest
observation must qualify; an incomplete or failed later read cannot be replaced
with an older positive observation.

The canonical Acuity schedule may retain the exact published
`ref=embedded_csp` marker. Reads preserve it; it is never forwarded to the
availability API. Other, duplicate, tenant/resource-selecting or credential
query parameters remain rejected, as do mismatched tenant/configuration facts.

## Search radius and reviewed calendars

Simulator searches can extend to 50 miles. The location filter uses the full
selected radius for existing offerings and text search results. The Google
Nearby request stays within its 50,000 meter limit. Outdoor radius choices
are unchanged.

Public one-hour reads include reviewed Whoosh simulator agendas, USchedule
Sim Booking, Acuity numbered bays, Trackman bay rentals and Birrdi public grids.
When Birrdi supplies only counts, two consecutive half hours qualify only if
their combined vacancies exceed the number of bays. That proves at least one
bay is free for both halves without assigning a specific bay.

The reviewed GoDaddy weekday and weekend services and WooCommerce appointment
calendar supply one-hour rentals. The PlaceFull reader requires a published
two-hour interval on a single simulator and enforces its minimum notice.
Leave an unconfirmed calendar unavailable when a reader cannot establish the
venue, date, product or full interval.

## Session proof and scheduling

For verified YouCanBook.me room directories, public search can replay an
active, source-bound simulator recipe using the same signed-out calendar
reader as saved alerts. Browsing creates no searches or learning jobs.
All rooms at the verified duration must check successfully before showing
results. The Any filter includes actual 50-minute rentals. An exact one-hour
filter cannot match a shorter session. Simultaneous openings with different
official room links stay separate. The delivery check binds each such link
to the saved recipe, venue, room, product and full time interval.

YourGolfBooking / Trackman reads the signed-out venue's published bay configuration and its public occupancy GET. The reviewed venue, range and public rental option must match the live source. Opening hours, the current booking horizon, eligible named bays, rental duration limits and restrictions are verified before an empty occupied list can produce openings. A complete session stays on one bay and excludes every overlapping booking, including member bookings. Neither the basket nor booking creation is invoked.

Holiday hours can override a single local date or an inclusive range of dates.
Explicit UTC restrictions on an individual bay exclude all overlapping sessions
on that bay. Ambiguous overrides or unfamiliar restrictions stop the read.
Upper Hand requests both membership and tier restrictions explicitly. Both lists
must be present and empty before the reader can check the public calendar.

With simulator mode enabled, the authenticated `/api/automation/start-test-check`
route accepts a newly created simulator test under the same controls as outdoor
tests. It requires an unused schedule, TEST traffic, a synthetic multi-cycle
search, the owner's reserved example address and no other recipients.
The outbox suppresses actual delivery for these tests. In general rollout a
simulator test may run an existing reader when every selected offering is an
active, allowed public rental with a current recipe. This path cannot enroll
test demand in new discovery or initiate a recipe repair. A skipped recipe
is not evidence of a broken calendar.

Successful checks of direct, healthy public simulator calendars on the default
five-minute schedule target one minute within 24 hours of play, two minutes
within 72 hours and five minutes otherwise. The scheduler includes check and
handoff time, keeps at least 30 seconds of rest and honors sooner releases.
After a successful browser check on the five-minute schedule, the next check
starts 210 seconds after the oldest accepted observation. That leaves up to
90 seconds for the reader to load and return fresh results. The minimum rest
is 30 seconds. Pending, failed and explicitly slower schedules keep their timing.
These intervals measure availability checks. Receipt at the inbox is separate.

The browser worker starts heavy simulator reads at least five seconds apart,
with at most two in flight. It looks for waiting checks after the five-second
gap and when a browser finishes. Idle polling remains every 15 seconds.
An unclaimed check goes ahead of an expired lease
retry. While a saved recipe is waiting or running, new background history reads
yield the shared provider capacity. Already running reads finish normally.
For supported browser calendars, decorative images and fonts are skipped.
The browser may read up to four already queued scripts or stylesheets
serially from the same origin on one lease. Each request still passes the
read policy and a queued calendar request cannot be skipped by the batch.

For a single TenFore simulator, the public page can report no resources for
today after the last start. Only a successful empty array for the venue's
current date can use a second read of tomorrow's schedule to confirm the
same resource, schedule and rental terms. That read never supplies today's
openings. Missing fields, failed requests and unverified schedules stay errors.

Exact simulator name searches can recover a matching active offering from
nearby search when the provider omits it. Extra town or state words must agree
with the venue address. This never upgrades rental eligibility or monitoring.
For a reviewed USchedule catalog shared with lessons, bind the exact tenant,
service ID and selected public service label. Only the verified one-hour
product is eligible. Attended sessions on Trackman continue to block their
occupied intervals, including across midnight.

Availability requires fresh successful offering evidence for the current source
fingerprint and a complete supported interval inside the saved venue-local
window. Keep the same bay or the provider's explicit pooled availability resource
throughout the session; never combine unrelated bays or partial intervals. A
changed source, stale observation or newer failure invalidates prior availability
independently of the venue's outdoor monitoring state. Capacity may be unknown;
public access, source identity and full-session duration must still be proven.

Simulator demand uses the existing owner-scoped saved search, schedule version,
check lease, durable Workflow, recovery and email-outbox protections. Provider
booking windows determine the next useful check. Pending or failed checks must
not become a current opening or suppress another selected venue's success.

Public research receipts are stored outside the repository under
`Documents/Codex/2026-10-05/simulator-mode-evidence/`, including
`places-pilot-identities.json`, `gl18-public-offering-contracts.json`,
`gl18-public-read-receipt.json`, `zstrict-http-spike.json`, and
`zstrict-public-read-receipt.json`, and `xgolf-public-read-receipt.json`. These receipts prove provider reads, not a
production migration, deployment, feature activation, Workflow cycle or email
delivery.

## Operator review and local verification

Validate the manifest without accessing the application database:

```powershell
npm run automation:simulator-offerings -- --manifest scripts/data/simulator-pilot.json
```

Applying is explicit and checks the loaded database's hostname. Local preview
example, after migration and dry-run inspection:

```powershell
$env:DATABASE_URL = 'postgresql://simulator_preview@127.0.0.1:54348/simulator_preview'
npm run automation:simulator-offerings -- --manifest scripts/data/simulator-pilot.json --apply --expected-database-host 127.0.0.1
Remove-Item Env:DATABASE_URL
```

An explicit `--env-file <path>` can load the reviewed target configuration.
The operator preserves existing venue intelligence; a newly added simulator-only
venue starts excluded from outdoor discovery. Updating an offering revokes its
observation lease, increments its revision and resets monitoring to `UNKNOWN`.
Provider configuration is never taken as proof of runnable monitoring. Secret
fields and credential-bearing URLs are rejected from manifests.

Both pilot migrations are required: `20261005090000_add_simulator_offerings`
adds offering identity and simulator demand; `20261005160000_fence_simulator_match_source`
adds the match's source fingerprint so changed rental configuration cannot reuse
old availability. Historical outdoor matches retain null fingerprints.

The opt-in migration preservation test creates its own local database, applies
all baseline migration SQL, seeds representative old demand and history, then
applies both additive simulator migrations. It verifies default outdoor mode, historical
foreign-key backfill, unchanged existing rows and monitoring, independent hybrid
offerings, uniqueness and referential integrity. It rejects non-local targets
and never deletes the caller's preview database.

```powershell
$env:SIMULATOR_TEST_DATABASE_URL = 'postgresql://simulator_preview@127.0.0.1:54348/simulator_preview'
npx vitest run src/lib/places/simulator-migration.integration.test.ts
Remove-Item Env:SIMULATOR_TEST_DATABASE_URL
```

Database integration uses artificial fixture accounts and never invokes email
transport. Email rendering and delivery behavior must use transport mocks in
tests. Production rollout remains additive migration/readback, code deployment
for the verified Git SHA, fresh simulator reads and application-flow verification,
then deliberate feature activation. Production data changes and release actions
require their own authorization.
