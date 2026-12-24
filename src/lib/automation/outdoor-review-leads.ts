// Selection only. A worker must rediscover the link on the official site
// before it can propose a binding, and still needs independent proof.
export function outdoorReviewLeads(input: unknown, now = Date.now()) {
  if (!Array.isArray(input) || input.length > 100) return [];
  const leads = [];
  const seen = new Set<string>();
  for (const r of input) {
    const checked = Date.parse(r?.checked);
    if (r?.version !== 4 || r.reason !== "CHECK_COURSE_IDENTITY" ||
        !Number.isFinite(checked) || checked > now || now - checked > 86400000 ||
        !/^c[a-z0-9]{20,32}$/.test(r.id) || seen.has(r.id) ||
        !Number.isSafeInteger(r.cycle) || typeof r.name !== "string" ||
        !Array.isArray(r.urls)) continue;
    const urls = r.urls.filter((u:unknown) => typeof u === "string" &&
      /^https:\/\/(?:booking\.noteefy\.app\/e\/[0-9a-f-]{36}|[a-z0-9-]+\.cps\.golf\/|fox\.tenfore\.golf\/[a-z0-9-]+\/?|bookateetime\.teequest\.com\/course\/[1-9]\d{0,8}\/?|foreupsoftware\.com\/index\.php\/booking\/\d+(?:\/\d+)?(?:#teetimes)?|[a-z0-9-]+\.myvscloud\.com\/webtrac\/web\/search\.html\?module=(?:gr|GR)&secondarycode=\d{1,9}(?:&numberofholes=(?:9|18))?|golfwithaccess\.com\/course\/[a-z0-9-]+\/reserve-tee-time\?filterFacilities=[a-z0-9-]+(?:&filterFacilities=[a-z0-9-]+)*|app\.membersports\.com\/tee-times\/[1-9]\d{0,9}\/[1-9]\d{0,9}\/0\/[18]\/0)$/.test(u));
    if (new Set(urls).size !== 1) continue;
    const url = urls[0];
    seen.add(r.id);
    leads.push({id:String(r.id), name:String(r.name), cycle:Number(r.cycle), url:String(url)});
  }
  return leads;
}
