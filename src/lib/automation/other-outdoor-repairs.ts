import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { currentOpeningSearches } from "./outdoor-opening-check";
import { confirmedOutdoorReadTime, outdoorProofFields } from "./outdoor-monitoring-proof";
import { sheetRechecks } from "./outdoor-sheet-recheck";
import { outdoorVerificationWhere } from "./outdoor-verification-owner";
import { currentOutdoorPair, recoveryProofVersions, verifyRecoveryReceipt } from "./responder-progress-proof";

const id = z.string().regex(/^c[a-z0-9]{20,32}$/);
const target = z.object({ courseId: id, searchId: id });
const limit = 256;
const week = 7 * 86400000;

// Compute this on the scheduled pass. The operator only reads the saved
// summary. An incomplete scan must never appear as zero verified repairs.
export async function otherOutdoorRepairs(db: Prisma.TransactionClient, original: readonly string[], checked: number) {
  const now = new Date(checked);
  const since = new Date(checked - week);
  const runs = await db.automationRun.findMany({
    where: { promptVersion: recoveryProofVersions[0], status: "COMPLETED", outcome: "outdoor_verified",
      startedAt: { gte: since, lte: now }, completedAt: { gt: since, lte: now } },
    select: { id:true, promptVersion:true, outcome:true, startedAt:true, completedAt:true, runtimeVersion:true, audit:true },
    take: limit + 1,
  });
  if (runs.length > limit) return undefined;
  const candidates = runs.flatMap(run => {
    const row = target.safeParse(run.audit).data;
    return row && !original.includes(row.courseId) ? [{...row, run}] : [];
  });
  if (!candidates.length) return [];
  const ids = [...new Set(candidates.map(c => c.courseId))];
  const searches = [...new Set(candidates.map(c => c.searchId))];
  const [courses, probes] = await Promise.all([
    db.course.findMany({
      where: { id: { in: ids } },
      select: { id:true, name:true, isPublic:true, bookingAccessMode:true, automationEligibility:true,
        monitoringMode:true, providerFamilyKey:true, detectedBookingUrl:true, intelligenceVerifiedAt:true,
        monitoringStatus:{ select:{ state:true, lastFailureAt:true, lastSuccessfulAt:true } },
        supportIncident:{ select:{ cycle:true, status:true, resolution:true, decisionActorId:true, decisionAt:true,
          activeBatchId:true, bookingUrlSnapshot:true, resolvedAt:true } } },
    }),
    db.courseProbe.findMany({
      where: { courseId:{ in:ids }, teeSearchId:{ in:searches }, observedAt:{ lte:now },
        teeSearch:{ ...outdoorVerificationWhere, status:"CANCELLED", checkStatus:"STOPPED", nextCheckAt:null,
          alertGroupId:null, emailDeliveries:{none:{}}, operatorNotificationDeliveries:{none:{}} } },
      select: { ...outdoorProofFields, courseId:true, offeringId:true, observedAt:true, outcome:true, message:true,
        runtimeVersion:true, teeSearch:{ select:{ createdAt:true, date:true, preferences:{
          where:{ courseId:{in:ids}, offering:{active:true, kind:"OUTDOOR", publicAccessStatus:"PUBLIC"} },
          select:{ courseId:true, offeringId:true },
        } } } },
    }),
  ]);
  const [sheets, dated] = await Promise.all([
    sheetRechecks(db, courses.filter(c => c.providerFamilyKey==="PUBLIC_SHEET").map(c => c.id), now),
    currentOpeningSearches(db, courses.flatMap(c => c.monitoringMode==="LOCAL_READER_ONLY" && c.detectedBookingUrl &&
      (c.providerFamilyKey==="GOLFNOW" || c.providerFamilyKey==="TENFORE")
        ? [{id:c.id, name:c.name, family:c.providerFamilyKey, url:c.detectedBookingUrl}] : []), now),
  ]);
  const repairs = [];
  for (const c of courses) {
    const incident = c.supportIncident, status = c.monitoringStatus;
    if (status?.state!=="HEALTHY" || !status.lastSuccessfulAt || status.lastSuccessfulAt>now ||
        !incident?.resolvedAt || incident.resolvedAt<=since || incident.resolvedAt>now ||
        incident.status!=="RESOLVED" || incident.resolution!=="MONITORING_RESTORED" ||
        incident.decisionAt || incident.decisionActorId || incident.activeBatchId ||
        !c.detectedBookingUrl || c.detectedBookingUrl!==incident.bookingUrlSnapshot ||
        sheets.pending.has(c.id) || sheets.failures.has(c.id)) continue;
    const signed = sheets.openingSearches.get(c.id) ?? dated.get(c.id);
    if (c.monitoringMode!=="AUTOMATIC" && !(c.monitoringMode==="LOCAL_READER_ONLY" && signed)) continue;
    const at = +incident.resolvedAt;
    const lastSuccess = +status.lastSuccessfulAt;
    const valid = candidates.some(({courseId,searchId,run}) => {
      if (courseId!==c.id) return false;
      const reads = probes.filter(p => p.courseId===courseId && p.teeSearchId===searchId);
      const receipt = verifyRecoveryReceipt(run,checked,reads);
      if (!receipt || receipt.at<at || !currentOutdoorPair([receipt],c,checked,signed)) return false;
      // Renewals start after the original incident closed. Never turn one
      // into a fresh repair or attribute an older recovery to a later test.
      const search = reads[0].teeSearch;
      const selected = search.preferences.filter(p => p.courseId===courseId);
      const offering = selected[0]?.offeringId;
      if (+search.createdAt>at || selected.length!==1 || !offering) return false;
      const observations = (run.audit as {observations:string[]}).observations.map(Date.parse);
      const pair = reads.filter(p => observations.includes(+p.observedAt));
      return pair.length===2 && pair.every(p => {
        const read = confirmedOutdoorReadTime(p);
        const sheet = (p.rawSummary as {publicAvailability:{date:string}}).publicAvailability;
        return read!==null && read>=+search.createdAt && read<=lastSuccess &&
          (!p.offeringId || p.offeringId===offering) && sheet.date===search.date.toISOString().slice(0,10);
      });
    });
    if (valid) repairs.push({id:c.id, name:c.name, at});
  }
  return repairs.sort((a,b) => b.at-a.at || a.id.localeCompare(b.id));
}
