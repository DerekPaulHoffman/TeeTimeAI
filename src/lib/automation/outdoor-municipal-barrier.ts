import { z } from "zod";
import { localReaderResultSchema } from "@/lib/local-reader/contracts";
import { getLocalReaderCourseKey, getLocalReaderJobUrl, nonMemberWebTrac } from "@/lib/local-reader/course-key";
import { createLocalReaderCourseVerificationKey } from "@/lib/local-reader/course-verification-key";
import type { SourceEvidence } from "./outdoor-source-evidence";

export const municipalCheck = z.strictObject({
  type: z.literal("municipal-access-observation"),
  courseId: z.string().max(64), jobId: z.string().max(128), targetDate: z.iso.date(),
  observed: z.number().int().positive(), since: z.number().int().positive(),
  incidentId: z.string().max(64), cycle: z.number().int(), revision: z.number().int(), updated: z.number().int(),
});
export type MunicipalCheck = z.infer<typeof municipalCheck>;
type Notice = Extract<SourceEvidence, {kind: "townCalendarNotice"}>;
type Venue = {
  id: string; family: string; address: string | null; detectedBookingUrl: string | null;
  incidentId: string; cycle: number; revision: number; updatedAt: Date;
};
type VerificationJob = {
  id: string; courseId: string; courseKey: string; bookingUrl: string; targetDate: string; players: number;
  status: string; deviceId: string | null; purpose: string; teeSearchId: string | null; sourceContext: unknown;
  verificationKey: string | null; readerVersion: string | null; requiredCapabilityKey: string | null;
  requiredParserVersion: number | null; result: unknown; createdAt: Date; jobExpiresAt: Date;
  claimedAt: Date | null; completedAt: Date | null; resultExpiresAt: Date | null;
};

// The child identifies a job. Only its stored, signed result can describe an
// access failure. This observation never establishes tee sheet coverage.
export function signedMunicipalBarrier(job: VerificationJob, check: MunicipalCheck, venue: Venue,
  now: Date, before: Date): Notice | null {
  const parsed = municipalCheck.safeParse(check);
  if (!parsed.success) return null;
  const m = parsed.data;
  if (venue.family !== "WEBTRAC" || m.courseId !== venue.id || m.incidentId !== venue.incidentId ||
      m.cycle !== venue.cycle || m.revision !== venue.revision || m.updated !== +venue.updatedAt ||
      m.since < m.updated || m.since < +before) return null;

  const base = venue.detectedBookingUrl;
  const address = venue.address && /^(\d+ [^,]+), ([A-Za-z ]+), ([A-Z]{2}) (\d{5})(?:, USA)?$/.exec(venue.address);
  if (!address || !base || !URL.canParse(base)) return null;
  const provider = new URL(base);
  const key = getLocalReaderCourseKey(base);
  if (!key || job.courseKey !== key || !nonMemberWebTrac(provider) || provider.searchParams.size !== 3 ||
      provider.hostname !== (address[3] + address[2].replaceAll(" ", "")).toLowerCase() + "web.myvscloud.com" ||
      job.bookingUrl !== getLocalReaderJobUrl(key, m.targetDate, 2, base)) return null;

  if (job.id !== m.jobId || !/^[a-zA-Z0-9_-]{1,128}$/.test(job.id) || job.courseId !== venue.id ||
      job.purpose !== "COURSE_VERIFICATION" || job.teeSearchId !== null || job.sourceContext !== null ||
      job.status !== "COMPLETED" || !job.deviceId || job.players !== 2 || job.targetDate !== m.targetDate ||
      job.verificationKey !== createLocalReaderCourseVerificationKey(venue.id, m.targetDate, 2) ||
      job.requiredCapabilityKey !== "WEBTRAC_RENDERED" || job.requiredParserVersion !== 2 ||
      job.readerVersion !== "webtrac-rendered-v2") return null;

  // Job ids may be reused. Bind the current claim to the verifier's window
  // and check expiry against the database clock after the row was loaded.
  const {createdAt, claimedAt, completedAt, jobExpiresAt, resultExpiresAt} = job;
  if (!claimedAt || !completedAt || !resultExpiresAt ||
      ![before, now, createdAt, claimedAt, completedAt, jobExpiresAt, resultExpiresAt]
        .every(d => d instanceof Date && Number.isFinite(+d)) ||
      +createdAt < m.since || claimedAt < createdAt || +claimedAt !== m.observed ||
      completedAt < claimedAt || completedAt >= jobExpiresAt || completedAt > now ||
      resultExpiresAt <= now || +now - m.observed > 3_600_000) return null;

  const result = localReaderResultSchema.safeParse(job.result);
  if (!result.success) return null;
  const r = result.data;
  if (r.jobId !== job.id || r.courseKey !== key || r.readerVersion !== job.readerVersion ||
      r.pageUrl !== job.bookingUrl || r.evidenceAnchor !== "SERVER_CLAIM" ||
      Date.parse(r.observedAt) !== m.observed || r.status !== "ACCESS_CHALLENGE" || r.slots.length) return null;

  let signal: Notice["signal"];
  if (r.pageTitle === "Reader error: The public town search returned HTTP 403.") signal = "HTTP_403";
  else if (r.pageTitle === "Reader error: The public town search displayed an access challenge.") signal = "ACCESS_NOTICE";
  else return null;
  return {kind: "townCalendarNotice", reason: "READER_ACCESS_CHALLENGE", site: provider.hostname,
    targetDate: m.targetDate, signal, job: job.id, observed: +claimedAt};
}
