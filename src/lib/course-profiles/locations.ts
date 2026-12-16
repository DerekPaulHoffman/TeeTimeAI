import { prisma } from "@/lib/prisma";
import { PUBLIC_COURSE_PROFILE_STATUSES } from "@/lib/course-profiles/service";

export const LOCATION_HUB_MINIMUM_COURSES = 5;

export const LOCATION_HUBS = {
  connecticut: {
    slug: "connecticut",
    path: "/locations/connecticut",
    name: "Connecticut",
    shortName: "Connecticut",
    stateCode: "CT",
    county: null,
    municipalities: null,
    description: "Get free email alerts when tee times open at public golf courses in Connecticut. Choose your courses and time window, then book directly on the course's official site.",
    considerations: [
      "Booking windows vary by operator, and resident or pass-holder access may open before general public inventory.",
      "Course-local Eastern Time controls release times and the tee times shown on official booking pages."
    ]
  },
  "connecticut/fairfield-county": {
    slug: "connecticut/fairfield-county",
    path: "/locations/connecticut/fairfield-county",
    name: "Fairfield County, Connecticut",
    shortName: "Fairfield County",
    stateCode: "CT",
    county: "Fairfield",
    municipalities: [
      "Bethel", "Bridgeport", "Brookfield", "Danbury", "Darien", "Easton",
      "Fairfield", "Greenwich", "Monroe", "New Canaan", "New Fairfield",
      "Newtown", "Norwalk", "Redding", "Ridgefield", "Shelton", "Sherman",
      "Stamford", "Stratford", "Trumbull", "Weston", "Westport", "Wilton"
    ],
    description: "Get free email alerts when tee times open at public golf courses across Fairfield County, from coastal municipal courses to inland daily-fee options.",
    considerations: [
      "Municipal courses may publish separate resident and non-resident access rules, so confirm the official policy before release day.",
      "Weekend and morning inventory can move quickly; alerts point to the official site, where availability remains first come, first served."
    ]
  },
  "connecticut/new-haven-county": {
    slug: "connecticut/new-haven-county",
    path: "/locations/connecticut/new-haven-county",
    name: "New Haven County, Connecticut",
    shortName: "New Haven County",
    stateCode: "CT",
    county: "New Haven",
    municipalities: [
      "Ansonia", "Beacon Falls", "Bethany", "Branford", "Cheshire", "Derby",
      "East Haven", "Guilford", "Hamden", "Madison", "Meriden", "Middlebury",
      "Milford", "Naugatuck", "New Haven", "North Branford", "North Haven",
      "Orange", "Oxford", "Prospect", "Seymour", "Southbury", "Wallingford",
      "Waterbury", "West Haven", "Wolcott", "Woodbridge"
    ],
    description: "Get free email alerts when tee times open at public golf courses across New Haven County, including municipal and independently operated courses.",
    considerations: [
      "Some operators release inventory on a fixed morning schedule while others use rolling booking windows.",
      "Tee Time Spot checks public booking pages only and never enters checkout or books on a golfer’s behalf."
    ]
  },
  arizona: {
    slug: "arizona",
    path: "/locations/arizona",
    name: "Arizona",
    shortName: "Arizona",
    stateCode: "AZ",
    county: null,
    municipalities: null,
    description: "Compare public golf courses in Arizona and get free tee time alerts for your group. Browse Phoenix and Scottsdale or find another Arizona city below.",
    considerations: [
      "If your trip includes both Phoenix and Scottsdale, rank courses in both cities on one alert. Allow for the drive from your hotel when choosing the earliest tee time.",
      "Check the official course calendar for overseeding and cart restrictions before choosing a fall date."
    ]
  },
  "arizona/phoenix": {
    slug: "arizona/phoenix",
    path: "/locations/arizona/phoenix",
    name: "Phoenix, Arizona",
    shortName: "Phoenix",
    stateCode: "AZ",
    county: null,
    municipalities: ["Phoenix"],
    description: "Find public tee times in Phoenix, from Encanto to Papago. Set a free email alert for cancellations and new openings that fit your group.",
    considerations: [
      "Encanto has separate nine-hole and eighteen-hole courses. Choose the layout you want before setting an alert.",
      "When comparing municipal courses, check whether the booking window and rate apply to visitors or require a local golf card."
    ]
  },
  "arizona/scottsdale": {
    slug: "arizona/scottsdale",
    path: "/locations/arizona/scottsdale",
    name: "Scottsdale, Arizona",
    shortName: "Scottsdale",
    stateCode: "AZ",
    county: null,
    municipalities: ["Scottsdale"],
    description: "Compare public golf options in Scottsdale, including Grayhawk and Troon North. Get free email alerts for tee times on your travel dates.",
    considerations: [
      "At multi-course clubs such as Troon North, check the course name on the booking page before choosing a time.",
      "For a late round in Scottsdale, compare the tee time with sunset and check how many holes the twilight rate covers."
    ]
  },
  massachusetts: {
    slug: "massachusetts",
    path: "/locations/massachusetts",
    name: "Massachusetts",
    shortName: "Massachusetts",
    stateCode: "MA",
    county: null,
    municipalities: null,
    description: "Find public golf tee times in Massachusetts, from the Berkshires to Cape Cod. Compare booking windows and set free email alerts for cancellations.",
    considerations: [
      "For a Cape Cod round, compare Dennis and Yarmouth courses first. If you’re staying west of the bridges, check Plymouth and Wareham before adding a drive across the canal.",
      "For spring and fall rounds, check the course’s opening dates and frost notices. An empty calendar can mean the course hasn’t opened for the season."
    ]
  },
  "massachusetts/hampden-county": {
    slug: "massachusetts/hampden-county",
    path: "/locations/massachusetts/hampden-county",
    name: "Hampden County, Massachusetts",
    shortName: "Hampden County",
    stateCode: "MA",
    county: "Hampden",
    municipalities: ["Agawam", "Feeding Hills", "Chicopee", "East Longmeadow", "Holyoke", "Monson", "Southwick", "Springfield"],
    description: "Compare public tee times around Springfield, Chicopee and Southwick. Get a free email when a Hampden County course has an opening for your group.",
    considerations: [
      "For a Springfield round, compare Franconia and Veterans Memorial. Check the course name on the booking page before you leave.",
      "Coming from northern Connecticut? Start with Southwick and Feeding Hills and add Springfield if you can make the drive for an early tee time."
    ]
  },
  "massachusetts/plymouth-county": {
    slug: "massachusetts/plymouth-county",
    path: "/locations/massachusetts/plymouth-county",
    name: "Plymouth County, Massachusetts",
    shortName: "Plymouth County",
    stateCode: "MA",
    county: "Plymouth",
    municipalities: ["Bridgewater", "East Bridgewater", "Marion", "Plymouth", "Rockland", "Scituate", "Wareham"],
    description: "Find public golf courses in Plymouth County from Scituate to Wareham. Track tee times near the South Shore or on the way to Cape Cod.",
    considerations: [
      "For a round near Plymouth, compare Southers Marsh and Waverly Oaks. For a start closer to the coast north of Plymouth, check Widow’s Walk in Scituate.",
      "If you’re heading to the Cape, choose a time you can reach in weekend traffic. Marion and Wareham offer options before the canal crossings."
    ]
  },
  "massachusetts/worcester-county": {
    slug: "massachusetts/worcester-county",
    path: "/locations/massachusetts/worcester-county",
    name: "Worcester County, Massachusetts",
    shortName: "Worcester County",
    stateCode: "MA",
    county: "Worcester",
    municipalities: ["Auburn", "Dudley", "Grafton", "Harvard", "Northborough", "Sturbridge", "Sutton", "Worcester"],
    description: "Compare public golf tee times in central Massachusetts. Choose Worcester County courses near Auburn, Grafton or Northborough and track new openings for free.",
    considerations: [
      "For a start south of Worcester, compare Pakachoag in Auburn with Blackstone National in Sutton. From the east, look at Grafton and Northborough.",
      "Before ranking a shorter course alongside a full round, check the layout and the number of holes offered for the time you want."
    ]
  }
} as const;

export type LocationHub = (typeof LOCATION_HUBS)[keyof typeof LOCATION_HUBS];

export function getLocationHub(segments: string[]) {
  return LOCATION_HUBS[segments.join("/") as keyof typeof LOCATION_HUBS] ?? null;
}

export function getChildLocationHubs(parent: LocationHub) {
  const childPrefix = `${parent.slug}/`;
  return Object.values(LOCATION_HUBS).filter((hub) => {
    if (!hub.slug.startsWith(childPrefix)) return false;
    return !hub.slug.slice(childPrefix.length).includes("/");
  });
}

export async function loadQualifiedLocationHub(hub: LocationHub) {
  const courses = await prisma.course.findMany({
    where: {
      stateCode: hub.stateCode,
      ...(hub.county
        ? {
            OR: [
              { county: hub.county },
              { city: { in: [...hub.municipalities] } }
            ]
          }
        : hub.municipalities ? { city: hub.municipalities[0] } : {}),
      isPublic: true,
      automationEligibility: "ALLOWED",
      profile: { status: { in: [...PUBLIC_COURSE_PROFILE_STATUSES] } }
    },
    orderBy: [{ city: "asc" }, { name: "asc" }],
    select: {
      id: true,
      name: true,
      city: true,
      stateCode: true,
      automationEligibility: true,
      bookingWindowDaysAhead: true,
      bookingReleaseTimeLocal: true,
      bookingWindowEvidenceUrl: true,
      bookingWindowCheckedAt: true,
      profile: { select: { canonicalSlug: true, accessSummary: true, profileVerifiedAt: true, updatedAt: true } }
    }
  });
  if (courses.length < LOCATION_HUB_MINIMUM_COURSES) return null;
  const verifiedDates = courses.map((course) => course.profile?.profileVerifiedAt).filter((date): date is Date => Boolean(date));
  const updatedDates = courses.map((course) => course.profile?.updatedAt).filter((date): date is Date => Boolean(date));
  return {
    hub,
    courses,
    lastVerifiedAt: verifiedDates.sort((left, right) => left.getTime() - right.getTime())[0] ?? null,
    lastModifiedAt: updatedDates.sort((left, right) => right.getTime() - left.getTime())[0] ?? null,
    knownBookingWindowCount: courses.filter((course) => course.bookingWindowDaysAhead !== null).length
  };
}
