export function omahaDirectorySite(c:{website:string|null;address:string|null}) {
  return !!c.address && /, Omaha, NE 68\d{3}, USA$/.test(c.address) && !!c.website && URL.canParse(c.website) &&
    ["parks.cityofomaha.org","parks.omaha.gov"].includes(new URL(c.website).hostname);
}

// The city may publish either public widget marker on the existing host.
// Preserve the original URL as evidence. Never open the widget itself.
export function cityWidgetId(url:string):number|null {
  const id=/^https:\/\/www\.chronogolf\.com\/club\/([1-9]\d{0,9})\/widget\?(?:medium=widget&source=club|target=_blank&source=chronogolf&medium=profile)$/.exec(url)?.[1];
  return id && Number(id)<=2147483647 ? Number(id) : null;
}

// Keep this in sync with the installed directory reader.
const cityClub=/^https:\/\/www\.chronogolf\.com\/club\/([a-z0-9]+(?:-[a-z0-9]+)*-golf-(?:course|club))(?:-nebraska)?$/;
export function cityClubName(url:string) {
  const slug=cityClub.exec(url)?.[1];
  if(!slug || url.length>160 || /(?:^|-)(?:log-?in|sign-?in|account|token|session|checkout|private|members?|admin|password|cancel|register|payment|reservations?)(?:-|$)/.test(slug))return null;
  return slug.replaceAll("-"," ");
}
