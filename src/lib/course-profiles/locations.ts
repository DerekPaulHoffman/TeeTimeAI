import { cache } from "react";
import { prisma } from "@/lib/prisma";
import { PUBLIC_COURSE_PROFILE_STATUSES } from "@/lib/course-profiles/service";

export const LOCATION_HUB_MINIMUM_COURSES = 5;

export const LOCATION_HUBS = {
  california: {
    slug: "california",
    path: "/locations/california",
    name: "California",
    shortName: "California",
    // Use the same coverage check as the multi-state regions, even at exactly five courses.
    stateCode: null,
    stateCodes: ["CA"],
    county: null,
    municipalities: null,
    description: "Find California tee times in Anaheim, Long Beach, Fountain Valley, San Clemente and Elk Grove. Set a free alert for an opening that fits your group.",
    considerations: [
      "For an Orange County round, compare Anaheim Hills and Mile Square in Fountain Valley. If you’re closer to Long Beach, check El Dorado Park before widening your search.",
      "Playing near Sacramento? Start with Emerald Lakes in Elk Grove. Keep Southern California courses on a separate alert for that part of your trip."
    ]
  },
  "colorado-and-new-mexico": {
    slug: "colorado-and-new-mexico",
    path: "/locations/colorado-and-new-mexico",
    name: "Colorado and New Mexico",
    shortName: "Colorado and New Mexico",
    stateCode: null,
    stateCodes: ["CO", "NM"],
    county: null,
    municipalities: null,
    description: "Compare public golf in Westminster, Albuquerque and Santa Ana Pueblo. Find official booking links and get free tee time alerts at supported courses.",
    considerations: [
      "The University of New Mexico has separate listings for the North and Championship courses. Check the course name on the tee sheet before you choose a start.",
      "For a Colorado round, look for Walnut Creek Golf Preserve in Westminster. If your trip also includes Albuquerque, set a separate window for the day you’ll be there."
    ]
  },
  "new-england": {
    slug: "new-england",
    path: "/locations/new-england",
    name: "New England",
    shortName: "New England",
    stateCode: null,
    stateCodes: ["ME", "NH", "RI", "VT"],
    county: null,
    municipalities: null,
    description: "Compare tee times in Maine, New Hampshire, Vermont and Rhode Island. Browse Connecticut and Massachusetts by area and set free alerts for public golf.",
    considerations: [
      "Near Portland, Maine, compare Sunset Ridge in Westbrook with Willowdale in Scarborough. For an early start farther north, check the drive to Val Halla or Toddy Brook.",
      "Around Providence, look at Met Links in East Providence and the course guides for Lincoln and Coventry. Check opening dates before planning a spring round."
    ]
  },
  dakotas: {
    slug: "dakotas",
    path: "/locations/dakotas",
    name: "the Dakotas",
    shortName: "Dakotas",
    stateCode: null,
    stateCodes: ["ND", "SD"],
    county: null,
    municipalities: null,
    description: "Find public golf tee times in Fargo, North Dakota and Rapid City, South Dakota. Compare local courses and get a free email when a spot opens.",
    considerations: [
      "For a shorter round in Fargo, start with El Zagal Par 3. Compare Osgood, Prairiewood and Rose Creek if your group has more time.",
      "In Rapid City, compare Hart Ranch, Meadowbrook and Rapid City Executive. Check the local time on the course calendar if you’re traveling from Fargo."
    ]
  },
  midwest: {
    slug: "midwest",
    path: "/locations/midwest",
    name: "the Midwest",
    shortName: "Midwest",
    stateCode: null,
    stateCodes: ["IA", "IL", "MI", "WI"],
    county: null,
    municipalities: null,
    description: "Explore public golf in Illinois, Iowa, Michigan and Wisconsin. Compare Madison tee times, find official course links and set free email alerts.",
    considerations: [
      "In Madison, Wisconsin, compare Odana Hills and The Glen for the same morning. If you’re playing in Madison, Illinois, look for Gateway National instead.",
      "For a round on the Illinois side of the St. Louis area, compare the drive to Arlington Greens in Granite City with Columbia Bridges in Columbia."
    ]
  },
  "central-us": {
    slug: "central-us",
    path: "/locations/central-us",
    name: "the Central U.S.",
    shortName: "Central U.S.",
    stateCode: null,
    stateCodes: ["KS", "MO", "OK", "TN"],
    county: null,
    municipalities: null,
    description: "Find public tee times in Kansas City, Wichita, Oklahoma City and Nashville. Compare courses across the Kansas and Missouri state line and set free alerts.",
    considerations: [
      "Playing in Kansas City? Painted Hills is in Kansas. Swope Memorial and Heart of America are in Missouri. Check the drive from your starting point before ranking them together.",
      "For a Nashville round, compare McCabe with the Two Rivers guide. Check each course’s booking instructions before deciding which tee sheet to watch."
    ]
  },
  "mid-atlantic": {
    slug: "mid-atlantic",
    path: "/locations/mid-atlantic",
    name: "the Mid-Atlantic",
    shortName: "Mid-Atlantic",
    stateCode: null,
    stateCodes: ["DC", "MD", "NJ", "PA"],
    county: null,
    municipalities: null,
    description: "Compare public golf courses in Baltimore, Washington, DC, New Jersey and Pennsylvania. Find official booking links and set free tee time alerts where available.",
    considerations: [
      "In Baltimore, compare Forest Park, Clifton Park and Mount Pleasant for the same morning. Check the drive to each before choosing your earliest start.",
      "Playing near Philadelphia? Check which side of the Delaware River the course is on before adding a New Jersey option to your list."
    ]
  },
  "virginia-and-the-carolinas": {
    slug: "virginia-and-the-carolinas",
    path: "/locations/virginia-and-the-carolinas",
    name: "Virginia and the Carolinas",
    shortName: "Virginia and the Carolinas",
    stateCode: null,
    stateCodes: ["VA", "NC", "SC"],
    county: null,
    municipalities: null,
    description: "Find public golf near Richmond, Raleigh and Charleston. Compare course guides, official booking options and free alerts for your travel dates.",
    considerations: [
      "For a Charleston trip, compare the drive to Shadowmoss, Mount Pleasant and Isle of Palms. Leave time for the bridge crossing if you are staying downtown.",
      "In the Raleigh area, check the starting location for courses in Raleigh, Apex and Clayton before setting an early tee time."
    ]
  },
  "pacific-northwest": {
    slug: "pacific-northwest",
    path: "/locations/pacific-northwest",
    name: "the Pacific Northwest",
    shortName: "Pacific Northwest",
    stateCode: null,
    stateCodes: ["OR", "WA", "ID"],
    county: null,
    municipalities: null,
    description: "Explore public golf in Oregon, Washington and Idaho. Find course guides, official booking pages and free alerts for tee times that fit your trip.",
    considerations: [
      "In the Willamette Valley, check the drive to Woodburn before choosing an early start at OGA Golf Course.",
      "Spokane and Boise use different time zones. Check each course’s local start time if you are planning rounds in both cities."
    ]
  },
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
  },
  "connecticut/hartford-county": {
    slug: "connecticut/hartford-county",
    path: "/locations/connecticut/hartford-county",
    name: "Hartford County, Connecticut",
    shortName: "Hartford County",
    stateCode: "CT",
    county: "Hartford",
    municipalities: ["Avon", "Berlin", "Bloomfield", "Bristol", "Burlington", "Canton", "East Granby", "East Hartford", "East Windsor", "Enfield", "Farmington", "Glastonbury", "Granby", "Hartford", "Hartland", "Manchester", "Marlborough", "New Britain", "Newington", "Plainville", "Rocky Hill", "Simsbury", "Southington", "South Windsor", "Suffield", "West Hartford", "Wethersfield", "Windsor", "Windsor Locks"],
    description: "Compare public golf tee times around Hartford, Windsor and Berlin. Set free alerts for openings that fit your drive and group size.",
    considerations: [
      "For a round near Hartford, compare the Hartford and East Hartford listings. If you’re driving south, check Berlin before widening your search north to Windsor.",
      "Check the public rate and release time before relying on a municipal calendar. A resident or pass holder may see different times."
    ]
  },
  "florida": {
    slug: "florida",
    path: "/locations/florida",
    name: "Florida",
    shortName: "Florida",
    stateCode: "FL",
    county: null,
    municipalities: null,
    description: "Find public tee times in Florida, from Jacksonville to Miami Beach. Compare Orlando and Palm City courses and get free alerts for openings on your travel dates.",
    considerations: [
      "Staying near Orlando? Compare Dubsdread, Rio Pinar and Ventura before widening your search to Winter Park. Check the drive from your hotel for the earliest start you select.",
      "For a Treasure Coast round, compare Hammock Creek and Martin Downs in Palm City. Check whether your rate includes a cart and whether the course lists maintenance dates."
    ]
  },
  "new-york": {
    slug: "new-york",
    path: "/locations/new-york",
    name: "New York",
    shortName: "New York",
    stateCode: "NY",
    county: null,
    municipalities: null,
    description: "Find New York public golf tee times in the city, the Hudson Valley and around Rochester. Compare courses and get free email alerts when a spot opens.",
    considerations: [
      "For a New York City round, compare Dyker Beach in Brooklyn with Forest Park in Queens. Check which entrance to use and allow time to reach the first tee.",
      "Around Rochester, compare Durand Eastman and Genesee Valley. For a shorter round, check the course layout and the number of holes included in the posted rate."
    ]
  },
  "ohio": {
    slug: "ohio",
    path: "/locations/ohio",
    name: "Ohio",
    shortName: "Ohio",
    stateCode: "OH",
    county: null,
    municipalities: null,
    description: "Compare public tee times in Columbus and Cincinnati. Get free email alerts when an Ohio golf course has room for your group.",
    considerations: [
      "Near Columbus, start with Raymond Memorial, Champions and Wilson Road. Check the layout before choosing a shorter round or a full morning of golf.",
      "If you’re staying outside Columbus, compare the drive to Galloway or Pickerington before adding those courses to the same time window."
    ]
  },
  "ohio/cincinnati": {
    slug: "ohio/cincinnati",
    path: "/locations/ohio/cincinnati",
    name: "Cincinnati, Ohio",
    shortName: "Cincinnati",
    stateCode: "OH",
    county: null,
    municipalities: ["Cincinnati"],
    description: "Find Cincinnati public golf tee times at courses including Avon Fields, California and Reeves. Watch for new openings and cancellations for free.",
    considerations: [
      "For an east-side start, compare California and Reeves. If you’re closer to the west side, check Neumann before setting an early morning alert.",
      "For a short outing, look at Woodland and confirm the round length on the booking page. Use a separate alert if you’d play a longer course only on another day."
    ]
  },
  "georgia": {
    slug: "georgia",
    path: "/locations/georgia",
    name: "Georgia",
    shortName: "Georgia",
    stateCode: "GA",
    county: null,
    municipalities: null,
    description: "Compare public golf tee times in Atlanta and Savannah. Rank Georgia courses and get a free email when your group can play.",
    considerations: [
      "For a shorter Atlanta outing, compare Candler Park and Cupp Links. Check the layout and the number of holes on offer before comparing prices.",
      "Near Savannah, compare Bacon Park and Mary Calder. If you’re considering Hunter, confirm visitor access and arrival requirements before choosing a start time."
    ]
  },
  "kentucky": {
    slug: "kentucky",
    path: "/locations/kentucky",
    name: "Kentucky",
    shortName: "Kentucky",
    stateCode: "KY",
    county: null,
    municipalities: null,
    description: "Find public tee times around Lexington and Richmond, Kentucky. Compare courses and get free alerts for openings that fit your schedule.",
    considerations: [
      "For a Lexington round, compare Kearney Hill, Lakeside and Tates Creek. Check which rate applies to your group and whether a cart is included.",
      "If you’re heading toward Richmond, check Gibson Bay separately. Set a later start if you’ll need more driving time from Lexington."
    ]
  }
} as const;

export type LocationHub = (typeof LOCATION_HUBS)[keyof typeof LOCATION_HUBS];

function includesState(hub: LocationHub, state: string | null) {
  return hub.stateCode === null ? hub.stateCodes.some(code => code === state) : hub.stateCode === state;
}

export async function getCourseRegion(state: string | null) {
  const region = Object.values(LOCATION_HUBS).find(hub => !hub.slug.includes("/") && includesState(hub, state));
  if (region?.stateCode === null) {
    // Smaller markets may dip below the publishing threshold as alert coverage changes.
    const supported = await prisma.course.count({
      where: {
        stateCode: { in: [...region.stateCodes] },
        isPublic: true,
        automationEligibility: "ALLOWED",
        profile: { status: { in: [...PUBLIC_COURSE_PROFILE_STATUSES] } }
      }
    });
    if (supported < LOCATION_HUB_MINIMUM_COURSES) return undefined;
  }
  return region;
}

export function matchesLocation(hub: LocationHub, course: {
  stateCode: string | null;
  city: string | null;
  county: string | null;
}) {
  if (!includesState(hub, course.stateCode)) return false;
  if (!hub.municipalities) return true;
  return (hub.county !== null && course.county === hub.county)
    || hub.municipalities.some(city => course.city === city);
}

export function getLocationHub(segments: string[]) {
  const slug = segments.join("/");
  return Object.hasOwn(LOCATION_HUBS, slug) ? LOCATION_HUBS[slug as keyof typeof LOCATION_HUBS] : null;
}

export function getChildLocationHubs(parent: LocationHub) {
  // Keep the existing state URLs and lists intact instead of duplicating their courses.
  if (parent.slug === "new-england") return [LOCATION_HUBS.connecticut, LOCATION_HUBS.massachusetts];
  const childPrefix = `${parent.slug}/`;
  return Object.values(LOCATION_HUBS).filter((hub) => {
    if (!hub.slug.startsWith(childPrefix)) return false;
    return !hub.slug.slice(childPrefix.length).includes("/");
  });
}

function locationCourseFilter(hub: LocationHub) {
  return {
    stateCode: hub.stateCode ?? { in: [...hub.stateCodes] },
    ...(hub.county
      ? { OR: [{ county: hub.county }, { city: { in: [...hub.municipalities] } }] }
      : hub.municipalities ? { city: hub.municipalities[0] } : {}),
    isPublic: true,
    // Only top-level regions include a separate directory of direct-only guides.
    ...(hub.municipalities ? { automationEligibility: "ALLOWED" as const } : {}),
    profile: { status: { in: [...PUBLIC_COURSE_PROFILE_STATUSES] } }
  };
}

export async function getCourseLocalGuide(course: Parameters<typeof matchesLocation>[1] & {
  automationEligibility: string;
}) {
  if (course.automationEligibility !== "ALLOWED") return;
  const local = Object.values(LOCATION_HUBS).find(hub => hub.municipalities && matchesLocation(hub, course));
  if (!local) return;
  // Use the listing's exact eligibility rules without fetching the entire guide on a course page.
  const count = await prisma.course.count({ where: locationCourseFilter(local) });
  return count >= LOCATION_HUB_MINIMUM_COURSES ? local : undefined;
}

export const loadQualifiedLocationHub = cache(async (hub: LocationHub) => {
  const profiles = await prisma.course.findMany({
    where: locationCourseFilter(hub),
    orderBy: [{ stateCode: "asc" }, { city: "asc" }, { name: "asc" }],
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
  const courses = hub.municipalities ? profiles : profiles.filter(course => course.automationEligibility === "ALLOWED");
  if (courses.length < LOCATION_HUB_MINIMUM_COURSES) return null;
  const guides = hub.municipalities ? [] : profiles.filter(course => course.automationEligibility !== "ALLOWED");
  const verifiedDates = courses.map((course) => course.profile?.profileVerifiedAt).filter((date): date is Date => Boolean(date));
  const updatedDates = profiles.map((course) => course.profile?.updatedAt).filter((date): date is Date => Boolean(date));
  return {
    hub,
    courses,
    guides,
    lastVerifiedAt: verifiedDates.sort((left, right) => left.getTime() - right.getTime())[0] ?? null,
    lastModifiedAt: updatedDates.sort((left, right) => right.getTime() - left.getTime())[0] ?? null,
    knownBookingWindowCount: courses.filter((course) => course.bookingWindowDaysAhead !== null).length
  };
});
