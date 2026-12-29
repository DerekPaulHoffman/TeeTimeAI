import { expect, it, vi } from "vitest";
import { loadOperatorSourceWatches } from "./source-watches";
import { outdoorWatchVersion } from "../automation/outdoor-watch";

it("selects the plan visible when the page started even if another sweep commits during the read", async () => {
  const now = new Date("2026-12-29T11:20:00Z");
  const active = { courseId:"venue", incidentId:"incident", cycle:2, revision:5,
    checked:+now-300000, next:+now+300000, reason:"DIRECTORY_SERVER_DENIED" };
  const plan = (offset:number) => ({ startedAt:new Date(+now+offset), completedAt:new Date(+now+offset),
    audit:{ rows:[active] } });
  const findFirst = vi.fn(async ({where}) => [plan(1), plan(-150000)]
    .find(r => !where.startedAt || r.startedAt <= where.startedAt.lte));
  const db = { automationRun:{findFirst} } as unknown as Parameters<typeof loadOperatorSourceWatches>[0];
  const rows = await loadOperatorSourceWatches(db,now);
  expect(rows.get("venue")).toEqual(active);
  expect(findFirst).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    where:{promptVersion:outdoorWatchVersion,status:"COMPLETED",outcome:"source_watch_planned",startedAt:{lte:now}},
    orderBy:[{startedAt:"desc"},{id:"desc"}],
  }));
  expect((await loadOperatorSourceWatches(db,new Date(+now+1800000))).size).toBe(0);
});
