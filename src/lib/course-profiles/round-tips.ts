// Editorial planning tips only. Access, alert availability and booking rules come from the live profile.
type RoundTip = {
  title: string;
  description: string;
  question: string;
  answer: string;
  source: string;
};

const tips = new Map<string, RoundTip>([
  ["widow-s-walk-golf-course-scituate-ma", {
    title: "Widow’s Walk Tee Times in Scituate, MA",
    description: "Compare nine and 18 holes at Widow’s Walk in Scituate. Check cart fees and get a free alert when a tee time fits your group.",
    question: "How do I compare nine and 18 holes at Widow’s Walk?",
    answer: "Start with the rate for your day of play. Widow’s Walk lists nine and 18 holes separately, with different cart fees for each. If you only have an afternoon free, check that the time you pick offers nine holes before you book.",
    source: "https://widowswalkgolf.com/rates/"
  }],
  ["the-bay-pointe-club-buzzards-bay-ma", {
    title: "Bay Pointe Club Tee Times in Buzzards Bay, MA",
    description: "Planning to walk The Bay Pointe Club? Preview the opening holes, check the official booking page and get free email alerts for tee times in Buzzards Bay.",
    question: "What should I know before walking Bay Pointe?",
    answer: "The first and second holes cover the hilliest ground on this 18-hole course, then the terrain eases. If a cart matters to your group, check whether the rate includes one before choosing a time.",
    source: "https://www.baypointeclub.com/the-course/"
  }],
  ["kings-way-golf-course-yarmouth-port-ma", {
    title: "Kings Way Golf Club Tee Times in Yarmouth Port",
    description: "Play a par-60 round on Cape Cod. Check club rentals and the official Kings Way tee sheet, or set a free alert for your group.",
    question: "Can I play 18 holes at Kings Way without bringing clubs to Cape Cod?",
    answer: "Yes. Kings Way offers rental sets for visitors. Call the golf shop ahead to confirm the set you need for your start time. The par-60 layout gives you a full 18 holes even though the course is shorter than a typical par-72 round.",
    source: "https://www.kingswaygc.com/"
  }],
  ["quaboag-valley-golf-course-monson-ma", {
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
