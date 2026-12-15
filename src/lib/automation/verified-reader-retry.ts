import { getActiveAccessRecipe } from "@/lib/course-discovery/service";
import { chronogolfRecipeBookingUrl } from "@/lib/course-discovery/chronogolf-source";
import { getLocalReaderCourseKey, getLocalReaderCourseVerification } from "@/lib/local-reader/service";
import { isCanonicalLegacyOutdoorOffering } from "@/lib/searches/course-monitoring-target";
import { assessAutomationPlaybook } from "./course-monitoring-playbook";
import { lastSuccessUsedReader, type ActiveAutomationSearch } from "./db-service";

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
  if (search.mode !== "OUTDOOR" || search.remediationDispatchKey || course.id !== courseId ||
      (offeringId && !isCanonicalLegacyOutdoorOffering(courseId, offeringId, offering)) ||
      !course.isPublic || course.bookingMethod !== "PUBLIC_ONLINE" || course.monitoringMode !== "AUTOMATIC" ||
      !status || !incident || incident.activeBatchId || incident.humanReviewReason || !source) return null;

  const cps = /^https:\/\/[a-z0-9-]+\.cps\.golf\/$/u.test(source);
  const publicRead = course.bookingAccessMode === "PUBLIC_SIGNED_OUT" &&
    course.automationEligibility === "ALLOWED" && course.automationReason === "NONE";
  // CPS can be visible to an ordinary signed-out browser even when the
  // server request hit a challenge. Never change the server access policy.
  const browserOnly = cps && course.bookingAccessMode === "CAPTCHA_OR_QUEUE" &&
    course.automationEligibility === "NEEDS_REVIEW" && course.automationReason === "CAPTCHA_OR_QUEUE";
  if (!publicRead && !browserOnly) return null;
  if (!cps && !/^https:\/\/(?:www\.)?chronogolf\.com\/club\/[a-z0-9-]+\/?$/u.test(source)) return null;
  const date = search.date.toISOString().slice(0, 10);
  let url = source;
  if (course.activeAccessRecipeId) {
    const saved = await getActiveAccessRecipe({ courseId });
    if (!saved || saved.record.id !== course.activeAccessRecipeId || saved.recipe.engine !== "EXISTING_ADAPTER") return null;
    const metadata = saved.recipe.adapter;
    if (cps || metadata.family !== "CHRONOGOLF" || metadata.courses.length !== 1 ||
        metadata.timeZone !== course.timeZone) return null;
    try { chronogolfRecipeBookingUrl(source, metadata, date); }
    catch { return null; }
    url = metadata.profileUrl;
  }
  const key = getLocalReaderCourseKey(url);
  if (!key?.startsWith(cps ? "cps:" : "chronogolf:")) return null;
  if (status.state === "HEALTHY" && incident.status === "RESOLVED") {
    const at = status.lastSuccessfulAt;
    if (incident.resolution !== "MONITORING_RESTORED" || status.revalidationRequestedAt ||
        !at || !(at <= now) || (status.lastFailureAt && status.lastFailureAt >= at) ||
        (course.intelligenceVerifiedAt && course.intelligenceVerifiedAt > at)) return null;
    return await lastSuccessUsedReader(courseId, url, at) ? url : null;
  }
  if (status.state !== "AUTO_INVESTIGATING" || incident.status !== "AUTO_INVESTIGATING" ||
      !incident.engineeringOnly || incident.escalatedAt || !status.lastFailureAt ||
      !status.nextAutomaticAttemptAt || status.nextAutomaticAttemptAt > now ||
      assessAutomationPlaybook(incident.attemptLedger, incident.cycle).conclusion !== "INCOMPLETE") return null;

  const fence = Math.max(...[status.lastFailureAt, status.lastSuccessfulAt, status.revalidationRequestedAt,
    incident.lastSeenAt, incident.confirmedAt, course.intelligenceVerifiedAt]
    .map(at => at?.getTime() ?? 0));
  if (!Number.isFinite(fence) || fence >= now.getTime()) return null;
  const verification = await getLocalReaderCourseVerification({
    courseId, bookingUrl: url, targetDate: date, players: search.players, notBefore: new Date(fence + 1),
  });
  if (verification?.status !== "COMPLETED" || !(verification.observedAt <= now) ||
      !(verification.observedAt.getTime() > fence)) return null;
  return url;
}
