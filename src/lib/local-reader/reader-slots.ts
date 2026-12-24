import type { TeeTimeSlot } from "@/lib/tee-times/matching";
import type { LocalReaderResult } from "./contracts";

export function buildLocalReaderSlots(
  courseId: string,
  result: LocalReaderResult,
): TeeTimeSlot[] {
  return result.slots.map((slot) => {
    const holes = slot.holes.includes(18) ? 18 : slot.holes[0];
    return {
      sourceId: `local-${result.courseKey}-${slot.startsAtLocal}`,
      courseId,
      startsAt: slot.startsAtLocal,
      availableSpots: slot.availableSpots,
      bookingUrl: result.pageUrl,
      ...(slot.priceCents === null ? {} : { priceCents: slot.priceCents }),
      ...(slot.holes.length ? {holes,bookableHoleCounts:slot.holes} : {}),
    };
  });
}
