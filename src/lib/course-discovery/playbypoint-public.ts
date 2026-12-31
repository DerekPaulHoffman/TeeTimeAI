import { createHash } from "node:crypto";
import { z } from "zod";

export const PLAYBYPOINT_CLIENT_URL = "https://greenfield.playbypoint.com/assets/index-DzGwOgJj.js";
export const PLAYBYPOINT_CLIENT_HASH = "01d6ff63449aea7b0b82386704e91cc8817dbc6f8064642f8b935e67f0116f65";
export function playbyPointClientHash(url: string) {
  if (url === PLAYBYPOINT_CLIENT_URL) return PLAYBYPOINT_CLIENT_HASH;
  // The Dec 31 public facility and booking options queries are unchanged.
  if (url === "https://greenfield.playbypoint.com/assets/index-ek5sKNy-.js")
    return "d5e3b01ddc5c15cd8c7aee921fcdec2fb10243ef9472c413d6caea5f6d105bf1";
  // The Dec 18 booking screen retains the exact public options query.
  if (url === "https://greenfield.playbypoint.com/assets/index-DmZuyqYM.js")
    return "858d13a9d3b761c5b9ad1a5ba85dc110adf17de464ce5c78e36df9e3cee481e8";
  if (url === "https://greenfield.playbypoint.com/assets/index-FmmQMkcG.js")
    return "14f02b20c2757c299663b9b94a65d07941bcbed16251d4114a16819124d051cc";
  return null;
}
// Digest of the anonymous HTTP Basic constant shipped in the reviewed public client.
// No signed-in account or copied browser credential is accepted.
const PUBLIC_HEADER_HASH = "a1467822e3fc6ab4d8a74cd7ead5f8690069a4f47a5f43ac549140cc88382b7c";
const id = z.string().regex(/^[1-9]\d{0,9}$/u);
const seconds = z.number().int().min(0).max(86400);
const uuid = z.string().regex(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u);
export const playbyPointMetadataSchema = z.object({
  family: z.literal("PLAYBYPOINT"), entryUrl: z.string().url(), bookingRoot: z.string().url(),
  widgetUrl: z.string().url(), facilityUuid: uuid, facilityId: id, timeZone: z.string().min(1).max(100),
  warmTransport: z.literal("NATIVE_CHROME"), requiredCapability: z.literal("LOCAL_CHROME"),
  resources: z.array(z.object({ id, name: z.string().min(1).max(100) }).strict()).min(1).max(12),
}).strict().refine(value => new Set(value.resources.map(resource => resource.id)).size === value.resources.length &&
  parsePlaybyPointWidget(value.widgetUrl)?.facilityUuid === value.facilityUuid);
export type PlaybyPointMetadata = z.infer<typeof playbyPointMetadataSchema>;
export type PlaybyPointSource = { officialUrl?: string; bookingUrl: string; venueName: string; venueAddress?: string; timeZone: string };

export const PLAYBYPOINT_QUERY = `query GetPublicBookingOptions($input: BookingOptionsInput!) {
 whiteLabelFacility { id bookingOptions(input: $input) {
 timeZone schedule { dateFrom dateTo openDates date suggestedDate maximumDuration startOptions { hourStart hourEnds __typename } __typename }
 players { options { quantity requiredParticipantCount allPlayersRequired __typename } suggestedQuantity __typename }
 location { sports { value text available __typename } surfaces { value text sport available __typename }
 courts { mode options { id name surface __typename } candidateCourtId __typename } __typename }
 selection { status conflictingFields __typename } __typename } __typename } }`;
const facilityQuery = `query GetWhiteLabelFacility {
 whiteLabelFacility { id name slug logo(size: NORMAL) favicon(size: SIZE_512) mainColor
 bookingWaiverEnabled showBookingWaiverOnNewReservations openBookingImage(size: NORMAL) address phoneNumber __typename } }`;
export function isPlaybyPointPublicFacilityRead(body: string | null) {
  if (!body || body.length > 2000) return false;
  try {
    const request = z.object({ operationName: z.literal("GetWhiteLabelFacility"),
      variables: z.object({}).strict(), query: z.string() }).strict().parse(JSON.parse(body));
    return request.query.replace(/\s+/gu, "") === facilityQuery.replace(/\s+/gu, "");
  } catch { return false; }
}
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u);
const inputSchema = z.object({ dateFrom: date.optional(), dateTo: date.optional(), date: date.optional(), sport: z.enum(["SIMULATOR","GOLF"]).optional(),
  hourStart: seconds.optional(), hourEnd: seconds.optional() }).strict().refine(value =>
  (value.hourStart === undefined) === (value.hourEnd === undefined) &&
  (value.hourStart === undefined || value.hourEnd! > value.hourStart && Boolean(value.date)));
export function playbyPointReadInput(body: string | null, boundGolfControl = false) {
  if (!body || body.length > 6000) return null;
  try {
    const request = z.object({ operationName: z.literal("GetPublicBookingOptions"),
      variables: z.object({ input: inputSchema }).strict(), query: z.string() }).strict().parse(JSON.parse(body));
    if (request.query.replace(/\s+/gu, "") !== PLAYBYPOINT_QUERY.replace(/\s+/gu, "")) return null;
    if (request.variables.input.sport === "GOLF" && !boundGolfControl) return null;
    return request.variables.input;
  } catch { return null; }
}
/** Closed diagnostic projection only. In particular, recognizing the word
 * GOLF here does not establish the visible control binding required to read it. */
export function playbyPointReadDiagnostic(body: string | null, headers: Record<string, string>, expectedDate: string) {
  const detail: { parsed: boolean; fixedQuery: boolean; publicHeaders: boolean;
    operation: "PUBLIC_OPTIONS" | "PUBLIC_FACILITY" | "OTHER" | "UNKNOWN";
    sport: "SIMULATOR" | "GOLF" | "ABSENT" | "OTHER" | "UNKNOWN";
    inputShape: "EMPTY" | "DATED" | "INTERVAL" | "OTHER" | "UNKNOWN";
    envelopeMatches: boolean; dateMatches: boolean; dateRangeMatches: boolean } = {
    parsed: false, fixedQuery: false, publicHeaders: playbyPointPublicHeader(headers),
    operation: "UNKNOWN", sport: "UNKNOWN", inputShape: "UNKNOWN", envelopeMatches: false,
    dateMatches: false, dateRangeMatches: false,
  };
  if (!body || body.length > 6000) return detail;
  try {
    const value = JSON.parse(body);
    if (!value || typeof value !== "object" || Array.isArray(value)) return detail;
    detail.parsed = true;
    detail.operation = value.operationName === "GetPublicBookingOptions" ? "PUBLIC_OPTIONS"
      : value.operationName === "GetWhiteLabelFacility" ? "PUBLIC_FACILITY" : "OTHER";
    detail.fixedQuery = detail.operation === "PUBLIC_FACILITY" ? isPlaybyPointPublicFacilityRead(body)
      : detail.operation === "PUBLIC_OPTIONS" && typeof value.query === "string" &&
        value.query.replace(/\s+/gu, "") === PLAYBYPOINT_QUERY.replace(/\s+/gu, "");
    detail.envelopeMatches = Object.keys(value).sort().join(",") === "operationName,query,variables" &&
      Boolean(value.variables && typeof value.variables === "object" && !Array.isArray(value.variables) &&
        Object.keys(value.variables).join(",") === (detail.operation === "PUBLIC_FACILITY" ? "" : "input"));
    const input = value.variables?.input;
    if (!input || typeof input !== "object" || Array.isArray(input)) return detail;
    detail.sport = !Object.hasOwn(input, "sport") ? "ABSENT" : input.sport === "SIMULATOR" ? "SIMULATOR"
      : input.sport === "GOLF" ? "GOLF" : "OTHER";
    const shape = inputSchema.safeParse({ ...input, ...(input.sport === "GOLF" ? { sport: "SIMULATOR" } : {}) });
    detail.inputShape = !shape.success ? "OTHER" : Object.keys(input).length === 0 ? "EMPTY"
      : input.hourStart !== undefined ? "INTERVAL" : "DATED";
    detail.dateMatches = date.safeParse(input.date).success && input.date === expectedDate;
    detail.dateRangeMatches = [input.dateFrom, input.dateTo, input.date].every(value => date.safeParse(value).success) &&
      input.dateFrom <= input.date && input.date <= input.dateTo;
  } catch { /* Never expose parse errors, unknown operations or raw values. */ }
  return detail;
}
export const playbyPointOptionsSchema = z.object({
  data: z.object({ whiteLabelFacility: z.object({ id, bookingOptions: z.object({
    timeZone: z.string(), schedule: z.object({ dateFrom: date, dateTo: date, openDates: z.array(date).max(31),
      date, suggestedDate: date, maximumDuration: seconds,
      startOptions: z.array(z.object({ hourStart: seconds, hourEnds: z.array(seconds).max(48) })).max(96) }),
    location: z.object({ sports: z.array(z.object({ value: z.string(), text: z.string(), available: z.boolean() })).max(20),
      surfaces: z.array(z.object({ value: z.string(), text: z.string(), sport: z.string(), available: z.boolean() })).max(20),
      courts: z.object({ mode: z.literal("MANUAL"), options: z.array(z.object({ id, name: z.string().min(1).max(100),
        surface: z.enum(["simulator","golf"]) })).max(12), candidateCourtId: id.nullable() }) }),
    selection: z.object({ status: z.enum(["INCOMPLETE", "COMPLETE", "CONFLICTING", "INVALID"]), conflictingFields: z.array(z.string()).max(20) }),
  }) }) }), errors: z.array(z.never()).max(0).optional(),
});
export type PlaybyPointOptions = z.infer<typeof playbyPointOptionsSchema>["data"]["whiteLabelFacility"];
/** Closed response-shape facts only. Provider IDs, names, dates, arbitrary
 * enum values and Zod messages must never become failure diagnostics. */
export function playbyPointOptionsDiagnostic(value:unknown) {
  const parsed=playbyPointOptionsSchema.safeParse(value);
  const fields=new Set(["data","errors","whiteLabelFacility","id","bookingOptions","timeZone","schedule",
    "dateFrom","dateTo","openDates","date","suggestedDate","maximumDuration","startOptions","hourStart","hourEnds",
    "location","sports","value","text","available","surfaces","sport","courts","mode","options","name","surface",
    "candidateCourtId","selection","status","conflictingFields"]);
  const codes=new Set(["invalid_type","invalid_value","too_big","too_small","invalid_format","custom","unrecognized_keys"]);
  const object=(v:unknown):Record<string,unknown>=>v && typeof v==="object" && !Array.isArray(v)?v as Record<string,unknown>:{};
  const facility=object(object(value).data).whiteLabelFacility;
  const options=object(object(facility).bookingOptions),location=object(options.location),courts=object(location.courts);
  const rows=(v:unknown)=>Array.isArray(v)?v.slice(0,20):[];
  const category=(v:unknown)=>v==="SIMULATOR"||v==="simulator"?"SIMULATOR":v==="GOLF"||v==="golf"?"GOLF":v===undefined?"MISSING":"OTHER";
  const resourceName=(v:unknown)=>typeof v!=="string"?"MISSING":
    /^(?:golf )?(?:simulator|sim)(?: bay)? [1-9]\d?$/iu.test(v)?"SIMULATOR_NUMBERED":
      /\b(?:simulator|sim)\b/iu.test(v)?"SIMULATOR_EXPLICIT":/\bgolf\b/iu.test(v)?"GOLF_ONLY":"OTHER";
  return {schemaMatches:parsed.success,issues:parsed.success?[]:parsed.error.issues.slice(0,12).map(issue=>({
    code:codes.has(issue.code)?issue.code:"OTHER",
    path:issue.path.slice(0,12).map(part=>typeof part==="number"?"ITEM":typeof part==="string"&&fields.has(part)?part:"OTHER"),
  })),
  courtMode:courts.mode==="MANUAL"?"MANUAL":courts.mode===undefined?"MISSING":"OTHER",
  sports:rows(location.sports).map(row=>category(object(row).value)),
  surfaces:rows(location.surfaces).map(row=>({value:category(object(row).value),sport:category(object(row).sport),available:object(row).available===true})),
  courtSurfaces:rows(courts.options).map(row=>category(object(row).surface)),
  resourceNames:rows(courts.options).map(row=>resourceName(object(row).name)),
  };
}
export function parsePlaybyPointWidget(value: string) {
  try {
    const url = new URL(value);
    const facilityUuid = url.searchParams.get("whiteLabelFacilityUuid");
    if (url.origin !== "https://greenfield.playbypoint.com" || url.pathname !== "/booking/select" ||
      url.username || url.password || url.hash || url.searchParams.size !== 2 ||
      url.searchParams.get("whiteLabelHost") !== "true" || !uuid.safeParse(facilityUuid).success) return null;
    return { url: url.href, facilityUuid: facilityUuid! };
  } catch { return null; }
}
export function playbyPointPublicHeader(headers: Record<string, string>) {
  const normalized = Object.fromEntries(Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value]));
  return normalized.fooly === "cooly" && typeof normalized.authorization === "string" &&
    createHash("sha256").update(normalized.authorization).digest("hex") === PUBLIC_HEADER_HASH &&
    !Object.keys(normalized).some(key => /^(?:cookie|x-api-key|proxy-authorization|token|x-csrf-token)$/u.test(key));
}
export function playbyPointResourceSelection(value: PlaybyPointOptions, expected: {
  facilityId?: string; date: string; timeZone: string; start?: number; end?: number; sport?: "SIMULATOR"|"GOLF";
  simulatorBayCount?:number; boundResources?:readonly {id:string;name:string}[];
}) {
  const options = value.bookingOptions;
  const sport = expected.sport ?? "SIMULATOR";
  if (expected.facilityId && value.id !== expected.facilityId || options.timeZone !== expected.timeZone ||
    options.schedule.date !== expected.date || options.selection.status !== "INCOMPLETE" || options.selection.conflictingFields.length ||
    !options.schedule.openDates.includes(expected.date) || options.schedule.maximumDuration < 3600 ||
    new Set(options.schedule.startOptions.map(option => option.hourStart)).size !== options.schedule.startOptions.length ||
    options.schedule.startOptions.some(option => new Set(option.hourEnds).size !== option.hourEnds.length ||
      option.hourEnds.some(end => end <= option.hourStart)) ||
    !options.location.sports.some(item => item.value === sport && item.available) ||
    options.location.surfaces.length !== 1 || options.location.surfaces[0].value !== (sport==="GOLF"?"golf":"simulator") ||
    options.location.surfaces[0].sport !== sport || !options.location.surfaces[0].available ||
    options.location.courts.options.some(court => court.surface !== (sport==="GOLF"?"golf":"simulator")) ||
    new Set(options.location.courts.options.map(court => court.id)).size !== options.location.courts.options.length)
    throw Error("PLAYBYPOINT_SCOPE_UNVERIFIED");
  if(sport==="GOLF"){
    const count=expected.simulatorBayCount,resources=options.location.courts.options;
    if(!Number.isInteger(count)||count!<1||count!>12 || resources.some(resource=>{
      const number=/^Golf Bay ([1-9]\d?)$/u.exec(resource.name);
      return !number || Number(number[1])>count!;
    }) || new Set(resources.map(resource=>resource.name)).size!==resources.length)
      throw Error("PLAYBYPOINT_SIMULATOR_BAYS_UNVERIFIED");
    if(expected.boundResources){
      if(expected.boundResources.length!==count || resources.some(resource=>
        !expected.boundResources!.some(bound=>bound.id===resource.id&&bound.name===resource.name)))
        throw Error("PLAYBYPOINT_RESOURCES_CHANGED");
    }else if(resources.length!==count || Array.from({length:count!},(_,index)=>`Golf Bay ${index+1}`)
      .some(name=>!resources.some(resource=>resource.name===name)))throw Error("PLAYBYPOINT_SIMULATOR_BAYS_UNVERIFIED");
  }
  if (expected.start !== undefined && !options.schedule.startOptions.some(option =>
    option.hourStart === expected.start && option.hourEnds.includes(expected.end!)))
    throw Error("PLAYBYPOINT_DURATION_UNVERIFIED");
  return options.location.courts.options.map(({ id, name }) => ({ id, name })).sort((a, b) => a.id.localeCompare(b.id));
}

export function playbyPointHourLabel(start:number,end:number){
  if(!Number.isInteger(start)||!Number.isInteger(end)||start<0||end>86400||end-start!==3600||start%3600||end%3600)
    throw Error("PLAYBYPOINT_TIME_LABEL_UNVERIFIED");
  const hour=(seconds:number)=>String(Math.floor(seconds/3600)%12||12);
  return `${hour(start)}-${hour(end)} ${end>=43200&&end<86400?"PM":"AM"}`;
}
