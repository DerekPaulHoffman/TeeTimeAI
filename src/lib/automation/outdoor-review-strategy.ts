import {directoryFor} from "../local-reader/outdoor-directory";
import {driverSignIn} from "./outdoor-calendar-verification";
import {countyPortal,publicPlayGuide,publicPlayGuideStrategy} from "./outdoor-followup";
import {placeLookupStrategy,type OutdoorPlaceIdentity} from "./outdoor-place-identity";
import {readerCandidate,type Attempt} from "./outdoor-recovery";

// Preserve existing retry keys across reader upgrades. The manifest gates
// the running reader separately. Change only the affected strategy suffix
// here or in openingCheckFingerprint when a new read is useful.
export const calendarVersion="1.13.48";
export const calendarBuild=calendarVersion+"-calendar-v3";
const directoryVersion="1.13.49", cpsVersion="1.13.50";
const storedCpsVersion=cpsVersion+"-stored-calendar-v6";

type Venue=OutdoorPlaceIdentity & {
  website:string|null; updatedAt:Date; family:string; detectedBookingUrl:string|null;
  club:string|null; outdoor:string|null; identityReview:boolean;
};

export function outdoorReviewStrategy(c:Venue,prior:Attempt|undefined,noteefy:boolean) {
  if(c.club)return "public-club-calendar-v2";
  if(c.outdoor)return "tenfore-outdoor-reopening-v1";
  if(noteefy)return "noteefy-public-header-v2";
  if(c.family==="WEBTRAC" && readerCandidate(c))return "webtrac-nonmember-v3";
  if(c.identityReview && !c.website)return placeLookupStrategy(c,calendarVersion+"-identity-v1",prior);
  if(publicPlayGuide(c))return publicPlayGuideStrategy;
  const directory=directoryFor(c);
  if(directory==="omaha")return directoryVersion+"-city-v5";
  if(countyPortal(c))return directoryVersion+"-county-v5";
  if(directory)return directoryVersion+"-calendar-v3";
  const outcome=prior?.outcome??"";
  if(outcome==="SIGN_IN_LINK")return calendarVersion+"-public-details-rates-v6";
  if(outcome==="NEEDS_RENDERED_REVIEW" && driverSignIn.test(c.detectedBookingUrl??""))
    return calendarVersion+"-public-details-v4";
  if(outcome==="CHECK_NEW_BOOKING_LINK" && driverSignIn.test(c.detectedBookingUrl??""))
    return calendarVersion+"-retired-login-v1";
  if(outcome==="PHONE")return calendarVersion+"-tee-instructions-v2";
  if(c.family==="CPS") {
    // Retry a missed link once. Keep this version after the retry, even
    // when it produces a new signed barrier with its own deadline.
    if(readerCandidate(c) && (outcome==="CHECK_NEW_BOOKING_LINK" ||
        prior?.fingerprint.includes(JSON.stringify(storedCpsVersion))))return storedCpsVersion;
    return cpsVersion+"-calendar-v5";
  }
  if(!c.identityReview)return;
  if(["PRIVATE_CLUB_NOTICE","PRACTICE_FACILITY"].includes(outcome))return calendarVersion+"-identity-public-v3";
  if(["RESIDENT_ASSOCIATION","PACKAGE_DIRECTORY"].includes(outcome))return calendarVersion+"-identity-rates-v2";
  if(["LISTING_MISMATCH","NO_VERIFIED_CALENDAR","VERIFY_PUBLIC_ACCESS",
    "VERIFY_PLAYABLE_COURSE","COURSE_WITHOUT_VERIFIED_CALENDAR"].includes(outcome))return calendarVersion+"-identity-v1";
}
