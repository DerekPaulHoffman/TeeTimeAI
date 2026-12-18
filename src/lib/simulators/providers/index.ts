import { browserFamily } from "../browser-calendar";
import { fetchWixSimulators } from "./wix-simulators";
import { fetchDirectBayHours, fetchLightspeedRoom, fetchPlaceFull, fetchOneHourAppointments, fetchWooAppointments } from "./appointment-calendars";
import { fetchPublicRental } from "./public-rentals";
import { fetchGolfLounge18Availability } from "./golf-lounge-18";
import { fetchGolfBookAvailability } from "./golfbook";
import { fetchAcuitySimulatorAvailability } from "./acuity";
import { fetchYourGolfBookingAvailability } from "./your-golf-booking";
import { fetchUScheduleAvailability } from "./uschedule";
import { fetchTeeSheetAvailability } from "./teesheet";
import { fetchUpperHandAvailability } from "./upper-hand";
import { fetchAlbaSimulator, fetchGroupExSimulator, fetchTenForeSimulator } from "./public-bay-calendars";
import { fetchPracticeBay } from "./practice-bay";
import { fetchSquareBays } from "./square-bays";
import { fetchSesamiBays } from "./sesami-bays";
import { fetchBirrdiGrid, fetchBirrdiBay, fetchClubPool, fetchFiveIron, fetchPassFactory, fetchTeeItUpBays, fetchTenForeBays } from "./venue-calendars";
import { SimulatorAvailabilityError, type SimulatorAvailabilityInput } from "./types";

export type { SimulatorAvailabilityInput, SimulatorAvailabilityResult, SimulatorAvailabilitySlot, SimulatorProviderOffering } from "./types";
export { SimulatorAvailabilityError } from "./types";

export const RUNNABLE_SIMULATOR_PROVIDER_FAMILIES = [browserFamily, "PLACEFULL_SIMULATORS", "GODADDY_SIMULATORS", "WOO_SIMULATOR_HOUR",
  "BUP_DIRECT", "LIGHTSPEED_ROOM",
  "WHOOSH_SIMULATOR", "USCHEDULE_SIM_BOOKING", "BIRRDI_PUBLIC_GRID", "GOLF_LOUNGE_18", "GOLFBOOK", "ACUITY", "YOUR_GOLF_BOOKING", "USCHEDULE", "TEESHEET", "UPPER_HAND",
  "ALBA_PLAY", "TENFORE_ACTIVITIES", "GROUPEXPRO", "PGA_PRACTICE_BAY", "SESAMI_BAYS", "WIX_SIMULATORS",
  "FIVE_IRON", "CLUB_SIM_POOL", "TEEITUP_SIMULATOR", "TENFORE_BAYS", "PASSFACTORY", "SQUARE_BAYS", "BIRRDI_SINGLE_BAY"] as const;

export function fetchSimulatorAvailability(input: SimulatorAvailabilityInput, fetchImpl: typeof fetch = fetch) {
  if (input.offering.providerFamilyKey === "BUP_DIRECT") return fetchDirectBayHours(input, fetchImpl);
  if (input.offering.providerFamilyKey === "LIGHTSPEED_ROOM") return fetchLightspeedRoom(input, fetchImpl);
  if (input.offering.providerFamilyKey === "WIX_SIMULATORS") return fetchWixSimulators(input, fetchImpl);
  if (input.offering.providerFamilyKey === "PLACEFULL_SIMULATORS") return fetchPlaceFull(input, fetchImpl);
  if (input.offering.providerFamilyKey === "GODADDY_SIMULATORS") return fetchOneHourAppointments(input, fetchImpl);
  if (input.offering.providerFamilyKey === "WOO_SIMULATOR_HOUR") return fetchWooAppointments(input, fetchImpl);
  if (input.offering.providerFamilyKey === "WHOOSH_SIMULATOR" || input.offering.providerFamilyKey === "USCHEDULE_SIM_BOOKING") return fetchPublicRental(input, fetchImpl);
  if (input.offering.providerFamilyKey === "BIRRDI_PUBLIC_GRID") return fetchBirrdiGrid(input, fetchImpl);
  if (input.offering.providerFamilyKey === "SESAMI_BAYS") return fetchSesamiBays(input, fetchImpl);
  if (input.offering.providerFamilyKey === "BIRRDI_SINGLE_BAY") return fetchBirrdiBay(input, fetchImpl);
  if (input.offering.providerFamilyKey === "SQUARE_BAYS") return fetchSquareBays(input, fetchImpl);
  if (input.offering.providerFamilyKey === "FIVE_IRON") return fetchFiveIron(input, fetchImpl);
  if (input.offering.providerFamilyKey === "CLUB_SIM_POOL") return fetchClubPool(input, fetchImpl);
  if (input.offering.providerFamilyKey === "TEEITUP_SIMULATOR") return fetchTeeItUpBays(input, fetchImpl);
  if (input.offering.providerFamilyKey === "TENFORE_BAYS") return fetchTenForeBays(input, fetchImpl);
  if (input.offering.providerFamilyKey === "PASSFACTORY") return fetchPassFactory(input, fetchImpl);
  if (input.offering.providerFamilyKey === "PGA_PRACTICE_BAY") return fetchPracticeBay(input, fetchImpl);
  if (input.offering.providerFamilyKey === "ALBA_PLAY") return fetchAlbaSimulator(input, fetchImpl);
  if (input.offering.providerFamilyKey === "TENFORE_ACTIVITIES") return fetchTenForeSimulator(input, fetchImpl);
  if (input.offering.providerFamilyKey === "GROUPEXPRO") return fetchGroupExSimulator(input, fetchImpl);
  if (input.offering.providerFamilyKey === "TEESHEET") return fetchTeeSheetAvailability(input, fetchImpl);
  if (input.offering.providerFamilyKey === "UPPER_HAND") return fetchUpperHandAvailability(input, fetchImpl);
  if (input.offering.providerFamilyKey === "GOLF_LOUNGE_18") {
    return fetchGolfLounge18Availability(input, fetchImpl);
  }
  if (input.offering.providerFamilyKey === "GOLFBOOK") {
    return fetchGolfBookAvailability(input, fetchImpl);
  }
  if (input.offering.providerFamilyKey === "ACUITY") {
    return fetchAcuitySimulatorAvailability(input, fetchImpl);
  }
  if (input.offering.providerFamilyKey === "YOUR_GOLF_BOOKING") {
    return fetchYourGolfBookingAvailability(input, fetchImpl);
  }
  if (input.offering.providerFamilyKey === "USCHEDULE") {
    return fetchUScheduleAvailability(input, fetchImpl);
  }
  throw new SimulatorAvailabilityError("UNSUPPORTED_PROVIDER", "Public simulator availability support is still being verified for this booking source");
}
