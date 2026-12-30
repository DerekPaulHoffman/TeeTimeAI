// @vitest-environment node
import {expect,it,vi} from "vitest";
import {calendars,venueClock} from "@/lib/simulators/browser-calendar";
import {enrollReviewedCalendars} from "./responder-calendar-enrollment";

const sha="a".repeat(40);
function fixture() {
  const rows=(["berlin","concord"] as const).map(id=>({
    id,courseId:"parent-"+id,course:{timeZone:venueClock},kind:"SIMULATOR",active:true,publicAccessStatus:"PUBLIC",
    providerMetadata:null,monitoringState:"UNKNOWN",monitoringMode:"AUTOMATIC",verifiedAt:new Date(Date.now()-60000),
    bookingUrl:calendars[id].booking,evidenceUrl:calendars[id].booking,monitoringRevision:1,updatedAt:new Date(),
    supportedDurationsMinutes:[],automationEligibility:"UNKNOWN",
  }));
  const reader=vi.fn().mockResolvedValue({offeringId:"existing"});
  const candidates=vi.fn().mockResolvedValue(rows);
  const findFirst=vi.fn().mockImplementation(({where})=>rows.find(row=>row.id===where.id));
  const update=vi.fn(),create=vi.fn(),owners=vi.fn().mockResolvedValue([]);
  const tx={courseOffering:{findFirst,update},automationRun:{findMany:owners,create}};
  const transaction=vi.fn().mockImplementation(action=>action(tx));
  const db={simulatorCalendar:{findFirst:reader},courseOffering:{findMany:candidates},$transaction:transaction};
  const enabled=vi.fn().mockReturnValue(true);
  const run=()=>enrollReviewedCalendars(db as unknown as Parameters<typeof enrollReviewedCalendars>[0],
    rows.map(r=>r.id),sha,enabled);
  return {run,rows,reader,candidates,findFirst,update,owners,create,transaction,enabled};
}

it("keeps the second calendar moving without retrying an uncertain first transaction",async()=>{
  const f=fixture();
  f.transaction.mockRejectedValueOnce(Error("uncertain commit"));
  await expect(f.run()).rejects.toThrow("could not be confirmed");
  expect(f.transaction).toHaveBeenCalledTimes(2);
  expect(f.transaction.mock.calls[1][1]).toEqual({isolationLevel:"Serializable",timeout:10000});
  expect(f.update).toHaveBeenCalledOnce();
  expect(f.update.mock.calls[0][0]).toMatchObject({where:{id:"concord",monitoringRevision:1},
    data:{monitoringState:"VERIFYING",monitoringRevision:{increment:1},providerMetadata:{calendar:"concord"}}});
  expect(f.create).toHaveBeenCalledOnce();
  expect(f.create.mock.calls[0][0]).toMatchObject({data:{outcome:"calendar_enrolled",runtimeVersion:sha,
    audit:{offeringId:"concord"}}});
});

it("rechecks owners, demand, due date, identity and revision in the serializable transaction",async()=>{
  const f=fixture();
  f.owners.mockResolvedValueOnce([{audit:{state:"BOUND"}}]);
  f.findFirst.mockResolvedValueOnce(f.rows[0]).mockResolvedValueOnce({...f.rows[1],bookingUrl:calendars.berlin.booking});
  await f.run();
  const {where}=f.candidates.mock.calls[0][0];
  expect(where).toMatchObject({course:{OR:[{supportIncident:null},{supportIncident:{activeBatchId:null}}]},
    preferences:{none:{teeSearch:{status:{in:["ACTIVE","PAUSED"]}}}},
    simulatorSupportIncident:{resolvedAt:null,OR:[{retryAt:null},{retryAt:{lte:expect.any(Date)}}]},
    observationToken:null,publicCalendar:null,discoveryJobs:{none:{activeTargetKey:{not:null}}}});
  expect(f.findFirst.mock.calls[0][0].where).toEqual({...where,id:"berlin",courseId:"parent-berlin",
    updatedAt:f.rows[0].updatedAt,monitoringRevision:1});
  expect(f.owners).toHaveBeenCalledTimes(2);
  expect(f.update).not.toHaveBeenCalled();
  expect(f.create).not.toHaveBeenCalled();
});

it("requires a current release reader and stops if the responder pauses mid-check",async()=>{
  const f=fixture();
  f.reader.mockResolvedValueOnce(null);
  await f.run();
  expect(f.reader.mock.calls[0][0].where).toMatchObject({readerVersion:sha,failure:null,
    observedAt:{gt:expect.any(Date),lte:expect.any(Date)}});
  expect(f.candidates).not.toHaveBeenCalled();
  f.enabled.mockReturnValueOnce(true).mockReturnValue(false);
  await f.run();
  expect(f.transaction).toHaveBeenCalledOnce();
  expect(f.update).not.toHaveBeenCalled();
  expect(f.create).not.toHaveBeenCalled();
});
