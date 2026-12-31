// Shared by the public reader and the planner. Keep the operator's
// eligibility check independent of the network reader and its dependencies.
type Course={name:string;website:string;booking:string;timeZone:string};

export function municipalRatesCandidate(c:Course) {
  if(!/^[A-Za-z]+(?: [A-Za-z]+){1,5} Golf Course$/.test(c.name) ||
     !/^https:\/\/foreupsoftware\.com\/index\.php\/booking\/[1-9]\d{0,8}\/[1-9]\d{0,8}#\/?teetimes$/.test(c.booking) ||
     !URL.canParse(c.website))return false;
  const home=new URL(c.website);
  const slug=c.name.replace(/ Golf Course$/,"").toLowerCase().replaceAll(" ","-");
  return home.protocol==="https:" && !home.port && c.website===home.origin+"/"+slug+"/";
}

export function linkedMunicipalRates(c:Course,url:string) {
  return municipalRatesCandidate(c) && url.length<=512 && url.startsWith(c.website) &&
    /^(?:[a-z]+-)?rates\/$/.test(url.slice(c.website.length));
}

export function municipalWinter(c:Course,now:Date,season:number,lastDay:number) {
  try{
    const local=new Intl.DateTimeFormat("en-US",{timeZone:c.timeZone,year:"numeric",month:"numeric",day:"numeric"});
    const date=Object.fromEntries(local.formatToParts(now).map(p=>[p.type,Number(p.value)]));
    return date.year===season && date.month===12 && date.day>lastDay ||
      date.year===season+1 && date.month<=2;
  }catch{return false}
}
