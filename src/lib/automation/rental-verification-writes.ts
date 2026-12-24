import type { Prisma } from "@prisma/client";
import {isRetryableDiscoveryTransactionError} from "@/lib/course-discovery/service";

// Serialize the short ownership/commit sections in one process. The database
// remains authoritative across processes. Never enqueue provider work here.
export function rentalWrites(wait=(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms))) {
  let tail=Promise.resolve();
  return function write<T>(work:()=>Promise<T>) {
    const running=tail.then(async()=>{
      for(let attempt=0;;attempt++){
        try { return await work(); }
        catch(error){
          if(attempt>=4 || !isRetryableDiscoveryTransactionError(error)) throw error;
          await wait(20*2**attempt+Math.floor(Math.random()*30));
        }
      }
    });
    tail=running.then(()=>undefined,()=>undefined);
    return running;
  };
}

// Provider observations carry production timestamps. Compare with the live
// database clock in the transaction instead of trusting a workstation clock.
export async function verificationTime(tx:Pick<Prisma.TransactionClient,"$queryRaw">) {
  const [row]=await tx.$queryRaw<{now:Date}[]>`SELECT clock_timestamp() AS now`;
  if(!(row?.now instanceof Date) || !Number.isFinite(+row.now)) throw Error("VERIFICATION_CLOCK_UNAVAILABLE");
  return row.now;
}
