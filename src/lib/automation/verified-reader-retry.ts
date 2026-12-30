import { isChronogolfMetadata } from "@/lib/adapters/chronogolf";
import { getActiveAccessRecipe, matchesSavedCpsCalendar } from "@/lib/course-discovery/service";
import { chronogolfRecipeBookingUrl } from "@/lib/course-discovery/chronogolf-source";
import { getLocalReaderCourseKey, getLocalReaderCourseVerification } from "@/lib/local-reader/service";
import { nonMemberWebTrac } from "@/lib/local-reader/course-key";
import { isCanonicalLegacyOutdoorOffering } from "@/lib/searches/course-monitoring-target";
import { assessAutomationPlaybook } from "./course-monitoring-playbook";
import { lastSuccessUsedReader, type ActiveAutomationSearch } from "./db-service";
import { reopenedOutdoorCheck } from "./outdoor-tenfore-reopening";
import { authorizedClubCheck } from "./outdoor-club-retry";
import { clubIdentity, multiLayoutClub } from "./outdoor-club-calendar";
import { prisma } from "@/lib/prisma";

type Preference = ActiveAutomationSearch["preferences"][number];

// A verification can authorize a new read. Only the signed alert job itself
// may supply matches, close an incident or change customer-visible state.
export async function verifiedReaderRetry(
  search: ActiveAutomationSearch, preference: Preference, now: Date,
): Promise<string | null> {
  const { course, courseId, offeringId, offering } = preference;
  const status = course.monitoringStatus;
  const incident = course.supportIncident;
  const source = course.detectedBookingUrl;
  // The deadline cron wakes the whole search when one course needs help.
  // Keep healthy siblings on their proven reader, without touching the
  // incident that triggered recovery or any worker-owned remediation.
  const siblingDeadline = status?.state === "HEALTHY" && incident?.status === "RESOLVED" &&
    search.preferences?.some(({ course: other }) => other.id !== courseId && other.supportIncident &&
      search.remediationDispatchKey === `endpoint-deadline:${other.supportIncident.id}:${other.supportIncident.cycle}`);
  if (search.mode !== "OUTDOOR" || (search.remediationDispatchKey && !siblingDeadline) || course.id !== courseId ||
      (offeringId && !isCanonicalLegacyOutdoorOffering(courseId, offeringId, offering)) ||
      !course.isPublic || course.bookingMethod !== "PUBLIC_ONLINE" ||
      !status || !incident || incident.activeBatchId || incident.humanReviewReason || !source) return null;

  const cps = /^https:\/\/[a-z0-9-]+\.cps\.golf\/$/u.test(source);
  // TenFore has separate simulator and outdoor calendars. Only the original
  // outdoor tenant can qualify, even if both share an address and course ID.
  const tenFore = /^https:\/\/fox\.tenfore\.golf\/([a-z0-9][a-z0-9-]{0,127})\/?$/u.exec(source);
  const webTrac = /^https:\/\/([a-z0-9-]+\.myvscloud\.com)\/webtrac\/web\/search\.html(?:\?module=GR&secondarycode=([1-9]\d{0,8})&numberofholes=(9|18))?$/u.exec(source);
  const scoped = Boolean(webTrac?.[2]);
  const town = course.providerFamilyKey === "WEBTRAC" && URL.canParse(source) ? new URL(source) : null;
  const nonMember = town && town.searchParams.size === 3 && nonMemberWebTrac(town);
  const webTracHost = nonMember ? town.hostname : webTrac?.[1];
  if (webTracHost) {
    // A multi-course tenant requires the same reviewed course and round on
    // the saved link, signed verification and every independent alert job.
    const metadata = course.bookingMetadata;
    if (!metadata || typeof metadata !== "object" || !("provider" in metadata) ||
        metadata.provider !== "WEBTRAC" || !("bookingBaseUrl" in metadata)) return null;
    if (nonMember) {
      if (metadata.bookingBaseUrl !== source || "courseCode" in metadata || "roundHoles" in metadata) return null;
    } else if (scoped && webTrac) {
      if (metadata.bookingBaseUrl !== source || !("courseCode" in metadata) ||
          metadata.courseCode !== webTrac[2] || !("roundHoles" in metadata) ||
          metadata.roundHoles !== Number(webTrac[3])) return null;
    } else if (metadata.bookingBaseUrl !== source + "?module=GR" || "courseCode" in metadata) return null;
  }
  // A browser-only TeeItUp link must still identify the single facility
  // bound to the saved course. A tenant's landing page can list other clubs.
  const teeItUp = /^https:\/\/[a-z0-9-]+\.book\.teeitup\.(?:com|golf)\/\?course=([1-9]\d{0,9})$/u.exec(source);
  const localChronogolf = course.monitoringMode === "LOCAL_READER_ONLY" &&
    /^https:\/\/(?:www\.)?chronogolf\.com\/club\/[a-z0-9-]+\/?$/u.test(source);
  if (localChronogolf) {
    // A club page may aggregate several layouts. Only retry an exact single-course profile.
    const metadata = course.bookingMetadata;
    if (course.activeAccessRecipeId || course.providerFamilyKey !== "CHRONOGOLF" ||
        course.bookingAccessMode !== "PUBLIC_SIGNED_OUT" || course.automationReason !== "OTHER" ||
        course.automationEligibility !== "NEEDS_REVIEW" || !isChronogolfMetadata(metadata) ||
        metadata.bookingBaseUrl !== source || metadata.courseIds.length !== 1 ||
        (offering && (!offering.active || offering.publicAccessStatus !== "PUBLIC" ||
          (offering.bookingUrl && offering.bookingUrl !== source)))) return null;
  } else if (teeItUp) {
    const metadata = course.bookingMetadata;
    if (course.monitoringMode !== "LOCAL_READER_ONLY" || course.providerFamilyKey !== "TEEITUP" ||
        course.activeAccessRecipeId || !metadata || typeof metadata !== "object" ||
        !("bookingBaseUrl" in metadata) || metadata.bookingBaseUrl !== source ||
        !("facilityIds" in metadata) || !Array.isArray(metadata.facilityIds) ||
        metadata.facilityIds.length !== 1 || metadata.facilityIds[0] !== Number(teeItUp[1])) return null;
  } else if (tenFore || webTracHost) {
    if(tenFore && course.providerFamilyKey==="TENFORE" && course.monitoringMode==="LOCAL_READER_ONLY" &&
        course.automationReason==="CAPTCHA_OR_QUEUE" && course.bookingAccessMode==="CAPTCHA_OR_QUEUE" &&
        !course.activeAccessRecipeId && course.automationEligibility==="NEEDS_REVIEW" &&
        search.trafficClass==="TEST" && await reopenedOutdoorCheck(prisma,search,preference,source,now)) return source;
    if (course.monitoringMode !== "LOCAL_READER_ONLY" || course.providerFamilyKey !== (tenFore ? "TENFORE" : "WEBTRAC") ||
        course.activeAccessRecipeId || course.bookingAccessMode !== (scoped || nonMember ? "PUBLIC_SIGNED_OUT" : "CAPTCHA_OR_QUEUE") ||
        course.automationEligibility !== "NEEDS_REVIEW" || course.automationReason !== "OTHER" ||
        (offering && (!offering.active || offering.publicAccessStatus !== "PUBLIC" ||
          (offering.bookingUrl && offering.bookingUrl !== source)))) return null;
  } else if (course.monitoringMode !== "AUTOMATIC") return null;
  const publicRead = course.bookingAccessMode === "PUBLIC_SIGNED_OUT" &&
    course.automationEligibility === "ALLOWED" && course.automationReason === "NONE";
  if(multiLayoutClub(course) && !course.activeAccessRecipeId &&
      (status.state!=="HEALTHY" || incident.status!=="RESOLVED")) {
    if(!publicRead || course.monitoringMode!=="AUTOMATIC" || search.requestedLayoutHoles!=null ||
        !clubIdentity(course) || (offering && (!offering.active || offering.publicAccessStatus!=="PUBLIC" ||
          offering.providerFamilyKey!=="CHRONOGOLF" || offering.bookingUrl!==source || offering.activeAccessRecipeId)))return null;
    return await authorizedClubCheck(prisma,search,preference,now) ? source : null;
  }
  // CPS can be visible to an ordinary signed-out browser even when the
  // server request hit a challenge. Never change the server access policy.
  const browserOnly = cps && course.bookingAccessMode === "CAPTCHA_OR_QUEUE" &&
    course.automationEligibility === "NEEDS_REVIEW" && course.automationReason === "CAPTCHA_OR_QUEUE";
  if (!publicRead && !browserOnly && !tenFore && !webTracHost && !localChronogolf) return null;
  if (!teeItUp && !cps && !tenFore && !webTracHost && !/^https:\/\/(?:www\.)?chronogolf\.com\/club\/[a-z0-9-]+\/?$/u.test(source)) return null;
  const date = search.date.toISOString().slice(0, 10);
  let url = source;
  if (course.activeAccessRecipeId && !cps) {
    const saved = await getActiveAccessRecipe({ courseId });
    if (!saved || saved.record.id !== course.activeAccessRecipeId || saved.recipe.engine !== "EXISTING_ADAPTER") return null;
    const metadata = saved.recipe.adapter;
    if (metadata.family !== "CHRONOGOLF" || metadata.courses.length !== 1 ||
        metadata.timeZone !== course.timeZone) return null;
    try { chronogolfRecipeBookingUrl(source, metadata, date); }
    catch { return null; }
    url = metadata.profileUrl;
  }
  const key = getLocalReaderCourseKey(url);
  if (tenFore ? key !== "tenfore:" + tenFore[1] :
      webTracHost ? key !== "webtrac:" + webTracHost :
      !key?.startsWith(teeItUp ? "teeitup:" : cps ? "cps:" : "chronogolf:")) return null;
  if (status.state === "HEALTHY" && incident.status === "RESOLVED") {
    const at = status.lastSuccessfulAt;
    if (incident.resolution !== "MONITORING_RESTORED" || status.revalidationRequestedAt ||
        !at || !(at <= now) || (status.lastFailureAt && status.lastFailureAt >= at) ||
        (course.intelligenceVerifiedAt && course.intelligenceVerifiedAt > at)) return null;
    if (cps && course.activeAccessRecipeId) {
      if (!publicRead || !await matchesSavedCpsCalendar(courseId, course.activeAccessRecipeId, url)) return null;
      if (await lastSuccessUsedReader(courseId, url, at)) return url;
      // The former success used the saved method. Require a fresh signed
      // browser verification before switching to an ordinary alert job.
      const proof = await getLocalReaderCourseVerification({
        courseId, bookingUrl: url, targetDate: date, players: search.players, notBefore: new Date(at.getTime() + 1),
      });
      return proof?.status === "COMPLETED" && proof.observedAt > at && proof.observedAt <= now ? url : null;
    }
    return await lastSuccessUsedReader(courseId, url, at) ? url : null;
  }
  if (cps && course.activeAccessRecipeId) return null;
  if (status.state !== "AUTO_INVESTIGATING" || incident.status !== "AUTO_INVESTIGATING" ||
      (!incident.engineeringOnly && !(scoped && search.trafficClass === "TEST" &&
        search.syntheticMultiCycle && incident.activeRealSearchCount === 0)) ||
      incident.escalatedAt || !status.lastFailureAt ||
      !status.nextAutomaticAttemptAt || status.nextAutomaticAttemptAt > now) return null;
  const playbook = assessAutomationPlaybook(incident.attemptLedger, incident.cycle);
  if (playbook.conclusion !== "INCOMPLETE" ||
      (scoped || nonMember ? playbook.nextStage !== "OFFICIAL_IDENTITY" :
        (teeItUp || tenFore || webTrac || localChronogolf) && playbook.nextStage !== "INDEPENDENT_CONFIRMATION")) return null;

  const fence = Math.max(...[status.lastFailureAt, status.lastSuccessfulAt, status.revalidationRequestedAt,
    incident.lastSeenAt, incident.confirmedAt, course.intelligenceVerifiedAt]
    .map(at => at?.getTime() ?? 0));
  if (!Number.isFinite(fence) || fence >= now.getTime()) return null;
  const verification = await getLocalReaderCourseVerification({
    courseId, bookingUrl: url, targetDate: date, players: search.players, notBefore: new Date(fence + 1),
  });
  if (verification?.status !== "COMPLETED" || (webTracHost && verification.readerVersion !== "webtrac-rendered-v2") ||
      !(verification.observedAt <= now) ||
      !(verification.observedAt.getTime() > fence)) return null;
  return url;
}
