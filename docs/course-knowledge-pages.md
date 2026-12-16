# Course knowledge page operations

Course profiles are fail-closed editorial records layered over the current operational `Course` facts. Saving an alert never waits for profile research, and an unpublished or blocked profile never disables the underlying alert.

## Tee time history

Public profiles calculate course history from retained outdoor matches. This sample follows alert demand and shrinks when searches are deleted. It cannot establish full inventory, release times, cancellations or bookings. The section runs independently of profile publishing and makes no new provider requests or writes.

- Use only `PUBLIC` searches, excluding synthetic windows, multi-cycle tests, stress addresses and test domains. The query substitutes a per-query rank for owner identity. The page receives aggregate results only.
- Include past course-local play dates and first sightings from the last 180 days. Each measure requires six distinct starts across three play dates, three observation dates, at least two contributing accounts and a sighting within 90 days. Suppress the entire section’s figures if the underlying match query exceeds 2,000 rows. Display observation months and sample counts.
- Count the first retained match per course and start instant once, even across searches, rates and reopening cycles. The chart groups those first sightings by local hour. A match’s mutable spot count describes its latest confirmation. Never attach it to the original sighting.
- Only ForeUP currently qualifies for four-spot and fee calculations. Its adapter reads explicit available spots and green fees. For each start use the latest retained four-spot confirmation and, separately, the latest positive US weekend fee per known round length. Report the median of daily medians so a busy play date gets one vote. A final confirmation can precede the actual disappearance by hours.
- For repeat sightings inspect a successful public snapshot from the same course, alert and play date 10–15 minutes after first detection, before tee-off. Count the same start with any positive standard spot count. Exclude missing follow-ups. Neither a repeat nor an absence proves what happened between observations.

To exercise the SQL test, point `COURSE_HISTORY_TEST_DATABASE_URL` at an isolated schema-ready Postgres database named `history` on `127.0.0.1` and run `npx vitest run src/lib/course-profiles/history.postgres.test.ts`.

## Durable profile verification

Apply the additive migration before running profile commands against an environment:

```powershell
npx vercel env run -e production -- npx prisma migrate deploy
```

Confirm that every live `ALLOWED` course in a state has a current profile and at
least one durable source:

```powershell
npx vercel env run -e production -- npm run automation:course-profile -- verify-profiles --state CT
```

The verification command is read-only and reports aggregate profile/source
gaps. Research and publish individual records through the generic workflow
below. The historical Connecticut seed ledger was retired once Postgres became
the complete source of truth.

## Ongoing queue

The hourly inspection output separates ready `courseProfileQueue` work from
`courseProfileLocationQueue` records that still need authoritative city/state
evidence. Missing location data stays visible in queue health instead of
blocking actionable guide refreshes. Research and publishing remain separate,
dry-run-first actions:

```powershell
npm run automation:course-profile -- queue --limit 3
npm run automation:course-profile -- research --course-id <course-id>
npm run automation:course-profile -- upsert --file <draft.json>
npm run automation:course-profile -- upsert --file <draft.json> --apply
```

When an official course or booking page states a dependable release rule, record it on the operational course separately from the editorial profile. The command is dry-run-first and stores the source URL used for the time-sensitive claim:

```powershell
npx vercel env run -e production -- npm run automation:course-profile -- booking-window --course-id <course-id> --days-ahead <days> --release-time <course-local-time> --evidence-url <official-url>
npx vercel env run -e production -- npm run automation:course-profile -- booking-window --course-id <course-id> --days-ahead <days> --release-time <course-local-time> --evidence-url <official-url> --apply
```

Omit `--release-time` only when the official source verifies the number of days but not a release time. ForeUP courses will reuse the stored official evidence URL during later booking-window refreshes.

When an official title or H1 qualifies an otherwise exact course name with one physical layout, record that fact separately before discovery uses it for identity. The command fetches the credential-free official page through the bounded public transport, validates every redirect, requires the title/H1 to corroborate the exact course and requested hole count, and is dry-run-first:

```powershell
npx vercel env run -e production -- npm run automation:course-profile -- physical-layout --course-id <course-id> --holes 18 --evidence-url <official-url> --verified-at <YYYY-MM-DD>
npx vercel env run -e production -- npm run automation:course-profile -- physical-layout --course-id <course-id> --holes 18 --evidence-url <official-url> --verified-at <YYYY-MM-DD> --apply
```

Validation requires authoritative sources, claim keys for every notable fact, original wording, and a current verification date. A failed first-time draft becomes `BLOCKED_EVIDENCE`; a failed refresh preserves previously published content as `STALE` with its prior review date and records the refresh failure for another attempt. Published profiles are queued for review after 180 days, but their content does not expire or disappear because of age. A material change to course identity, access, support, official website, or booking URL immediately marks the profile stale and queues revalidation while keeping the last published guide available.

Profile drafts may also carry source-backed `physicalLayout` and `par` objects.
Their evidence URL must match a listed source carrying the `physical_layout` or
`par` claim, respectively. Applying a valid draft updates the reusable Course
record and observation date. Never infer a physical layout from tee-sheet round
options.

Write every public profile as a confident facility guide. State supported facts directly and focus on the course layouts, setting, amenities, ownership, public access, and playing experience. Keep claim keys, evidence summaries, authority checks, and uncertainty about the research process internal. Public prose must not say “what Tee Time Spot understands,” “what we know,” “our research found,” “not enough evidence,” or similar editorial-process language. When one fact is unavailable, describe only that field conservatively and direct the golfer to the official course or booking page.

When an older course URL must redirect to a replacement profile, add the stored alias only after a dry run:

```powershell
npm run automation:course-profile -- alias --course-id <replacement-course-id> --slug <retired-slug>
npm run automation:course-profile -- alias --course-id <replacement-course-id> --slug <retired-slug> --apply
```
