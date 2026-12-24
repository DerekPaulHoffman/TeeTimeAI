// @vitest-environment node
import {randomUUID} from "node:crypto";
import {expect,it} from "vitest";
import {prisma} from "@/lib/prisma";
import {acknowledgeReaderActivity,readReaderHeartbeatGapsSince,liveReaderBuildId,liveReaderVersion,readerHeartbeatGapVersion} from "./heartbeat-gap";

const url=process.env.SIMULATOR_TEST_DATABASE_URL;
it.skipIf(!url)("serializes live-build outages and rolls back acknowledgements when evidence cannot commit",async()=>{
  const target=new URL(url!);
  if (!["localhost","127.0.0.1","[::1]"].includes(target.hostname) || target.pathname!=="/simulator_preview" || url!==process.env.DATABASE_URL)
    throw Error("Use an isolated local simulator database");
  const where={readerVersion:liveReaderVersion,buildId:liveReaderBuildId};
  if (await prisma.localReaderAgent.count({where})) throw Error("Use an empty isolated live-reader fixture");
  const devices=["gap-test-"+randomUUID(),"gap-test-"+randomUUID()];
  const now=new Date(),later=new Date(+now+1000),old=new Date(+now-600000),runtime="a".repeat(40);
  const eventWhere={promptVersion:readerHeartbeatGapVersion,AND:[{audit:{path:["buildId"],equals:liveReaderBuildId}},
    {OR:[now,later].map(at=>({audit:{path:["resumedAt"],equals:at.toISOString()}}))}]};
  const input=(at:Date)=>({...where,now:at,previous:{...where,lastSeenAt:old}});
  const write=(deviceId:string,at:Date)=>(db:Parameters<Parameters<typeof acknowledgeReaderActivity>[1]>[0])=>
    db.localReaderAgent.upsert({where:{deviceId,OR:[{lastSeenAt:{lt:at}},
      {lastSeenAt:at,readerVersion:liveReaderVersion,buildId:liveReaderBuildId,capabilities:{equals:[]}}]},
      create:{deviceId,...where,capabilities:[],lastSeenAt:at},update:{...where,capabilities:[],lastSeenAt:at}});
  try {
    await prisma.localReaderAgent.createMany({data:devices.map(deviceId=>({deviceId,...where,capabilities:[],lastSeenAt:old}))});
    await Promise.all(devices.map(device=>acknowledgeReaderActivity(input(now),write(device,now),{runtime})));
    expect(await prisma.automationRun.count({where:eventWhere})).toBe(1);
    await acknowledgeReaderActivity(input(now),write(devices[0],now),{runtime});
    expect(await prisma.automationRun.count({where:eventWhere})).toBe(1);
    expect((await readReaderHeartbeatGapsSince(new Date(+now-1))).gap).toBe(true);

    await prisma.localReaderAgent.updateMany({where:{deviceId:{in:devices}},data:{lastSeenAt:old}});
    const failingDatabase={localReaderAgent:prisma.localReaderAgent,
      $transaction:(callback:(tx:unknown)=>Promise<unknown>,options:{timeout?:number})=>prisma.$transaction(tx=>callback({
        localReaderAgent:tx.localReaderAgent,$queryRaw:tx.$queryRaw.bind(tx),automationRun:{createMany:async()=>{throw Error("Injected gap evidence failure");}},
      }),options)} as unknown as NonNullable<Parameters<typeof acknowledgeReaderActivity>[2]>["database"];
    await expect(acknowledgeReaderActivity(input(later),write(devices[0],later),{runtime,acceptedAt:()=>later,database:failingDatabase}))
      .rejects.toThrow("Injected gap evidence failure");
    expect((await prisma.localReaderAgent.findUniqueOrThrow({where:{deviceId:devices[0]}})).lastSeenAt).toEqual(old);
    expect(await prisma.automationRun.count({where:eventWhere})).toBe(1);
    await acknowledgeReaderActivity(input(later),write(devices[0],later),{runtime,acceptedAt:()=>later});
    expect(await prisma.automationRun.count({where:eventWhere})).toBe(2);
  } finally {
    await prisma.automationRun.deleteMany({where:eventWhere});
    await prisma.localReaderAgent.deleteMany({where:{deviceId:{in:devices}}});
  }
},30000);
