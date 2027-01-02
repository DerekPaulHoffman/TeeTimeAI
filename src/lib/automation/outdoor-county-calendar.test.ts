import { expect, it } from "vitest";
import type { BrowserDiscovery } from "./browser-discovery";
import { countyTeeQuestRead, currentCountyRead } from "./outdoor-county-calendar";

const site="https://www.spokanecounty.gov/1141/Latah-Creek";
const page="https://www.spokanecounty.gov/tee-times/";
const url="https://bookateetime.teequest.com/course/42";
const course={id:"latah",name:"Latah Creek Golf Course",address:"2210 E Hangman Valley Rd, Spokane, WA 99223, USA",
  website:"https://www.spokanecounty.org/1141/Hangman-Valley",timeZone:"America/Los_Angeles",
  family:"SOURCE_MISSING",bookingMethod:"UNKNOWN",automationEligibility:"UNKNOWN",bookingMetadata:null,
  detectedBookingUrl:null,incidentStatus:"NEEDS_HUMAN",updatedAt:new Date("2026-12-20T10:00:00Z")};
const readAt=new Date("2026-12-29T12:00:00Z"), now=new Date(+readAt+3000);
const metadata={provider:"TEEQUEST",bookingBaseUrl:url,sheet:"42-1",label:"Latah Creek",holes:18} as const;
const proof:BrowserDiscovery={courseId:course.id,status:"LEARNED",detectedPlatform:"CUSTOM",sourceUrl:page,
  bookingUrl:url,bookingMethod:"PUBLIC_ONLINE",automationEligibility:"ALLOWED",automationReason:"NONE",
  apiMetadata:metadata,confidence:0.95,evidence:{learnedFrom:"teequest-public-availability",observedUrls:[page,url],
    finalUrl:url,courseIdentityCorroboration:{kind:"OFFICIAL_COURSE_PROVIDER_LINK",courseName:course.name,
      officialWebsiteUrl:site,officialPageUrl:page,providerUrl:url}}};

it("passes a fresh, dated county facility to the monitoring transaction without saving a link first",()=>{
  const sheet=countyTeeQuestRead(course,proof,readAt);
  expect(sheet).toEqual({family:"TEEQUEST",platform:"CUSTOM",metadata,observedAt:readAt});
  expect(currentCountyRead(course,course,readAt,now)).toBe(true);
  expect(course.detectedBookingUrl).toBeNull();
  const direct={...proof,sourceUrl:site,evidence:{...proof.evidence,observedUrls:[site,url],
    courseIdentityCorroboration:{...proof.evidence.courseIdentityCorroboration!,officialPageUrl:site}}};
  expect(countyTeeQuestRead(course,direct,readAt)).toEqual(sheet);
});

it("requires the exact ordered official course, shared portal and provider chain",()=>{
  const portal="https://spokanecounty.szenconnect.com/";
  const linked=(observedUrls:string[])=>({...proof,sourceUrl:portal,evidence:{...proof.evidence,observedUrls,
    courseIdentityCorroboration:{...proof.evidence.courseIdentityCorroboration!,officialPageUrl:portal}}});
  expect(countyTeeQuestRead(course,linked([site,portal,url]),readAt)?.metadata).toEqual(metadata);
  for(const chain of [[portal,url],[site,url,portal],[site,portal,url,page],[site+"/",portal,url],[page,portal,url]])
    expect(countyTeeQuestRead(course,linked(chain),readAt)).toBeNull();
});

it("rejects another venue, mixed metadata, stale source authority or a different provider",()=>{
  const evidence=proof.evidence;
  for(const update of [{status:"INSPECTED" as const},{courseId:"liberty"},{sourceUrl:site},{bookingUrl:page},
    {apiMetadata:{...metadata,sheet:"43-1"}},{apiMetadata:{...metadata,label:"Liberty Lake"}},
    {evidence:{...evidence,finalUrl:site}},{evidence:{...evidence,observedUrls:[page]}},
    {evidence:{...evidence,courseIdentityCorroboration:undefined}},{evidence:{...evidence,learnedFrom:"lead"}},
    {evidence:{...evidence,courseIdentityCorroboration:{...evidence.courseIdentityCorroboration!,courseName:"Other Course"}}},
    {evidence:{...evidence,courseIdentityCorroboration:{...evidence.courseIdentityCorroboration!,officialWebsiteUrl:page}}}])
    expect(countyTeeQuestRead(course,{...proof,...update},readAt)).toBeNull();
  for(const change of [{website:null},{address:null},{family:"CPS"},{detectedBookingUrl:url},
    {bookingMetadata:metadata},{bookingMethod:"PUBLIC_ONLINE"},{automationEligibility:"BLOCKED"},
    {incidentStatus:"RESOLVED"},{timeZone:"America/New_York"},{updatedAt:now}]) {
    const edited={...course,...change};
    expect(countyTeeQuestRead(edited,proof,readAt)).toBeNull();
    expect(currentCountyRead(course,edited,readAt,now)).toBe(false);
  }
  expect(currentCountyRead(course,{...course,incidentStatus:"AUTO_INVESTIGATING"},readAt,now)).toBe(false);
  expect(currentCountyRead(course,course,new Date(+now+1),now)).toBe(false);
  expect(currentCountyRead(course,course,readAt,new Date(+readAt+300001))).toBe(false);
});
