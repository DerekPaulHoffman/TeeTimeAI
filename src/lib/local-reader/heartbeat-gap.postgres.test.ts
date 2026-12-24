// @vitest-environment node
import {createHash,randomUUID} from "node:crypto";
import {expect,it} from "vitest";
import {prisma} from "@/lib/prisma";
import {acknowledgeReaderActivity,readReaderHeartbeatGapsSince,readReaderProgress,liveReaderBuildId,liveReaderVersion,readerHeartbeatGapVersion} from "./heartbeat-gap";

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

it.skipIf(!url)("joins the signed upgrade to one device and cannot reuse the proof on a later tick",async()=>{
  const target=new URL(url!);
  if (target.hostname!=="127.0.0.1" || target.pathname!=="/simulator_preview" || url!==process.env.DATABASE_URL)
    throw Error("Use an isolated local simulator database");
  const deviceId="switch-"+randomUUID();
  const readerDeviceDigest=createHash("sha256").update("signed-reader-device:"+deviceId).digest("hex");
  const old={readerVersion:"1.10.0",buildId:"chrome-extension-1.10.0",lastSeenAt:new Date(Date.now()-15000)};
  const current={readerVersion:liveReaderVersion,buildId:liveReaderBuildId,lastSeenAt:new Date()};
  const anchor={readerDeviceDigest,chrome:+old.lastSeenAt,readerBuildId:old.buildId,readerGapCheckedAt:+old.lastSeenAt};
  const where={promptVersion:"signed-reader-transition-v1",audit:{path:["device"],equals:readerDeviceDigest}};
  try {
    await prisma.localReaderAgent.create({data:{deviceId,...old,capabilities:[]}});
    await acknowledgeReaderActivity({...current,deviceId,now:current.lastSeenAt,previous:old},
      tx=>tx.localReaderAgent.update({where:{deviceId},data:current}),{runtime:"a".repeat(40)});
    const saved=await prisma.automationRun.findFirstOrThrow({where});
    expect(JSON.stringify(saved.audit)).not.toContain(deviceId);
    const snapshot=await readReaderProgress(anchor);
    expect(snapshot).toMatchObject({readerDeviceDigest,gap:false,readerUpgradeId:saved.id});
    expect(await readReaderProgress({...anchor,readerDeviceDigest:undefined}))
      .toMatchObject({gap:true,unverifiedTransition:true,readerUpgradeId:undefined});
    const next=await readReaderProgress({...anchor,chrome:snapshot.chrome,readerBuildId:liveReaderBuildId,
      readerGapCheckedAt:snapshot.checkedAt,readerTransitionIds:snapshot.readerTransitionIds});
    expect(next).toMatchObject({gap:false,readerUpgradeId:undefined});
  } finally {
    await prisma.automationRun.deleteMany({where});
    await prisma.localReaderAgent.deleteMany({where:{deviceId}});
  }
},30000);
