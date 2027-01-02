// Public links identify a shared county booking service. They never establish
// a usable tee sheet or make one course's page evidence for another course.
export const countyPortalUrl="https://spokanecounty.szenconnect.com/";
export const countySites=[
  {name:"Latah Creek Golf Course",address:"2210 E Hangman Valley Rd, Spokane, WA 99223, USA",
    page:"https://www.spokanecounty.gov/1141/Latah-Creek",former:"https://www.spokanecounty.org/1141/Hangman-Valley"},
  {name:"Liberty Lake Golf Course",address:"24403 E Sprague Ave, Liberty Lake, WA 99019, USA",
    page:"https://www.spokanecounty.gov/1210/Liberty-Lake",former:"http://www.spokanecounty.org/1210/Liberty-Lake"},
  {name:"MeadowWood Golf Course",address:"24501 E Valleyway Ave, Liberty Lake, WA 99019, USA",
    page:"https://www.spokanecounty.gov/1234/MeadowWood",former:"http://www.spokanecounty.org/1234/MeadowWood"},
] as const;

export function countyCoursePage(c:{name:string;address:string|null;website:string|null}) {
  return countySites.find(site=>site.name===c.name && site.address===c.address &&
    (c.website===site.page || c.website===site.former))?.page??null;
}
