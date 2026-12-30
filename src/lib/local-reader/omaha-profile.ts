export function omahaDirectorySite(c:{website:string|null;address:string|null}) {
  return !!c.address && /, Omaha, NE 68\d{3}, USA$/.test(c.address) && !!c.website && URL.canParse(c.website) &&
    ["parks.cityofomaha.org","parks.omaha.gov"].includes(new URL(c.website).hostname);
}

// The public club profile is the only new URL shape the city can attest.
// Keep this in sync with the installed directory reader.
const cityClub=/^https:\/\/www\.chronogolf\.com\/club\/([a-z0-9]+(?:-[a-z0-9]+)*-golf-(?:course|club))(?:-nebraska)?$/;
export function cityClubName(url:string) {
  const slug=cityClub.exec(url)?.[1];
  if(!slug || url.length>160 || /(?:^|-)(?:log-?in|sign-?in|account|token|session|checkout|private|members?|admin|password|cancel|register|payment|reservations?)(?:-|$)/.test(slug))return null;
  return slug.replaceAll("-"," ");
}
