// These public planning notes never set monitoring eligibility or scheduling.
const reviewDate = "2026-12-23";

type RoundTip = {
  reviewedOn?: string;
  guideOnly?: boolean;
  publicWindow?: { days: number; source: string };
  followUp?: { question: string; answer: string; source: string };
  title: string;
  description: string;
  question: string;
  answer: string;
  source: string;
};

const tips = new Map<string, RoundTip>([
  ["waverly-oaks-golf-club-plymouth-ma", {
    reviewedOn: reviewDate,
    title: "Waverly Oaks Tee Times in Plymouth, MA",
    description: "Check Waverly Oaks tee times for your foursome, set a free alert, or find the club’s separate advance booking option for eight or more golfers.",
    question: "Should I use advance tee times for a foursome at Waverly Oaks?",
    answer: "Use the regular tee sheet for a foursome. Waverly Oaks offers a separate advance request for eight or more golfers. If you’re organizing two groups, check the club’s prepayment terms before choosing a date.",
    source: "https://www.waverlyoaksgc.com/golf/advance-tee-times"
  }],
  ["carl-dickman-par-3-golf-course-fairfield-ct", {
    reviewedOn: reviewDate,
    title: "Carl Dickman Par 3 Tee Times in Fairfield, CT",
    description: "Plan a round at Fairfield’s Carl Dickman Par 3. Check group limits and cart availability, open the official tee sheet or get a free alert.",
    question: "Can someone walk along with our foursome at Carl Dickman?",
    answer: "The course counts everyone on the course toward the four-person limit, including nonplayers. Everyone pays a green fee. If someone needs a riding cart, call ahead. A tee time does not guarantee a cart.",
    source: "https://hsrgolf.com/carl-dickman-par-3/"
  }],
  ["pomperaug-golf-course-southbury-ct", {
    reviewedOn: reviewDate,
    title: "Pomperaug Golf Club Tee Times in Southbury, CT",
    description: "Compare tees for nine holes at Pomperaug in Southbury. Check the official calendar or set an email alert for a time that fits your group.",
    question: "Which tees should I play for my first nine at Pomperaug?",
    answer: "Pomperaug offers red, yellow, white and blue tees. The course brings water into play on all nine holes. Compare the carries on the scorecard and choose a set that lets you clear them with a club you hit reliably.",
    source: "https://www.pomperauggolfct.com/"
  }],
  ["timberlin-golf-course-berlin-ct", {
    reviewedOn: reviewDate,
    title: "Timberlin Golf Course Tee Times in Berlin, CT",
    description: "Compare resident and visitor rates at Timberlin, plan for cart fees and set a free email alert for a tee time in Berlin, Connecticut.",
    question: "Which Timberlin rate should our group use?",
    answer: "Start with the Berlin resident or nonresident rate for each golfer. Use the weekend column for holidays, then choose nine or 18 holes. Add the riding cart charge unless your rate specifically includes it.",
    source: "https://www.timberlingolf.com/course/rates"
  }],
  ["copper-hill-golf-club-east-granby-ct", {
    reviewedOn: reviewDate,
    title: "Copper Hill Golf Tee Times in East Granby, CT",
    description: "Compare Saturday tee times for nine holes at Copper Hill in East Granby. Check walking and riding rates or get a free alert for an opening.",
    question: "Why can two Saturday tee times at Copper Hill have different prices?",
    answer: "Copper Hill separates weekend nine-hole rates by start time. If you can play around lunchtime, compare the times on either side of 1 p.m. Use the same walking or riding option for both prices.",
    source: "https://copperhillgolf.com/rates/"
  }],
  ["shennecossett-golf-course-groton-ct", {
    reviewedOn: reviewDate,
    guideOnly: true,
    title: "Shennecossett Golf Course Guide in Groton, CT",
    description: "Find Shennecossett’s official tee sheet, course map and scorecard. Plan for the shoreline holes in Groton and check availability directly with the course.",
    question: "How can I preview the shoreline holes at Shennecossett?",
    answer: "Open the course map to see where the routing meets the Thames River and Long Island Sound. Use the scorecard alongside the map to compare tee distances, especially if the wind is coming off the water.",
    source: "https://www.shennygolf.com/course-information"
  }],
  ["lyman-orchards-golf-club-middlefield-ct", {
    reviewedOn: reviewDate,
    title: "Lyman Orchards Tee Times in Middlefield, CT",
    description: "Choose between Jones, Player and Apple Nine at Lyman Orchards. Check which course your tee time is for and set an email alert for an opening.",
    question: "Which Lyman Orchards course should I look for on the tee sheet?",
    answer: "Look for Jones or Player for an 18-hole round. Apple Nine is the shorter course at the Golf Center. Check the course name on the booking page before sharing a meeting point with your group.",
    source: "https://lymangolf.com/"
  }],
  ["pequabuck-golf-club-terryville-ct", {
    reviewedOn: reviewDate,
    guideOnly: true,
    title: "Pequabuck Golf Club Guide in Terryville, CT",
    description: "Check Pequabuck’s walking and riding rates in Terryville. Find out which cart price applies to your group and contact the club directly for tee times.",
    question: "Which cart rate applies if I’m visiting Pequabuck without a member?",
    answer: "For a Monday through Thursday round, the club lists different 18-hole cart prices for guests playing with a member and golfers playing without one. Use the latter for an all-visitor group, or compare it with the walking price.",
    source: "https://pequabuckgolf.com/rates/"
  }],
  ["agawam-municipal-golf-course-feeding-hills-ma", {
    reviewedOn: reviewDate,
    title: "Agawam Municipal Tee Times in Feeding Hills, MA",
    description: "Plan a round at Agawam Municipal near Springfield. Compare four sets of tees, check the official tee sheet or get a free alert when a time opens.",
    question: "Can a mixed group play different distances at Agawam Municipal?",
    answer: "The par-71 course in Feeding Hills has four sets of tees. Compare the scorecard yardages with the distances each person usually plays. Agree on the tees before the first hole so each golfer can use the right scorecard row.",
    source: "https://www.agawamgolfcourse.com/course/"
  }],
  ["wintonbury-hills-golf-course-bloomfield-ct", {
    reviewedOn: reviewDate,
    publicWindow: { days: 7, source: "https://www.wintonburyhillsgolf.com/wintonbury-hills-faqs/" },
    title: "Wintonbury Hills Tee Times in Bloomfield, CT",
    description: "Check Wintonbury Hills’ public booking window, plan for rental clubs in Bloomfield and get a free email alert if a tee time opens.",
    question: "Can I get left-handed rental clubs at Wintonbury Hills?",
    answer: "The golf shop has left- and right-handed sets in limited supply. Call the shop before settling on a start time to confirm the set you need. Allow time to pick it up before you head to the first tee.",
    source: "https://www.wintonburyhillsgolf.com/wintonbury-hills-faqs/"
  }],
  ["tates-creek-golf-course-lexington-ky", {
    reviewedOn: reviewDate,
    title: "Tates Creek Golf Course Tee Times in Lexington, KY",
    description: "Playing Tates Creek as a single or pair? Check Lexington’s pairing policy, find the city tee sheet and get an email alert for a matching opening.",
    question: "Will a twosome have its own tee time at Tates Creek?",
    answer: "Lexington pairs golfers who book the same start time. A twosome may play with another pair. Choose the actual number of players in your group and confirm the time on the city’s booking page, by phone or in person.",
    source: "https://www.lexingtonky.gov/playing/athletics-sports/golf/tates-creek-golf-course"
  }],
  ["ridder-farm-golf-course-east-bridgewater-ma", {
    reviewedOn: reviewDate,
    title: "Ridder Farm Tee Times in East Bridgewater, MA",
    description: "Planning nine holes at Ridder Farm? Check weekend morning restrictions and arrival times, browse official tee times or set a free email alert.",
    question: "Can I reserve nine holes on a weekend morning at Ridder Farm?",
    answer: "Before noon on Saturdays, Sundays and holidays, Ridder Farm takes reservations for 18 holes only. For nine, check the options from noon onward. The course asks golfers to check in 15 minutes before their start.",
    source: "https://www.ridderfarm.com/course-information"
  }],
  ["widow-s-walk-golf-course-scituate-ma", {
    reviewedOn: reviewDate,
    followUp: {
      question: "When can a junior get the weekend rate at Widow’s Walk?",
      answer: "The club lists weekend and holiday junior pricing for golfers 17 and under after 1 p.m. with club approval or a golfing adult. Check the afternoon options if you’re taking a junior out for nine.",
      source: "https://widowswalkgolf.com/rates/"
    },
    title: "Widow’s Walk Tee Times in Scituate, MA",
    description: "Compare nine and 18 holes at Widow’s Walk in Scituate. Check cart fees and get a free alert when a tee time fits your group.",
    question: "How do I compare nine and 18 holes at Widow’s Walk?",
    answer: "Start with the rate for your day of play. Widow’s Walk lists nine and 18 holes separately, with different cart fees for each. If you only have an afternoon free, check that the time you pick offers nine holes before you book.",
    source: "https://widowswalkgolf.com/rates/"
  }],
  ["the-bay-pointe-club-buzzards-bay-ma", {
    reviewedOn: reviewDate,
    followUp: {
      question: "How much shorter is Bay Pointe from the white tees?",
      answer: "The club lists 5,720 yards from the whites and 6,201 from the blues. Both play to par 70. Moving up takes 481 yards off the round without changing par.",
      source: "https://www.baypointeclub.com/the-course/"
    },
    title: "Bay Pointe Club Tee Times in Buzzards Bay, MA",
    description: "Planning to walk The Bay Pointe Club? Preview the opening holes, check the official booking page and get free email alerts for tee times in Buzzards Bay.",
    question: "What should I know before walking Bay Pointe?",
    answer: "The first and second holes cover the hilliest ground on this 18-hole course, then the terrain eases. If a cart matters to your group, check whether the rate includes one before choosing a time.",
    source: "https://www.baypointeclub.com/"
  }],
  ["kings-way-golf-course-yarmouth-port-ma", {
    reviewedOn: reviewDate,
    publicWindow: { days: 8, source: "https://www.kingswaygc.com/course-rates/" },
    followUp: {
      question: "Can I wait until I arrive to pay the green fee at Kings Way?",
      answer: "Kings Way lists green fees as prepaid. Confirm your player count and check whether you picked nine or 18 holes before completing the reservation on the club’s site.",
      source: "https://www.kingswaygc.com/course-rates/"
    },
    title: "Kings Way Golf Club Tee Times in Yarmouth Port",
    description: "Play a par-60 round on Cape Cod. Check club rentals and the official Kings Way tee sheet, or set a free alert for your group.",
    question: "Can I play 18 holes at Kings Way without bringing clubs to Cape Cod?",
    answer: "Yes. Kings Way offers rental sets for visitors. Call the golf shop ahead to confirm the set you need for your start time. The par-60 layout gives you a full 18 holes even though the course is shorter than a typical par-72 round.",
    source: "https://www.kingswaygc.com/"
  }],
  ["quaboag-valley-golf-course-monson-ma", {
    reviewedOn: reviewDate,
    followUp: {
      question: "Can our group meet for lunch after nine holes at Quaboag?",
      answer: "The clubhouse serves lunch, so you can meet there after the ninth hole without driving into town. For a late start, check kitchen hours with the club before planning a meal after your round.",
      source: "https://quaboag-countryclub.com/"
    },
    title: "Quaboag Country Club Tee Times in Monson, MA",
    description: "Find the nine-hole course on Route 32 in Monson. Check Quaboag Valley’s official booking link or get free email alerts for openings.",
    question: "Why does the booking page say Quaboag Country Club?",
    answer: "The club uses that name for the nine-hole course on Route 32 in Monson. If you want to play twice around, ask the golf shop how to arrange the second nine before you commit to a start time.",
    source: "https://quaboag-countryclub.com/"
  }],
  ["chicopee-country-club-chicopee-ma", {
    title: "Chicopee Country Club Tee Times & Public Access",
    description: "Chicopee’s municipal course welcomes public play. Plan a range warm-up, find the official tee sheet and set a free alert for your preferred time.",
    question: "Do I need a membership to play Chicopee Country Club?",
    answer: "No. The City of Chicopee offers public play on its 18-hole, par-71 course. Reserve online or call the pro shop. If you plan to hit balls at the driving range first, allow extra time between arrival and your tee time.",
    source: "https://www.chicopeema.gov/306/Golf-Course"
  }],
  ["waubeeka-williamstown-ma", {
    title: "Waubeeka Golf Links Tee Times in Williamstown, MA",
    description: "Planning a golf trip to the Berkshires? Check Waubeeka’s season dates and rates for nine or 18 holes, then set a free alert for your playing date.",
    question: "How do I price a holiday round at Waubeeka?",
    answer: "First confirm the course is open for the season. Waubeeka applies weekend rates on holidays, even if they fall on a weekday. Compare the nine-hole and 18-hole green fees, then check cart charges separately.",
    source: "https://waubeeka.com/rates/"
  }],
  ["the-snake-golf-course-scottsdale-az", {
    title: "The Snake Golf Course in Scottsdale | 12-Hole Tee Times",
    description: "Play The Snake at Scottsdale Country Club. See what’s in the 12-hole loop, open the official tee sheet or get a free alert when a time opens.",
    question: "Is The Snake at Scottsdale Country Club a par-3 course?",
    answer: "The 12-hole loop includes nine par 3s, two consecutive par 4s and a 40-yard putting hole. Bring a longer club for the par 4s. When you open the club’s tee sheet, look for The Snake to make sure you choose the short course.",
    source: "https://scottsdaleccgolf.com/the-snake-course/"
  }]
]);

export function getRoundTip(slug: string) {
  return tips.get(slug);
}

export function getCoursePreview(slug: string, supported: boolean) {
  const tip = tips.get(slug);
  return tip && Boolean(tip.guideOnly) === !supported ? tip : undefined;
}

export function coursePageModifiedAt(slug: string, profileUpdatedAt: Date) {
  const reviewed = tips.get(slug)?.reviewedOn;
  return reviewed && Date.parse(reviewed) > profileUpdatedAt.getTime() ? new Date(reviewed) : profileUpdatedAt;
}

// Use a newer published public rule in the guide. Never carry a release time
// from a different window over to it, or override newer course evidence.
export function getPublishedWindow(slug: string, checked: Date | null, observed: Date | null) {
  const tip = tips.get(slug);
  if (!tip?.publicWindow || !tip.reviewedOn) return;
  const reviewed = new Date(tip.reviewedOn);
  if ((checked && checked >= reviewed) || (observed && observed >= reviewed)) return;
  return { ...tip.publicWindow, reviewed };
}
