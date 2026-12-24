// @vitest-environment node
import {randomUUID} from "node:crypto";
import {expect,it} from "vitest";
import {prisma} from "@/lib/prisma";
import {recordDispatchOwnerGap,readOwnerGapsSince,ownerGapVersion} from "./responder-progress-owner-gaps";
import {workerRecoveryGraceMs} from "./responder-worker-health";

const url=process.env.SIMULATOR_TEST_DATABASE_URL;
it.skipIf(!url)("commits overdue evidence before its report watermark and rolls it back with failed source retirement",async()=>{
  const target=new URL(url!);
  if(!["localhost","127.0.0.1","[::1]"].includes(target.hostname) || target.pathname!=="/simulator_preview" || url!==process.env.DATABASE_URL)
    throw Error("Use an isolated local simulator database");
  const ids=["owner-gap-test-"+randomUUID(),"owner-gap-test-"+randomUUID()],now=new Date();
  const deadline=new Date(+now-workerRecoveryGraceMs-60000),audit={schemaVersion:1,state:"CONSUMED",
    simulatorClaim:{leaseExpiresAt:deadline.toISOString()}};
  const evidence={promptVersion:ownerGapVersion,OR:ids.map(ownerId=>({audit:{path:["ownerId"],equals:ownerId}}))};
  try {
    await prisma.automationRun.createMany({data:ids.map(id=>({id,promptVersion:"course-support-course-dispatch-v1",audit,
      status:"RUNNING",startedAt:new Date(+deadline-60000)}))});
    await Promise.all([0,1].map(()=>prisma.$transaction(tx=>recordDispatchOwnerGap(tx,ids[0],audit,deadline,now))));
    expect(await prisma.automationRun.count({where:evidence})).toBe(1);
    const first=await readOwnerGapsSince(new Date(+now-1000));expect(first.gap).toBe(true);
    expect((await readOwnerGapsSince(new Date(first.checkedAt),first.gapId??undefined)).gap).toBe(false);

    await expect(prisma.$transaction(async tx=>{
      await recordDispatchOwnerGap(tx,ids[1],audit,deadline,now);
      await tx.automationRun.update({where:{id:ids[1]},data:{status:"COMPLETED",completedAt:new Date()}});
      throw Error("Injected source retirement failure");
    })).rejects.toThrow("Injected source retirement failure");
    expect(await prisma.automationRun.count({where:evidence})).toBe(1);
    expect((await prisma.automationRun.findUniqueOrThrow({where:{id:ids[1]}})).status).toBe("RUNNING");

    let release!:()=>void,ready!:()=>void;
    const proceed=new Promise<void>(resolve=>{release=resolve;}),accepted=new Promise<void>(resolve=>{ready=resolve;});
    const writer=prisma.$transaction(async tx=>{
      await recordDispatchOwnerGap(tx,ids[1],audit,deadline,now);ready();await proceed;
      await tx.automationRun.update({where:{id:ids[1]},data:{status:"COMPLETED",completedAt:new Date()}});
    },{timeout:10000});
    await accepted;
    const report=readOwnerGapsSince(new Date(first.checkedAt),first.gapId??undefined);
    release();await writer;
    expect((await report).gap).toBe(true);
  } finally {
    await prisma.automationRun.deleteMany({where:evidence});
    await prisma.automationRun.deleteMany({where:{id:{in:ids}}});
  }
},30000);
