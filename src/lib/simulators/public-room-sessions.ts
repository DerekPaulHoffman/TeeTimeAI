import { getActiveAccessRecipe } from "@/lib/course-discovery/service";
import { executeYouCanBook } from "@/lib/course-discovery/youcanbook-executor";
import { isYouCanBookRecipeSlotLink } from "@/lib/course-discovery/youcanbook-public";
import { getSafeOfficialBookingUrl } from "@/lib/email/search-delivery-outbox";
import type { PublicSimulatorSession } from "./public-sessions";

/** Browsing may replay a bound, signed-out room catalog. Never enqueue a
 * discovery job, run a browser recipe, or trust a caller-supplied source. */
export async function readPublicRoomSessions(input: {
  courseId: string; offeringId: string; recipeId: string; bookingUrl: string;
  timeZone: string; date: string; startTime: string; endTime: string;
  durations: number[]; deadlineAt: Date; signal: AbortSignal;
}): Promise<PublicSimulatorSession[] | null> {
  const target = { courseId: input.courseId, offeringId: input.offeringId };
  const active = await getActiveAccessRecipe(target);
  if (!active || active.record.id !== input.recipeId) return null;
  const { recipe } = active;
  if (recipe.engine !== "EXISTING_ADAPTER" || recipe.adapter.family !== "YOUCANBOOKME" ||
      recipe.target.kind !== "SIMULATOR" || recipe.target.offeringId !== target.offeringId ||
      recipe.target.courseId !== target.courseId || recipe.source.bookingUrl !== input.bookingUrl ||
      recipe.source.timeZone !== input.timeZone || input.durations.length !== 1 ||
      recipe.adapter.rooms[0].durationMinutes !== input.durations[0]) return null;

  // This reader holds per-request provider leases internally. An outer lease
  // would deadlock the public calendar reads against their own request.
  const slots = await executeYouCanBook(recipe.source, recipe.adapter, {
    date: input.date, timeZone: input.timeZone, players: 1, startTime: input.startTime,
    endTime: input.endTime, durationMinutes: input.durations[0],
  }, { deadlineAt: input.deadlineAt, signal: input.signal });
  const confirmedAt = new Date();
  const current = await getActiveAccessRecipe(target);
  if (current?.record.id !== active.record.id || current.record.hash !== active.record.hash ||
      input.signal.aborted || Date.now() >= input.deadlineAt.getTime()) return null;
  const sessions: PublicSimulatorSession[] = [];
  for (const slot of slots) {
    if (!slot.endsAt || !isYouCanBookRecipeSlotLink(input.bookingUrl, recipe.adapter, slot) ||
        !getSafeOfficialBookingUrl(slot.bookingUrl)) throw new Error("Unverified room session");
    const room = recipe.adapter.rooms.find(rental => rental.profileId === slot.resourceId);
    if (!room) throw new Error("Unknown simulator room");
    if (Date.parse(slot.startsAt) > Date.now()) sessions.push({
      startsAt: slot.startsAt, endsAt: slot.endsAt, bookingUrl: slot.bookingUrl,
      roomName: room.label, confirmedAt: confirmedAt.toISOString(),
    });
  }
  return sessions;
}
