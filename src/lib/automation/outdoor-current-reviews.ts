import {Prisma} from "@prisma/client";
import {calendarLead,type Review} from "./outdoor-recovery";

// A course can acquire a new official website without starting a new
// incident cycle. Keep the exact source in every lookup, including the
// two queries where a fresh lead can advance the normal review deadline.
type Binding={id:string;cycle:number;website:string|null};
export function sourceReviewKey(row:Binding) {
  return row.id+":"+row.cycle+":"+(row.website??"");
}
export const currentSourceKey=Prisma.sql`(c.id||':'||i.cycle::text||':'||c.website)`;

export function currentOutdoorReviews(rows:readonly Review[], now=Date.now()) {
  const parsed=new Map<string,Review|null>();
  for(const r of rows) {
    if(r?.version!==4 || !/^[a-z0-9_-]+$/i.test(r.id) || !Number.isSafeInteger(r.cycle) ||
        !Array.isArray(r.urls) || !r.urls.every(u=>typeof u==="string") ||
        !(Date.parse(r.checked)<=now && Date.parse(r.checked)>now-86400000))continue;
    const website=r.sourceWebsite;
    if(website!==null) {
      if(typeof website!=="string" || !URL.canParse(website)) continue;
      const site=new URL(website);
      if(!["http:","https:"].includes(site.protocol) || site.username || site.password || site.port)continue;
    }
    const key=sourceReviewKey({id:r.id,cycle:r.cycle,website});
    parsed.set(key,parsed.has(key)?null:r);
  }
  const reviews=new Map<string,Review>();
  const leads=new Map<string,string>();
  const sheets=new Map<string,string[]>();
  for(const [key,row] of parsed) {
    if(!row || (!row.sourceWebsite && row.urls.length))continue;
    reviews.set(key,row);
    if(!row.sourceWebsite || row.reason!=="CHECK_COURSE_IDENTITY")continue;
    sheets.set(key,row.urls);
    const lead=calendarLead(row,now);
    if(lead)leads.set(key,lead);
  }
  return {reviews,leads,sheets};
}
