import { expect, it, vi } from "vitest";
import { loadOperatorSourceWatches } from "./source-watches";
import { outdoorWatchVersion } from "../automation/outdoor-watch";
import { sourceObservation, sourceEvidenceVersion } from "../automation/outdoor-source-evidence";

it("selects the plan visible when the page started even if another sweep commits during the read", async () => {
  const now = new Date("2026-12-29T11:20:00Z");
  const active = { courseId:"venue", incidentId:"incident", cycle:2, revision:5,
    checked:+now-300000, next:+now+300000, reason:"DIRECTORY_SERVER_DENIED" };
  const plan = (offset:number) => ({ startedAt:new Date(+now+offset), completedAt:new Date(+now+offset),
    audit:{ rows:[active] } });
  const findFirst = vi.fn(async ({where}) => [plan(1), plan(-150000)]
    .find(r => !where.startedAt || r.startedAt <= where.startedAt.lte));
  const venue = { id:active.courseId, name:"Municipal Golf", updatedAt:new Date(+now-360000),
    incidentId:active.incidentId, cycle:active.cycle, revision:active.revision };
  const receipt = sourceObservation(venue, { kind:"directoryProbe", url:"https://parks.omaha.gov/golf-course/",
    reason:"DIRECTORY_SERVER_DENIED", job:"reader", observed:active.checked-1000, readerResult:"NO_RESULT", httpStatus:403 },
    active.checked,active.next,"a".repeat(40))!;
  const findMany = vi.fn().mockResolvedValue([receipt]);
  const db = { automationRun:{findFirst,findMany} } as unknown as Parameters<typeof loadOperatorSourceWatches>[0];
  const rows = await loadOperatorSourceWatches(db,now,[venue]);
  expect(rows.get("venue")).toEqual(active);
  expect(findFirst).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    where:{promptVersion:outdoorWatchVersion,status:"COMPLETED",outcome:"source_watch_planned",startedAt:{lte:now}},
    orderBy:[{startedAt:"desc"},{id:"desc"}],
  }));
  expect((await loadOperatorSourceWatches(db,new Date(+now+1800000),[venue])).size).toBe(0);
  expect(findMany).toHaveBeenCalledTimes(1);
});

it("loads evidence in one bounded read and excludes missing, rebound and stale findings", async () => {
  const now = new Date("2026-12-29T11:20:00Z");
  const checked = +now-300000, next = +now+300000;
  const venues = ["phone","walk","missing","edited","rebound","outside"].map(id => ({
    id, name:id, updatedAt:new Date(checked-60000), incidentId:"incident-"+id, cycle:1, revision:3,
  }));
  const receipts = venues.map(c => sourceObservation(c, { kind:"official", url:"https://example.org/",
    reason:c.id==="walk"?"WALK_IN":"PHONE" }, checked,next,"a".repeat(40))!);
  const rows = receipts.map(({audit:a}) => ({courseId:a.courseId, incidentId:a.incidentId, cycle:a.cycle,
    revision:a.courseId==="rebound"?4:a.revision, reason:a.source.reason, checked, next}));
  const findFirst = vi.fn().mockResolvedValue({completedAt:now, audit:{rows}});
  const findMany = vi.fn().mockResolvedValue(receipts.filter(r => r.audit.courseId!=="missing"));
  const db = { automationRun:{findFirst,findMany} } as unknown as Parameters<typeof loadOperatorSourceWatches>[0];
  const courses = venues.slice(0,-1).map(c => c.id==="edited" ? {...c, updatedAt:now} : c);
  const watches = await loadOperatorSourceWatches(db,now,courses);
  expect([...watches.keys()].sort()).toEqual(["phone","walk"]);
  expect(findMany).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    where:expect.objectContaining({promptVersion:sourceEvidenceVersion,status:"COMPLETED",outcome:"source_observed"}),
  }));
  expect(findMany.mock.calls[0][0].where.id.in).not.toContain(receipts.at(-1)!.id);
});
