import { simulatorDurationMatches } from "@/lib/searches/simulator-duration";
import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { isSearchWindowActive } from "@/lib/automation/date-boundary";
import { isDiscoveryPilotSearch, isExistingOutdoorTest, isExistingSimulatorTest } from "./config";
import { parseCourseLocalWindowEnd } from "@/lib/searches/window-end";
import { zonedDateTimeToDate } from "@/lib/timezones";
import { assertActiveAccessRecipeInTransaction, getActiveAccessRecipe, type DiscoveryTarget } from "./service";
import { accessExecutionInputSchema, accessExecutionResultSchema, type AccessExecutionInput, type AccessExecutionResult, type CourseAccessRecipeData } from "./recipe";
import { isReaderObservationCurrent } from "./observation-clock";
import { isTeeItUpRecipeSlotLink } from "./teeitup-recipe-source";
import { isChronogolfRecipeSlotLink } from "./chronogolf-source";
import { isYouCanBookRecipeSlotLink } from "./youcanbook-public";
import { deriveCourseTrustedContext, discoveryTrustedContextSchema, isCurrentTrustedContext, type DiscoveryTrustedContext } from "./trusted-context";

const EXECUTION_TTL_MS = 180_000;
const RESULT_TTL_MS = 90_000;
const contextSchema = accessExecutionInputSchema;
export type ColdStartTrace = { discoveryJobId: string; firstPickedUpAt: string; deadlineAt: string; firstWarmQueuedAt: string;
  initialExecution: boolean; firstWarmExceeded: boolean; currentLateFromColdDeadline?: boolean; firstWarmFinishedAt?: string; firstWarmStatus?: string };
type Context = { target: DiscoveryTarget; recipeId: string; recipeHash: string; input: AccessExecutionInput; alertGeneration: number; trustedContext?: DiscoveryTrustedContext;
  queuedAt?: string; consumed?: { recipeHash: string; observedAt: string; consumedAt: string };
  coldStart?: ColdStartTrace; resumeScheduleVersion?: number };
const json = (value: unknown): Prisma.InputJsonValue => JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;

function readContext(value: unknown): Context {
  const context = value as Context;
  if (!context || typeof context.recipeId !== "string" || typeof context.recipeHash !== "string" ||
      !context.target?.courseId || !Number.isInteger(context.alertGeneration)) throw new Error("Invalid recipe execution context");
  contextSchema.parse(context.input);
  if (context.trustedContext !== undefined) discoveryTrustedContextSchema.parse(context.trustedContext);
  return context;
}

function requiresPhoneContext(recipe: unknown) {
  const value = recipe as { engine?: string; adapter?: { family?: string; publicCatalogMode?: string; publicLocationProof?: { kind?: string }; officialContactProof?: unknown; officialRouteOwnershipProof?: unknown; officialPostalConflictProof?: unknown; officialStreetTypeOmittedProof?: unknown; officialDelegatedBookingProof?: { physicalContactProof?: unknown; intentionalDelegationProof?: unknown } } };
  return value?.engine === "EXISTING_ADAPTER" && (value.adapter?.family === "CPS" && Boolean(value.adapter.officialPostalConflictProof || value.adapter.publicCatalogMode === "OFFICIAL_NAMED_ONLINE_COURSES") ||
    value.adapter?.family === "ACUITY" && Boolean(value.adapter.officialContactProof) ||
    value.adapter?.family === "USCHEDULE" && value.adapter.publicLocationProof?.kind === "PUBLIC_LOCATION_SERVICE_POOL_V1" ||
    value.adapter?.family === "FOREUP" && Boolean(value.adapter.officialRouteOwnershipProof) ||
    value.adapter?.family === "TEEITUP" && Boolean(value.adapter.officialStreetTypeOmittedProof || value.adapter.officialDelegatedBookingProof?.physicalContactProof || value.adapter.officialDelegatedBookingProof?.intentionalDelegationProof));
}

export function recipeExecutionDeadline(now: Date, coldStart?: ColdStartTrace) {
  const normal = now.getTime() + EXECUTION_TTL_MS;
  const coldDeadline = coldStart?.initialExecution ? Date.parse(coldStart.deadlineAt) : NaN;
  // A missed SLO never suppresses useful later availability. Only the first
  // on-time attempt uses the original budget; normal retries retain their TTL.
  return new Date(Number.isFinite(coldDeadline) && coldDeadline > now.getTime() ? Math.min(normal, coldDeadline) : normal);
}
export function resumeColdStartTrace(prior: ColdStartTrace, now: Date): ColdStartTrace {
  return { ...prior, initialExecution: false,
    firstWarmExceeded: prior.firstWarmExceeded || !prior.firstWarmFinishedAt && now.getTime() > Date.parse(prior.deadlineAt),
    currentLateFromColdDeadline: now.getTime() > Date.parse(prior.deadlineAt) };
}

// Only fixed, signed-out HTTP readers can run inside a search check. No native
// page, browser, learned scripts or alternate transport is available here.
export function canReadSimulatorDirectly(recipe: CourseAccessRecipeData) {
  if (recipe.target.kind !== "SIMULATOR" || !recipe.target.offeringId || recipe.engine !== "EXISTING_ADAPTER") return false;
  const adapter = recipe.adapter;
  if ("requiredCapability" in adapter || "warmTransport" in adapter) return false;
  return adapter.family === "YOUCANBOOKME" || adapter.family === "SIMPLY_SCHEDULE_APPOINTMENTS" ||
    (adapter.family === "ACUITY" && !adapter.officialContactProof);
}

async function canExecuteRecipe(searchId: string, target: DiscoveryTarget, tx?: Prisma.TransactionClient) {
  if (await isDiscoveryPilotSearch(searchId, process.env, tx)) return true;
  return target.kind === "SIMULATOR" && target.offeringId
    ? isExistingSimulatorTest(searchId, process.env, tx)
    : target.kind === "OUTDOOR" && !target.offeringId && isExistingOutdoorTest(searchId, process.env, tx);
}

export async function getOrQueueRecipeExecution(input: { searchId: string; target: DiscoveryTarget; input: AccessExecutionInput;
  allowDirectSimulatorRead?: boolean }) {
  if (!await canExecuteRecipe(input.searchId, input.target)) return null;
  const active = await getActiveAccessRecipe(input.target);
  if (!active) return null;
  const parameters = accessExecutionInputSchema.parse(input.input);
  const execution = await prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT "id" FROM "TeeSearch" WHERE "id" = ${input.searchId} FOR UPDATE`;
    const search = await tx.teeSearch.findUnique({ where: { id: input.searchId } });
    if (!search || search.status !== "ACTIVE") return null;
    const preference = await tx.coursePreference.findFirst({ where: { teeSearchId: search.id, courseId: input.target.courseId,
      ...(input.target.offeringId ? { offeringId: input.target.offeringId } : {}) } });
    if (!preference || search.date.toISOString().slice(0, 10) !== parameters.date || search.players !== parameters.players ||
      search.startTime !== parameters.startTime || search.endTime !== parameters.endTime ||
      (input.target.kind === "SIMULATOR" && !simulatorDurationMatches(search.durationMinutes, parameters.durationMinutes ?? 0))) return null;
    const key = createHash("sha256").update(JSON.stringify([search.id, search.alertGeneration, active.record.id, parameters])).digest("hex");
    const verificationKey = `recipe:${key}`;
    const now = new Date();
    const previous = await tx.localReaderJob.findUnique({ where: { verificationKey } });
    if (previous?.status === "COMPLETED" && previous.resultExpiresAt && previous.resultExpiresAt > now &&
        (previous.scheduleVersion === search.scheduleVersion || readContext(previous.sourceContext).resumeScheduleVersion === search.scheduleVersion)) {
      const result = accessExecutionResultSchema.parse(previous.result);
      // Keep the full delivery window until the workflow sees the failure.
      // Coalesce sibling callbacks, but let the one-minute retry read again.
      // Never shorten an access restriction or a provider cooldown.
      if (input.target.kind === "SIMULATOR" && ["INCOMPLETE", "FAILED"].includes(result.status) &&
          (["ADAPTER_IDENTITY_MISMATCH", "ADAPTER_READ_FAILED", "SKEDDA_PUBLIC_READ_FAILED",
            "YOUCANBOOK_AVAILABILITY_UNVERIFIED"].includes(result.evidence.reason ?? "") ||
            recipeFailureIsRetryable(result.evidence.reason) && result.evidence.reason !== "PROVIDER_THROTTLED")) {
        const retryAfter = new Date(now.getTime() + 45_000);
        if (previous.resultExpiresAt > retryAfter) {
          await tx.localReaderJob.updateMany({ where: { id: previous.id, status: "COMPLETED",
            resultExpiresAt: previous.resultExpiresAt }, data: { resultExpiresAt: retryAfter } });
        }
      }
      return { state: "ready" as const, jobId: previous.id, recipeId: active.record.id, recipeHash: active.record.hash, result };
    }
    if (previous && ["PENDING", "LEASED"].includes(previous.status) && previous.jobExpiresAt > now) return { state: "pending" as const };
    const priorExecution = previous ?? await tx.localReaderJob.findFirst({ where: { purpose: "RECIPE_CHECK", courseId: input.target.courseId,
      AND: [{ sourceContext: { path: ["searchId"], equals: search.id } }, { sourceContext: { path: ["recipeId"], equals: active.record.id } },
        { sourceContext: { path: ["alertGeneration"], equals: search.alertGeneration } }] }, orderBy: { createdAt: "asc" }, select: { sourceContext: true } });
    let coldStart: ColdStartTrace | undefined;
    if (priorExecution) {
      const prior = readContext(priorExecution.sourceContext).coldStart;
      if (prior) coldStart = resumeColdStartTrace(prior, now);
    } else {
      const origin = await tx.courseDiscoveryJob.findFirst({ where: { courseId: input.target.courseId, offeringId: input.target.offeringId ?? null, status: "SUCCEEDED",
        AND: [{ result: { path: ["recipeId"], equals: active.record.id } }, { request: { path: ["demand", "searchId"], equals: search.id } },
          { request: { path: ["demand", "alertGeneration"], equals: search.alertGeneration } }] },
        orderBy: { completedAt: "desc" }, select: { id: true, firstPickedUpAt: true, deadlineAt: true } });
      if (origin?.firstPickedUpAt && origin.deadlineAt) coldStart = { discoveryJobId: origin.id, firstPickedUpAt: origin.firstPickedUpAt.toISOString(),
        deadlineAt: origin.deadlineAt.toISOString(), firstWarmQueuedAt: now.toISOString(), initialExecution: true,
        firstWarmExceeded: origin.deadlineAt <= now, currentLateFromColdDeadline: origin.deadlineAt <= now };
    }
    const context: Context = { target: input.target, recipeId: active.record.id, recipeHash: active.record.hash, input: parameters, alertGeneration: search.alertGeneration, queuedAt: now.toISOString(),
      ...(active.trustedContext ? { trustedContext: active.trustedContext } : {}),
      ...(coldStart ? { coldStart } : {}) };
    const data = { teeSearchId: search.id, courseId: input.target.courseId, scheduleVersion: search.scheduleVersion,
      purpose: "RECIPE_CHECK" as const, courseKey: `recipe:${active.record.id}`, targetDate: parameters.date, players: parameters.players,
      bookingUrl: active.recipe.source.bookingUrl, status: "PENDING" as const, sourceContext: json(context),
      jobExpiresAt: recipeExecutionDeadline(now, coldStart), leaseToken: null, leaseExpiresAt: null,
      result: Prisma.DbNull, resultExpiresAt: null, claimedAt: null, completedAt: null, resumeScheduleVersion: null };
    // Claim before leaving the transaction. If the function dies the ordinary
    // worker can reclaim this same job after the short lease, within its TTL.
    const directSimulator = input.allowDirectSimulatorRead && input.target.kind === "SIMULATOR" &&
      search.mode === "SIMULATOR" && canReadSimulatorDirectly(active.recipe);
    // A verified public Chelsea calendar only needs signed-out date filters.
    // Check the current course controls before claiming the same bounded job
    // that the worker would otherwise pick up. Keep first discovery on its worker.
    const directOutdoor = search.mode === "OUTDOOR" && input.target.kind === "OUTDOOR" &&
      !input.target.offeringId && !coldStart?.initialExecution &&
      active.recipe.target.kind === "OUTDOOR" && active.recipe.target.courseId === input.target.courseId &&
      active.recipe.engine === "EXISTING_ADAPTER" && active.recipe.adapter.family === "CHELSEA" &&
      active.recipe.adapter.protocol === "PUBLIC_BOOKING_ADMIN_V1" &&
      Boolean(await tx.course.findFirst({
        where: { id: input.target.courseId, activeAccessRecipeId: active.record.id, isPublic: true,
          monitoringMode: "AUTOMATIC", automationEligibility: "ALLOWED",
          bookingMethod: "PUBLIC_ONLINE", bookingAccessMode: "PUBLIC_SIGNED_OUT" },
        select: { id: true },
      }));
    const direct = (directSimulator || directOutdoor) && !coldStart?.initialExecution &&
      isSearchWindowActive({ date: search.date, endTime: search.endTime, courseTimeZones: [parameters.timeZone],
        fallbackTimeZone: search.userTimeZone, now });
    const leaseToken = direct ? randomUUID() : null;
    const record = { ...data, teeSearchId: null, sourceContext: json({ ...context, searchId: search.id }),
      deviceId: null, ...(leaseToken ? { status: "LEASED" as const, deviceId: "workflow-http", leaseToken,
        leaseExpiresAt: new Date(now.getTime() + 32_000), claimedAt: now } : {}) };
    const job = await tx.localReaderJob.upsert({ where: { verificationKey }, create: { ...record, verificationKey }, update: record });
    if (leaseToken) return { state: "direct" as const, id: job.id, leaseToken, deadlineAt: new Date(now.getTime() + 24_000) };
    return { state: "pending" as const };
  });
  if (execution?.state !== "direct") return execution;
  const { id, leaseToken, deadlineAt } = execution;
  try {
    const { executeAccessRecipe } = await import("./executor");
    const result = await executeAccessRecipe(active.recipe, parameters, { deadlineAt, trustedContext: active.trustedContext });
    // Preserve access and rate-limit outcomes. Never retry an access wall on
    // another transport or convert an incomplete read to an empty calendar.
    if (recipeResultIsSuccessful(result) || result.status === "ACCESS_REQUIRED" || result.evidence.reason === "PROVIDER_THROTTLED") {
      await completeRecipeExecution(id, leaseToken, result);
      return { state: "ready" as const, jobId: id, recipeId: active.record.id, recipeHash: active.record.hash, result,
        ...(input.target.kind === "OUTDOOR" && recipeResultIsSuccessful(result) ? { freshDirectRead: true } : {}) };
    }
  } catch {
    // A failed validation or expired lease cannot supply an observation.
  }
  await prisma.localReaderJob.updateMany({ where: { id, status: "LEASED", leaseToken, deviceId: "workflow-http",
    jobExpiresAt: { gt: new Date() } }, data: { status: "PENDING", claimedAt: null, deviceId: null, leaseExpiresAt: null, leaseToken: null } });
  return { state: "pending" as const };
}

export async function claimNextRecipeExecution(workerId: string) {
  if (!/^[A-Za-z0-9._-]{1,100}$/u.test(workerId)) throw new Error("Invalid worker id");
  const candidates = await prisma.localReaderJob.findMany({ where: { purpose: "RECIPE_CHECK", jobExpiresAt: { gt: new Date() },
    // Give an untouched job its first chance before an expired lease can
    // take the same browser a second time. Preserve FIFO within each group.
    OR: [{ status: "PENDING" }, { status: "LEASED", leaseExpiresAt: { lt: new Date() } }] },
    orderBy: [{ status: "asc" }, { createdAt: "asc" }, { id: "asc" }], take: 10 });
  let browserFull = false;
  for (const row of candidates) {
    const context = readContext(row.sourceContext);
    const searchId = (row.sourceContext as unknown as { searchId: string }).searchId;
    if (!await canExecuteRecipe(searchId, context.target)) continue;
    const active = await getActiveAccessRecipe(context.target);
    const search = await prisma.teeSearch.findUnique({ where: { id: searchId }, include: { preferences: true } });
    if (!active || active.record.id !== context.recipeId || active.record.hash !== context.recipeHash || !search ||
        requiresPhoneContext(active.recipe) && !isCurrentTrustedContext(context.trustedContext, active.trustedContext ?? {}) ||
        context.trustedContext !== undefined && !isCurrentTrustedContext(context.trustedContext, active.trustedContext ?? {}) ||
        search.status !== "ACTIVE" || search.alertGeneration !== context.alertGeneration || search.scheduleVersion !== row.scheduleVersion ||
        !search.preferences.some(pref => pref.courseId === context.target.courseId && (!context.target.offeringId || pref.offeringId === context.target.offeringId)) ||
        !isSearchWindowActive({ date: search.date, endTime: search.endTime, courseTimeZones: [context.input.timeZone], fallbackTimeZone: search.userTimeZone, now: new Date() })) {
      await prisma.localReaderJob.updateMany({ where: { id: row.id, status: row.status, leaseToken: row.leaseToken,
        scheduleVersion: row.scheduleVersion }, data: { status: "EXPIRED" } });
      continue;
    }
    const token = randomUUID();
    const heavy = context.target.kind === "SIMULATOR" && active.recipe.engine === "EXISTING_ADAPTER" &&
      ["USCHEDULE", "PLAYBYPOINT", "SKEDDA"].includes(active.recipe.adapter.family);
    if (heavy && browserFull) continue;
    const claim = (tx: Pick<Prisma.TransactionClient, "localReaderJob">, now: Date) => {
      // The native process has a 90s timeout. Leave time for result delivery,
      // then allow one more claim within the original 180s job deadline.
      const leaseExpiresAt = heavy ? new Date(Math.min(row.jobExpiresAt.getTime(), now.getTime() + 105_000)) : row.jobExpiresAt;
      return tx.localReaderJob.updateMany({ where: { id: row.id, status: row.status, leaseToken: row.leaseToken,
        scheduleVersion: row.scheduleVersion, jobExpiresAt: { equals: row.jobExpiresAt, gt: now } },
        data: { status: "LEASED", deviceId: workerId, leaseToken: token, claimedAt: now, leaseExpiresAt } });
    };
    const claimed = heavy ? await prisma.$transaction(async tx => {
      // Serialize admission per worker, without holding a lock during network I/O.
      const [lock] = await tx.$queryRaw<Array<{ acquired: boolean }>>`SELECT pg_try_advisory_xact_lock(
        hashtext('simulator-browser'), hashtext(${workerId})) AS acquired`;
      if (!lock?.acquired) return null;
      const now = new Date();
      const running = await tx.localReaderJob.findMany({ where: { deviceId: workerId, purpose: "RECIPE_CHECK",
        status: "LEASED", jobExpiresAt: { gt: now }, leaseExpiresAt: { gt: now } },
        select: { claimedAt: true }, take: 2 });
      // Avoid starting two full Chrome processes in the same poll. Once
      // startup has settled the worker can still run two reads concurrently.
      if (running.length >= 2 || running.some(job => job.claimedAt && now.getTime() - job.claimedAt.getTime() < 5_000)) return null;
      return claim(tx, now);
    }) : await claim(prisma, new Date());
    if (!claimed) { browserFull = true; continue; }
    if (claimed.count === 1) return { id: row.id, leaseToken: token, deadlineAt: row.jobExpiresAt.toISOString(), recipe: active.recipe, input: context.input,
      ...(active.trustedContext ? { trustedContext: active.trustedContext } : {}),
      ...(context.coldStart ? { coldStart: context.coldStart, firstPickedUpAt: context.coldStart.firstPickedUpAt } : {}) };
  }
  return null;
}

export async function completeRecipeExecution(id: string, leaseToken: string, value: unknown) {
  const result = accessExecutionResultSchema.parse(value);
  const completion = await prisma.$transaction(async tx => {
    const initial = await tx.localReaderJob.findUnique({ where: { id } });
    if (!initial) throw new Error("Recipe execution is missing");
    const initialSearchId = (initial.sourceContext as unknown as { searchId: string }).searchId;
    await tx.$queryRaw`SELECT "id" FROM "TeeSearch" WHERE "id" = ${initialSearchId} FOR UPDATE`;
    await tx.$queryRaw`SELECT "id" FROM "LocalReaderJob" WHERE "id" = ${id} FOR UPDATE`;
    const job = await tx.localReaderJob.findUnique({ where: { id } });
    const now = new Date();
    if (job?.purpose === "RECIPE_CHECK" && job.status === "COMPLETED" && job.leaseToken === leaseToken && isDeepStrictEqual(job.result, result)) {
      const context = readContext(job.sourceContext);
      return { searchId: (job.sourceContext as unknown as { searchId: string }).searchId, target: context.target, recipeId: context.recipeId, complete: result.complete,
        ...(context.coldStart ? { coldStart: context.coldStart } : {}) };
    }
    if (!job || job.purpose !== "RECIPE_CHECK" || job.status !== "LEASED" || job.leaseToken !== leaseToken ||
        !job.leaseExpiresAt || job.leaseExpiresAt <= now || job.jobExpiresAt <= now) throw new Error("Recipe execution lease expired");
    const context = readContext(job.sourceContext);
    const searchId = (job.sourceContext as unknown as { searchId: string }).searchId;
    await tx.$queryRaw`SELECT "id" FROM "TeeSearch" WHERE "id" = ${searchId} FOR UPDATE`;
    const search = await tx.teeSearch.findUnique({ where: { id: searchId }, include: { preferences: true } });
    // This reader has finished. Keep admission bounded while it is working,
    // then release only its locked, token-checked job if the search moved on.
    if (!search || search.status !== "ACTIVE") {
      await tx.localReaderJob.updateMany({
        where: { id, purpose: "RECIPE_CHECK", status: "LEASED", leaseToken, scheduleVersion: job.scheduleVersion },
        data: { status: "EXPIRED", leaseExpiresAt: null, leaseToken: null },
      });
      return null;
    }
    const target = context.target.offeringId ? await tx.courseOffering.findUnique({ where: { id: context.target.offeringId } }) : await tx.course.findUnique({ where: { id: context.target.courseId } });
    if (search.alertGeneration !== context.alertGeneration || !await canExecuteRecipe(search.id, context.target, tx) ||
        search.scheduleVersion !== job.scheduleVersion || target?.activeAccessRecipeId !== context.recipeId ||
        !search.preferences.some(pref => pref.courseId === context.target.courseId && (!context.target.offeringId || pref.offeringId === context.target.offeringId)) ||
        result.evidence.recipeHash !== context.recipeHash || !job.claimedAt ||
        !isReaderObservationCurrent(Date.parse(result.observedAt), job.claimedAt.getTime(), now.getTime())) throw new Error("Recipe execution is no longer current");
    if (result.complete && (!result.evidence.venueVerified || !result.evidence.dateVerified || !result.evidence.capacityVerified ||
        !result.evidence.durationVerified || !result.evidence.completeVerified)) throw new Error("Incomplete recipe evidence");
    const stored = await tx.courseAccessRecipe.findUniqueOrThrow({ where: { id: context.recipeId } });
    if (requiresPhoneContext(stored.payload)) {
      // A simulator offering inherits physical contact identity from its Course.
      const phoneSource = context.target.offeringId ? await tx.course.findUnique({ where: { id: context.target.courseId }, select: { phone: true } }) : target;
      if (!phoneSource || !isCurrentTrustedContext(context.trustedContext, deriveCourseTrustedContext(phoneSource as { phone?: unknown })))
        throw new Error("Recipe execution is no longer current");
    }
    await assertActiveAccessRecipeInTransaction(tx, context.target, context.recipeId);
    const bookingUrl = (stored.payload as unknown as { source: { bookingUrl: string } }).source.bookingUrl;
    const storedRecipe = stored.payload as unknown as { engine: string; adapter?: { family: string; facilityIds?: number[] } };
    if (result.sourceUrl !== bookingUrl) throw new Error("Recipe source changed");
    for (const slot of result.slots) {
      const correctBookingUrl = storedRecipe.engine === "EXISTING_ADAPTER" && storedRecipe.adapter?.family === "TEEITUP"
        ? isTeeItUpRecipeSlotLink(bookingUrl, context.input.date, storedRecipe.adapter.facilityIds ?? [], slot)
        : storedRecipe.engine === "EXISTING_ADAPTER" && storedRecipe.adapter?.family === "CHRONOGOLF"
          ? isChronogolfRecipeSlotLink(bookingUrl, storedRecipe.adapter, context.input.date, slot)
          : storedRecipe.engine === "EXISTING_ADAPTER" && storedRecipe.adapter?.family === "YOUCANBOOKME"
            ? isYouCanBookRecipeSlotLink(bookingUrl, storedRecipe.adapter, slot) : slot.bookingUrl === bookingUrl;
      if (!correctBookingUrl || (context.target.kind === "OUTDOOR" && slot.availableSpots < context.input.players) ||
          !isRecipeSlotWithinWindow(slot, context.input, now) ||
          (context.input.durationMinutes && (!slot.endsAt || Date.parse(slot.endsAt) - Date.parse(slot.startsAt) !== context.input.durationMinutes * 60_000))) throw new Error("Invalid recipe slot");
    }
    const coldStart = context.coldStart ? { ...context.coldStart,
      firstWarmExceeded: context.coldStart.firstWarmExceeded || context.coldStart.initialExecution && now.getTime() > Date.parse(context.coldStart.deadlineAt),
      currentLateFromColdDeadline: now.getTime() > Date.parse(context.coldStart.deadlineAt),
      ...(context.coldStart.initialExecution ? { firstWarmFinishedAt: now.toISOString(), firstWarmStatus: result.status } : {}) } : undefined;
    await tx.localReaderJob.update({ where: { id }, data: { status: "COMPLETED", result: json(result), completedAt: now,
      resultExpiresAt: new Date(now.getTime() + RESULT_TTL_MS), leaseExpiresAt: null,
      ...(coldStart ? { sourceContext: json({ ...context, searchId, coldStart }) } : {}) } });
    return { searchId, target: context.target, recipeId: context.recipeId, complete: result.complete, ...(coldStart ? { coldStart } : {}) };
  });
  // Reject outside the transaction so a stale result cannot roll back the release.
  if (!completion) throw new Error("Recipe execution is no longer current");
  return completion;
}

export async function attachRecipeResumeVersion(jobId: string, scheduleVersion: number, expectedSearchId?: string) {
  return prisma.$transaction(async tx => {
    const job = await tx.localReaderJob.findUnique({ where: { id: jobId } });
    if (!job || job.purpose !== "RECIPE_CHECK" || job.status !== "COMPLETED" || !job.resultExpiresAt || job.resultExpiresAt <= new Date()) return false;
    const context = readContext(job.sourceContext);
    const searchId = (job.sourceContext as unknown as { searchId: string }).searchId;
    if (expectedSearchId && searchId !== expectedSearchId) return false;
    await tx.$queryRaw`SELECT "id" FROM "TeeSearch" WHERE "id" = ${searchId} FOR UPDATE`;
    const search = await tx.teeSearch.findUnique({ where: { id: searchId } });
    if (!search || search.status !== "ACTIVE" || search.scheduleVersion !== scheduleVersion || search.alertGeneration !== context.alertGeneration ||
        search.date.toISOString().slice(0, 10) !== context.input.date || search.players !== context.input.players ||
        search.startTime !== context.input.startTime || search.endTime !== context.input.endTime ||
        (context.target.kind === "SIMULATOR" && !simulatorDurationMatches(search.durationMinutes, context.input.durationMinutes ?? 0))) return false;
    const updated = await tx.localReaderJob.updateMany({ where: { id: jobId, purpose: "RECIPE_CHECK", status: "COMPLETED", resultExpiresAt: { gt: new Date() } },
      data: { sourceContext: json({ ...context, searchId, resumeScheduleVersion: scheduleVersion }) } });
    return updated.count === 1;
  });
}

type RecipeObservation = { jobId: string; recipeId: string; courseId: string; offeringId?: string; searchId: string };
export async function assertRecipeObservationCurrent(tx: Prisma.TransactionClient, input: RecipeObservation) {
  await getCurrentObservationRecipe(tx, input);
}

export async function getCurrentObservationRecipe(tx: Prisma.TransactionClient, input: RecipeObservation) {
  const row = await tx.localReaderJob.findUnique({ where: { id: input.jobId } });
  if (!row || row.status !== "COMPLETED" || row.purpose !== "RECIPE_CHECK" || !row.resultExpiresAt || row.resultExpiresAt <= new Date() ||
      row.courseId !== input.courseId || (row.sourceContext as unknown as { searchId: string }).searchId !== input.searchId) throw new Error("Recipe observation was superseded");
  const context = readContext(row.sourceContext);
  const expectedKind = input.offeringId ? "SIMULATOR" : "OUTDOOR";
  if (context.recipeId !== input.recipeId || context.target.courseId !== input.courseId ||
      (context.target.offeringId ?? null) !== (input.offeringId ?? null) || context.target.kind !== expectedKind ||
      row.targetDate !== context.input.date || row.players !== context.input.players) throw new Error("Recipe observation target changed");
  const search = await tx.teeSearch.findUnique({ where: { id: input.searchId } });
  if (!search || search.status !== "ACTIVE" || search.mode !== expectedKind || search.alertGeneration !== context.alertGeneration ||
      (row.scheduleVersion !== search.scheduleVersion && context.resumeScheduleVersion !== search.scheduleVersion) ||
      search.date.toISOString().slice(0, 10) !== context.input.date || search.players !== context.input.players ||
      search.startTime !== context.input.startTime || search.endTime !== context.input.endTime ||
      (expectedKind === "SIMULATOR" && !simulatorDurationMatches(search.durationMinutes, context.input.durationMinutes ?? 0))) throw new Error("Recipe observation demand changed");
  const record = await assertActiveAccessRecipeInTransaction(tx, input, input.recipeId);
  const result = accessExecutionResultSchema.parse(row.result);
  if (record.hash !== context.recipeHash || result.evidence.recipeHash !== context.recipeHash || !recipeResultIsSuccessful(result)) throw new Error("Recipe observation version changed");
  return record;
}

/** Only the canonical match transaction may release an observation's delivery fence. */
export async function markRecipeObservationConsumed(tx: Prisma.TransactionClient, input: { jobId: string; recipeId: string; courseId: string; offeringId?: string; searchId: string }) {
  await assertRecipeObservationCurrent(tx, input);
  const row = await tx.localReaderJob.findUniqueOrThrow({ where: { id: input.jobId } });
  const context = readContext(row.sourceContext);
  const result = accessExecutionResultSchema.parse(row.result);
  const marked = await tx.localReaderJob.updateMany({ where: { id: row.id, status: "COMPLETED", sourceContext: { equals: row.sourceContext as Prisma.InputJsonValue },
    result: { equals: row.result as Prisma.InputJsonValue }, resultExpiresAt: { gt: new Date() } }, data: { sourceContext: json({ ...context, searchId: input.searchId,
      consumed: { recipeHash: context.recipeHash, observedAt: result.observedAt, consumedAt: new Date().toISOString() } }) } });
  if (marked.count !== 1) throw new Error("Recipe observation changed before canonical consumption");
  // Only this original, fully validated outdoor execution can order an older
  // course-wide fence. Simulator offerings do not settle outdoor ambiguity.
  const observedAt = new Date(result.observedAt);
  return context.target.kind === "OUTDOOR" && !context.target.offeringId &&
    row.claimedAt instanceof Date && row.completedAt instanceof Date &&
    isReaderObservationCurrent(observedAt.getTime(), row.claimedAt.getTime(), row.completedAt.getTime())
    ? { claimedAt: new Date(row.claimedAt.getTime()), observedAt } : null;
}

export function recipeResultIsSuccessful(result: AccessExecutionResult) { return result.complete && ["AVAILABLE", "EMPTY"].includes(result.status); }
export function recipeFailureIsRetryable(reason?: string) {
  return ["BROWSER_UNAVAILABLE", "LOCAL_CHROME_REQUIRED", "PROVIDER_THROTTLED", "PIPELINE_DEADLINE", "DEADLINE_EXCEEDED", "DISCOVERY_EXECUTION_TIMEOUT"].includes(reason ?? "");
}

/** A missing local capability does not invalidate a method already proven on
 * the provider. Keep that recipe for the next normal execution after recovery. */
export function recipeExecutionNeedsRepair(result: AccessExecutionResult) {
  return !recipeResultIsSuccessful(result) && !recipeFailureIsRetryable(result.evidence.reason);
}

/** Server-side acceptance uses absolute bounds too: 24:00 is the following
 * venue-local midnight, and a rental must finish no later than that instant. */
export function isRecipeSlotWithinWindow(slot: { startsAt: string; endsAt?: string }, input: AccessExecutionInput, now = new Date()) {
  const startsAt = Date.parse(slot.startsAt);
  const endsAt = slot.endsAt === undefined ? undefined : Date.parse(slot.endsAt);
  const windowStart = zonedDateTimeToDate(`${input.date}T${input.startTime}:00`, input.timeZone).getTime();
  const windowEnd = parseCourseLocalWindowEnd(input.date, input.endTime, input.timeZone).getTime();
  return Number.isFinite(startsAt) && Number.isFinite(windowStart) && Number.isFinite(windowEnd) &&
    startsAt > now.getTime() && startsAt >= windowStart && startsAt < windowEnd &&
    (endsAt === undefined || Number.isFinite(endsAt) && endsAt > startsAt && endsAt <= windowEnd);
}
