// @vitest-environment node
import { describe, expect, it } from "vitest";
import { getLocalReaderJobUrl } from "@/lib/local-reader/course-key";
import { createLocalReaderCourseVerificationKey } from "@/lib/local-reader/course-verification-key";
import { municipalCheck, signedMunicipalBarrier } from "./outdoor-municipal-barrier";

const at = Date.parse("2026-12-30T01:00:00.000Z");
const time = (delta: number) => new Date(at + delta);
const before = time(-1000), now = time(1000);
const site = "ctgreenwichweb.myvscloud.com";
const base = "https://" + site + "/webtrac/web/search.html?module=GR&interfaceparameter=WebTrac_2&webscreendesign=webtrac%20golf%20design%202&";
const venue = {id: "venue", incidentId: "incident", family: "WEBTRAC", address: "1323 King St, Greenwich, CT 06831, USA",
  cycle: 8, revision: 261, updatedAt: time(-5000), detectedBookingUrl: base};
const check = municipalCheck.parse({type: "municipal-access-observation", courseId: venue.id, jobId: "town-job",
  targetDate: "2026-12-31", observed: at, since: at - 500, incidentId: venue.incidentId,
  cycle: venue.cycle, revision: venue.revision, updated: +venue.updatedAt});
const courseKey = "webtrac:ctgreenwichweb.myvscloud.com";
const bookingUrl = getLocalReaderJobUrl(courseKey, check.targetDate, 2, base);
const result = {jobId: check.jobId, courseKey, pageUrl: bookingUrl, readerVersion: "webtrac-rendered-v2",
  observedAt: time(0).toISOString(), evidenceAnchor: "SERVER_CLAIM", status: "ACCESS_CHALLENGE", slots: [],
  pageTitle: "Reader error: The public town search returned HTTP 403."};
const job = {id: check.jobId, courseKey, courseId: venue.id, purpose: "COURSE_VERIFICATION", teeSearchId: null,
  sourceContext: null, players: 2, targetDate: check.targetDate, status: "COMPLETED", deviceId: "device",
  verificationKey: createLocalReaderCourseVerificationKey(venue.id, check.targetDate, 2),
  requiredCapabilityKey: "WEBTRAC_RENDERED", requiredParserVersion: 2, readerVersion: result.readerVersion,
  createdAt: time(-250), claimedAt: time(0), completedAt: time(100), jobExpiresAt: time(3000),
  resultExpiresAt: time(6000), bookingUrl, result};
const notice = {kind: "townCalendarNotice", reason: "READER_ACCESS_CHALLENGE", site,
  targetDate: check.targetDate, job: job.id, observed: at};

describe("Signed town calendar access observations", () => {
  it.each([
    ["HTTP_403", result.pageTitle],
    ["ACCESS_NOTICE", "Reader error: The public town search displayed an access challenge."],
  ])("retains only the public identity and %s signal", (signal, pageTitle) => {
    const verified = signedMunicipalBarrier({...job, result: {...result, pageTitle}}, check, venue, now, before);
    expect(verified).toStrictEqual({...notice, signal});
  });

  it("binds the strict message to the current course and incident", () => {
    for (const change of [{type: "cps-access-observation"}, {targetDate: "2026-02-30"}, {signal: "HTTP_403"},
      {observed: -1}, {since: 0}, {courseId: "x".repeat(65)}, {jobId: "y".repeat(129)}])
      expect(municipalCheck.safeParse({...check, ...change}).success).toBe(false);
    for (const change of [{courseId: "another"}, {incidentId: "another"}, {cycle: 9}, {revision: 260},
      {updated: at - 4999}, {jobId: "another"}, {targetDate: "2027-01-01"}, {observed: at + 1},
      {since: +before - 1}, {since: at - 249}])
      expect(signedMunicipalBarrier(job, {...check, ...change}, venue, now, before)).toBeNull();
    expect(signedMunicipalBarrier(job, {...check, updated: at - 450}, {...venue, updatedAt: time(-450)}, now, before)).toBeNull();
  });

  it("rejects a member calendar, another municipality and a changed source", () => {
    for (const change of [{family: "CPS"}, {address: null}, {address: venue.address.replace("Greenwich", "Windsor")},
      {detectedBookingUrl: null}, {detectedBookingUrl: "not a URL"}, {detectedBookingUrl: base + "page=1"},
      {detectedBookingUrl: base.replace("webtrac%20golf%20design%202", "vsi%20webtrac%20golf%20design")}])
      expect(signedMunicipalBarrier(job, check, {...venue, ...change}, now, before)).toBeNull();
    const wrongUrl = getLocalReaderJobUrl(courseKey, check.targetDate, 1, base);
    expect(signedMunicipalBarrier({...job, bookingUrl: wrongUrl, result: {...result, pageUrl: wrongUrl}},
      check, venue, now, before)).toBeNull();
  });

  it("only accepts the exact standalone two-player verification job", () => {
    for (const change of [{courseId: "another"}, {courseKey: "webtrac:ctwindsorweb.myvscloud.com"},
      {targetDate: "2026-12-30"}, {purpose: "COURSE_HISTORY"}, {teeSearchId: "search"}, {sourceContext: {}},
      {players: 1}, {deviceId: null}, {verificationKey: null}, {status: "CLAIMED"}, {readerVersion: "other"},
      {requiredCapabilityKey: "CPS_RENDERED"}, {requiredParserVersion: 1}])
      expect(signedMunicipalBarrier({...job, ...change}, check, venue, now, before)).toBeNull();
  });

  it("rejects stale, premature or misordered timestamps, including a reused job id", () => {
    for (const change of [{createdAt: time(-501)}, {createdAt: time(1)}, {claimedAt: null}, {claimedAt: time(1)},
      {completedAt: null}, {completedAt: time(-1)}, {completedAt: time(1001)}, {jobExpiresAt: job.completedAt},
      {resultExpiresAt: null}, {resultExpiresAt: now}, {jobExpiresAt: new Date(NaN)}])
      expect(signedMunicipalBarrier({...job, ...change}, check, venue, now, before)).toBeNull();
    expect(signedMunicipalBarrier({...job, resultExpiresAt: time(3_700_000)}, check, venue, time(3_600_001), before)).toBeNull();
  });

  it("requires a claim-anchored no-slot denial with the exact public job URL and a fixed reader message", () => {
    for (const change of [{jobId: "another"}, {courseKey: "webtrac:ctwindsorweb.myvscloud.com"},
      {readerVersion: "webtrac-rendered-v1"}, {pageUrl: base}, {observedAt: time(1).toISOString()},
      {status: "NO_AVAILABILITY"}, {status: "READER_ERROR"}, {evidenceAnchor: undefined}, {slots: [{}]},
      {pageTitle: result.pageTitle + " more text"}, {pageTitle: "Access denied"}, {pageTitle: "Reader timed out"}])
      expect(signedMunicipalBarrier({...job, result: {...result, ...change}}, check, venue, now, before)).toBeNull();
  });
});
