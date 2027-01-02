import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ transaction: vi.fn(), lock: vi.fn(), due: vi.fn(), history: vi.fn(),
  incident: vi.fn(), monitoring: vi.fn(), event: vi.fn(), writeLock: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: { $transaction: mocks.transaction } }));
vi.mock("./course-monitoring", () => ({ acquireCourseMonitoringWriteLockInTransaction: mocks.writeLock,
  getCourseMonitoringEscalationDeadline: (now: Date) => new Date(+now + 3600000) }));
import { isUnprocessedOutdoorReviewSignal, scheduleOutdoorReviews } from "./outdoor-responder-maintenance";
import { outdoorSemanticObservation, outdoorSourceFacts, outdoorSourceHints } from "./outdoor-source-report";
import { outdoorEvidenceObservation, outdoorReviewLeads } from "./outdoor-review-leads";

const now = new Date("2030-01-01T12:00:00.000Z"), changedAt = "2030-01-01T11:30:00.000Z";
const id = "c123456789012345678901234", url = "https://example.cps.golf/";
const semantic = (paused=false) => outdoorSemanticObservation([
  outdoorSourceFacts({observedUrls:[],visibleText:paused ? "Online booking is paused" : "Open to the public"}),
],undefined,now.toISOString()).semanticKey;
const lead = () => ({ id, name: "Example Golf", cycle: 3, url, sourceWebsite: "https://example.org/",
  evidenceKey: JSON.stringify(["CHECK_COURSE_IDENTITY", [url]]), semanticKey: semantic(), changedAt });
const event = (audit: Record<string, unknown> = {}) => ({ courseId: id, evidenceUrl: url, occurredAt: new Date("2030-01-01T11:40:00.000Z"),
  audit: { action: "outdoor_scheduled_review_v1", sourceEvidenceKey: lead().evidenceKey, sourceSemanticKey: lead().semanticKey, ...audit } });

beforeEach(() => {
  vi.clearAllMocks(); mocks.history.mockResolvedValue([]); mocks.due.mockResolvedValue([]); mocks.lock.mockResolvedValue([{ ok: true }]);
  mocks.transaction.mockImplementation(async work => work({
    $queryRaw: async (parts: TemplateStringsArray, ...values: unknown[]) => {
      const sql = parts.join("?");
      if (sql.includes("pg_try_advisory")) return mocks.lock();
      if (sql.includes("SELECT now() at time zone")) return [{ now }];
      return mocks.due(sql, values);
    },
    course: { findMany: async () => [] },
    courseMonitoringEvent: { findMany: mocks.history, create: mocks.event },
    courseSupportIncident: { update: mocks.incident }, courseMonitoringStatus: { update: mocks.monitoring },
  }));
});

describe("unconsumed official booking signals", () => {
  it("cannot promote a numeric widget on another site or without an active city record",async()=>{
    const widget="https://www.chronogolf.com/club/51/widget?medium=widget&source=club";
    const widgetReport={...lead(),url:widget,version:4,navigationVersion:2,checked:now.toISOString(),
      reason:"CHECK_COURSE_IDENTITY",urls:[widget],evidenceKey:JSON.stringify(["CHECK_COURSE_IDENTITY",[widget]])};
    expect(outdoorReviewLeads([widgetReport],+now)).toEqual([]);
    const leads=outdoorReviewLeads([{...widgetReport,sourceWebsite:"https://parks.omaha.gov/golf-course/"}],+now);
    expect(leads).toHaveLength(1);
    await scheduleOutdoorReviews(false,leads);
    expect(JSON.parse(mocks.due.mock.calls[0][1][0])).toEqual([]);
  });
  it("passes a new WebTimes facility from a phone-only site to scheduling without accepting extra parameters", async () => {
    const base = "https://book.cgsteetimes.com/asp/default.asp?";
    const facility = base + "abc";
    const detect = (url:string) => outdoorSourceHints({observedUrls:[],linkCandidates:[{url,label:"Book a Tee Time"}]});
    const hints = detect(facility);
    expect(hints).toEqual({reason:"CHECK_COURSE_IDENTITY",urls:[facility]});
    const report = (urls:string[]) => {
      const current = {...hints,urls};
      return {id,name:lead().name,cycle:3,sourceWebsite:lead().sourceWebsite,version:4,navigationVersion:2,
        checked:now.toISOString(),...current,...outdoorEvidenceObservation(current,{reason:"CHECK_PHONE",urls:[]},changedAt)};
    };
    const leads = outdoorReviewLeads([report(hints.urls)], +now);
    expect(leads).toEqual([expect.objectContaining({url:facility,changedAt})]);
    await scheduleOutdoorReviews(false,leads);
    expect(JSON.parse(mocks.due.mock.calls[0][1][0])).toEqual([{...leads[0],unprocessed:true}]);
    for (const url of [facility+"&session=foo",base+"key=secret"]) {
      expect(detect(url).urls).toEqual([]);
      const invalid = report([url]);
      expect(outdoorReviewLeads([invalid], +now)).toEqual([]);
      await scheduleOutdoorReviews(false,[{...leads[0],url,evidenceKey:invalid.evidenceKey}]);
      expect(JSON.parse(mocks.due.mock.calls.at(-1)![1][0])).toEqual([]);
    }
  });
  it.each(["Members-only","Residents only","Private, member-owned club"])(
    "distinguishes the removal of a %s restriction beside an unchanged public link",notice=>{
      const observe=(text:string)=>outdoorSourceFacts({observedUrls:[url],visibleText:"Public tee times. "+text});
      const prior=outdoorSemanticObservation([observe(notice)],undefined,changedAt);
      const next=outdoorSemanticObservation([observe("")],prior,"2030-01-01T11:54:00.000Z");
      expect(isUnprocessedOutdoorReviewSignal({...lead(),...next},[event({sourceSemanticKey:prior.semanticKey})],now)).toBe(true);
    });
  it.each(["Public tee times available.","Public welcome.","Daily-fee golf.","Non-members welcome."])(
    "reopens a previously consumed destination once when the same site announces %s", claim=>{
      const facts=(text:string)=>outdoorSourceFacts({visibleText:"Loblolly Golf Course "+text+" 7407 SE Hill Terrace.",
        observedUrls:[url],linkCandidates:[{url,label:"Book a Tee Time"}]},"Loblolly Golf Course");
      const former=facts("Loblolly is a private, member-owned Club.");
      const next=facts(claim);
      expect(former.privateMention).toBe(true);
      expect(next.publicPlay).toBe(true);
      const previous=outdoorSemanticObservation([former],undefined,changedAt);
      const at="2030-01-01T11:53:00.000Z";
      const updated={...lead(),...outdoorSemanticObservation([next],previous,at)};
      const history=[event({sourceSemanticKey:previous.semanticKey})];
      expect(isUnprocessedOutdoorReviewSignal(updated,history,now)).toBe(true);
      const consumed={...event({sourceSemanticKey:updated.semanticKey}),occurredAt:new Date("2030-01-01T11:55:00Z")};
      expect(isUnprocessedOutdoorReviewSignal(updated,[...history,consumed],now)).toBe(false);
      expect(outdoorSemanticObservation([facts(claim+" News updated.")],updated,now.toISOString()).changedAt).toBeNull();
    });
  it("requires a confirmed pause after consumption and before the fresh same-link opening", () => {
    const hint={...lead(),semanticKey:undefined,changedAt:"2030-01-01T11:59:00.000Z"};
    const before=event({cycle:2});
    const pause="2030-01-01T11:52:00.000Z";
    expect(isUnprocessedOutdoorReviewSignal(hint,[before],now,pause)).toBe(true);
    for(const invalid of [undefined,"not-a-date",before.occurredAt.toISOString(),hint.changedAt,now.toISOString()])
      expect(isUnprocessedOutdoorReviewSignal(hint,[before],now,invalid)).toBe(false);
    const seen={...event(),occurredAt:new Date("2030-01-01T11:58:00.000Z")};
    expect(isUnprocessedOutdoorReviewSignal(hint,[before,seen],now,pause)).toBe(false);
  });
  it("does not mistake a later incident note for consumption of a fresh signal", () => {
    const laterNote = new Date("2030-01-01T11:55:00.000Z");
    expect(+laterNote).toBeGreaterThan(Date.parse(changedAt));
    expect(isUnprocessedOutdoorReviewSignal(lead(), [], now)).toBe(true);
    expect(isUnprocessedOutdoorReviewSignal(lead(), [{ ...event(), evidenceUrl: "https://other.cps.golf/" }], now)).toBe(true);
    expect(isUnprocessedOutdoorReviewSignal(lead(), [{ ...event(), courseId: "other-course" }], now)).toBe(true);
  });
  it("consumes exact source facts across cycles without trusting a refreshed timestamp", () => {
    const consumed = event({ cycle: 2 });
    expect(isUnprocessedOutdoorReviewSignal(lead(), [consumed], now)).toBe(false);
    expect(isUnprocessedOutdoorReviewSignal({ ...lead(), changedAt: "2030-01-01T11:59:00.000Z" }, [consumed], now)).toBe(false);
    expect(isUnprocessedOutdoorReviewSignal({ ...lead(), semanticKey: semantic(true),changedAt:"2030-01-01T11:50:00.000Z" }, [consumed], now)).toBe(true);
    expect(isUnprocessedOutdoorReviewSignal(lead(), [event({ action: "unrelated_note" })], now)).toBe(true);
  });
  it("admits a real open-pause-open recurrence only after the intervening pause was durably consumed", () => {
    const open = {...event(),occurredAt:new Date("2030-01-01T11:00:00.000Z")};
    const paused = {...event({sourceSemanticKey:semantic(true)}),occurredAt:new Date("2030-01-01T11:40:00.000Z")};
    const reopened = {...lead(),changedAt:"2030-01-01T11:50:00.000Z"};
    expect(isUnprocessedOutdoorReviewSignal(reopened,[open,paused],now)).toBe(true);
    expect(isUnprocessedOutdoorReviewSignal(reopened,[paused,open],now)).toBe(true);
    // A timestamp edit with no consumed intermediate state is still the old signal.
    expect(isUnprocessedOutdoorReviewSignal(reopened,[open],now)).toBe(false);
    expect(isUnprocessedOutdoorReviewSignal(reopened,[open,{...paused,audit:{...paused.audit,sourceSemanticKey:undefined}}],now)).toBe(false);
    // Evidence predating the latest consumed facts cannot rewind the strategy.
    expect(isUnprocessedOutdoorReviewSignal(lead(),[open,paused],now)).toBe(false);
    const consumedAgain={...event(),occurredAt:new Date("2030-01-01T11:55:00.000Z")};
    expect(isUnprocessedOutdoorReviewSignal(reopened,[open,paused,consumedAgain],now)).toBe(false);
    expect(isUnprocessedOutdoorReviewSignal({...reopened,changedAt:"2030-01-01T11:59:00.000Z"},[open,paused,consumedAgain],now)).toBe(false);
  });
  it("does not grant a recurrence on conflicting equal-time receipts or unknown receipt timing", () => {
    const reopened={...lead(),changedAt:"2030-01-01T11:50:00.000Z"};
    expect(isUnprocessedOutdoorReviewSignal(reopened,[event(),event({sourceSemanticKey:semantic(true)})],now)).toBe(false);
    expect(isUnprocessedOutdoorReviewSignal(reopened,[{...event({sourceSemanticKey:semantic(true)}),occurredAt:new Date(NaN)}],now)).toBe(false);
  });
  it("does not turn cosmetic semantic-key serialization into a new signal", () => {
    const fact=JSON.parse(JSON.parse(lead().semanticKey)[0]);
    const reordered=JSON.stringify([JSON.stringify(Object.fromEntries(Object.entries(fact).reverse()))]);
    expect(isUnprocessedOutdoorReviewSignal({...lead(),semanticKey:reordered},[],now)).toBe(false);
    expect(isUnprocessedOutdoorReviewSignal({...lead(),changedAt:"2030-01-01T11:59:00.000Z"},
      [event({sourceSemanticKey:reordered})],now)).toBe(false);
  });
  it("recognizes processed matching calendar reviews and ignores unrelated calendar evidence", () => {
    expect(isUnprocessedOutdoorReviewSignal(lead(), [event({ action: "reviewed_outdoor_calendar" })], now)).toBe(false);
    expect(isUnprocessedOutdoorReviewSignal(lead(), [{ ...event({ action: "reviewed_outdoor_calendar" }), evidenceUrl: null }], now)).toBe(true);
  });
  it("keeps legacy consumed keys closed and does not treat semantic-key migration as new evidence", () => {
    const legacy = event({ sourceSemanticKey: undefined });
    const withoutSemantic = { ...lead(), semanticKey: undefined };
    expect(isUnprocessedOutdoorReviewSignal(withoutSemantic, [legacy], now)).toBe(false);
    expect(isUnprocessedOutdoorReviewSignal({ ...withoutSemantic, changedAt: "2030-01-01T11:59:00.000Z" }, [legacy], now)).toBe(false);
    expect(isUnprocessedOutdoorReviewSignal(lead(), [legacy], now)).toBe(false);
    expect(isUnprocessedOutdoorReviewSignal(lead(), [{ ...legacy, occurredAt: new Date("2030-01-01T11:20:00.000Z") }], now)).toBe(true);
  });
  it.each([{ changedAt: null }, { changedAt: "invalid" }, { changedAt: "2030-01-01T12:00:00.001Z" },
    { changedAt: "2029-12-30T12:00:00.000Z" }, { evidenceKey: "unverified" }, { sourceWebsite: undefined }])
    ("does not grant a cooldown bypass for missing, stale or invalid evidence: %j", change => {
      expect(isUnprocessedOutdoorReviewSignal({ ...lead(), ...change }, [], now)).toBe(false);
    });
});

describe("scheduled outdoor signal handoff", () => {
  it("vetoes conflicting directory leads without losing other courses in a full roster",async()=>{
    const full=Array.from({length:100},(_,i)=>({...lead(),id:"c"+String(i).padStart(23,"0")}));
    const conflict={...full[0],url:"https://other.cps.golf/"};
    await scheduleOutdoorReviews(false,[...full,conflict]);
    const admitted=JSON.parse(mocks.due.mock.calls[0][1][0]) as Array<{id:string}>;
    expect(admitted.map(row=>row.id)).toEqual(full.slice(1).map(row=>row.id));
    await scheduleOutdoorReviews(false,[...full,lead()]);
    expect(JSON.parse(mocks.due.mock.calls[1][1][0])).toEqual([]);
  });
  it("consumes only the two spellings of the same numbered ForeUP tab",async()=>{
    const base="https://foreupsoftware.com/index.php/booking/12345";
    const key=(u:string)=>JSON.stringify(["CHECK_COURSE_IDENTITY",[u]]);
    for(const path of ["/789","/789/","","/","/0789","/789?other=1"]){
      const first=base+path+"#teetimes",next=base+path+"#/teetimes";
      const signal={...lead(),url:next,evidenceKey:key(next)};
      const consumed={...event({sourceEvidenceKey:key(first)}),evidenceUrl:first};
      expect(isUnprocessedOutdoorReviewSignal(signal,[consumed],now)).toBe(!["/789","/789/"].includes(path));
      if(path==="/789"){
        const stale={...signal,changedAt:"2030-01-01T11:55:00.000Z"};
        const legacy={...consumed,audit:{...consumed.audit,sourceSemanticKey:undefined}};
        expect(isUnprocessedOutdoorReviewSignal(stale,[legacy],now)).toBe(false);
        expect(isUnprocessedOutdoorReviewSignal(stale,[legacy],now,"2030-01-01T11:50:00.000Z")).toBe(true);
      }
    }
  });
  it("passes a recurring state through normal admission only after a different consumed state", async () => {
    const signal={...lead(),changedAt:"2030-01-01T11:50:00.000Z"};
    mocks.history.mockResolvedValue([
      {...event({sourceSemanticKey:semantic(true)}),occurredAt:new Date("2030-01-01T11:40:00.000Z")},
      {...event(),occurredAt:new Date("2030-01-01T11:00:00.000Z")},
    ]);
    await scheduleOutdoorReviews(false,[signal]);
    expect(JSON.parse(mocks.due.mock.calls[0][1][0])).toEqual([{...signal,unprocessed:true}]);
    expect(mocks.incident).not.toHaveBeenCalled();
    expect(mocks.event).not.toHaveBeenCalled();
  });
  it("passes only an unprocessed validated hint to the guarded selector and records its consumption", async () => {
    const signal = lead();
    mocks.due.mockImplementation(async (_sql: string, values: unknown[]) => {
      const hints = values.filter(value => typeof value === "string" && value.startsWith("[{")).map(value => JSON.parse(value as string))[0];
      expect(hints).toEqual([{ ...signal, unprocessed: true }]);
      return [{ id: "incident", courseId: id, name: signal.name, cycle: signal.cycle, revision: 8, monitoringRevision: 9,
        reason: "AUTOMATION_STALLED", now, lead: url, evidenceKey: signal.evidenceKey, semanticKey: signal.semanticKey,
        changedAt: new Date(changedAt), newSourceSignal: true }];
    });
    expect(await scheduleOutdoorReviews(true, [signal])).toHaveLength(1);
    expect(mocks.incident).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ revision: 8, cycle: 3,
      activeBatchId: null, activeRealSearchCount: 0, status: "NEEDS_HUMAN" }), data: expect.objectContaining({ cycle: 4 }) }));
    expect(mocks.event).toHaveBeenCalledWith({ data: expect.objectContaining({ eventType: "REVALIDATION_REQUESTED", evidenceUrl: url,
      audit: expect.objectContaining({ sourceEvidenceKey: signal.evidenceKey, sourceSemanticKey: signal.semanticKey,
        sourceChangedAt: changedAt, newSourceSignal: true, customerDataIncluded: false }) }) });
    const sql = mocks.due.mock.calls[0][0] as string;
    for (const guard of ['i."activeBatchId" is null', 'i."decisionAt" is null', 'i."resolvedAt" is null',
      'i.resolution is null', "t.status in ('ACTIVE','PAUSED')", "r.status='RUNNING'", "date_bin(interval '10 minutes'", "limit ?"])
      expect(sql).toContain(guard);
    expect(sql).not.toContain('hint."changedAt">i."updatedAt"');
    let balance=0;
    for(const token of sql.replace(/'(?:''|[^'])*'/gu,"''").match(/[()]/gu)??[]) {
      balance+=token==="("?1:-1;
      expect(balance).toBeGreaterThanOrEqual(0);
    }
    expect(balance).toBe(0);
  });
  it("does not repeat a consumed hint or bypass the batch admission lock", async () => {
    mocks.history.mockResolvedValue([event()]);
    await scheduleOutdoorReviews(false, [lead()]);
    const hints = JSON.parse(mocks.due.mock.calls[0][1][0]);
    expect(hints[0].unprocessed).toBe(false);
    expect(mocks.incident).not.toHaveBeenCalled(); expect(mocks.event).not.toHaveBeenCalled();
    mocks.lock.mockResolvedValue([{ ok: false }]);
    const before = mocks.due.mock.calls.length;
    expect(await scheduleOutdoorReviews(true, [lead()])).toEqual([]);
    expect(mocks.due).toHaveBeenCalledTimes(before);
  });
  it("fails closed on bounded history overflow without creating another fast signal", async () => {
    mocks.history.mockResolvedValue(Array.from({ length: 1001 }, () => ({ ...event(), evidenceUrl: "https://other.cps.golf/" })));
    await scheduleOutdoorReviews(false, [lead()]);
    const hints = JSON.parse(mocks.due.mock.calls[0][1][0]);
    expect(hints[0].unprocessed).toBe(false);
    expect(mocks.history).toHaveBeenCalledWith(expect.objectContaining({ take: 1001 }));
  });
  it("drops duplicate or unsafe hints instead of granting ambiguous source authority", async () => {
    await scheduleOutdoorReviews(false, [lead(), lead(), { ...lead(), id: "c999999999999999999999999", url: "https://user:private@example.cps.golf/" }]);
    expect(JSON.parse(mocks.due.mock.calls[0][1][0])).toEqual([]);
    expect(mocks.history).not.toHaveBeenCalled();
  });
});
