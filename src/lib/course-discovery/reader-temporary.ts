import { randomUUID } from "node:crypto";
import { lstat, mkdir, mkdtemp, realpath, rm, rmdir, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";

// The Windows launcher only accepts direct children of TEMP. Keep ownership
// outside Chrome's profile so an abandoned profile cannot nominate a target.
export async function readerRegistry(parent:string,create:boolean) {
  const root=await realpath(parent), registry=join(root,"tee-time-reader-leases-v1");
  if(create) await mkdir(registry,{recursive:true,mode:0o700});
  if(!(await lstat(registry)).isDirectory() || await realpath(registry)!==registry)
    throw Error("UNSAFE_READER_REGISTRY");
  return registry;
}

export async function readerDirectoryIdentity(directory:string) {
  const info=await lstat(directory,{bigint:true});
  if(!info.isDirectory() || info.ino===0n || info.birthtimeNs<=0n ||
     await realpath(directory)!==join(await realpath(dirname(directory)),basename(directory)))
    throw Error("UNSAFE_READER_DIRECTORY");
  return [info.dev,info.ino,info.birthtimeNs].join("/");
}

export async function createReaderTemporary(kind:"public-browser"|"calendar",parent=resolve(tmpdir()),track=process.platform==="win32") {
  const prefix="tee-time-"+kind+"-";
  const registry=track?await readerRegistry(parent,true):null;
  const directory=await mkdtemp(join(parent,prefix));
  const token=randomUUID(), receipt=registry && join(registry,token+"."+process.pid+".lease");
  let identity:string|undefined;
  try {
    if(receipt) {
      identity=await readerDirectoryIdentity(directory);
      await writeFile(receipt,JSON.stringify({name:basename(directory),owner:process.pid,identity,created:Date.now()}),
        {flag:"wx",mode:0o600});
    }
  } catch(error) {
    // Nothing has been launched yet. Only remove the new empty directory.
    await rmdir(directory).catch(()=>{});
    throw error;
  }
  if(receipt) {
    try {
      await writeFile(join(directory,".reader-"+token),"",{flag:"wx",mode:0o600});
    } catch(error) {
      await rmdir(directory).then(()=>unlink(receipt)).catch(()=>{});
      throw error;
    }
  }
  let cleaning:Promise<void>|undefined;
  const cleanup=()=>cleaning??=(async()=>{
    if(dirname(directory)!==parent || !basename(directory).startsWith(prefix) ||
       identity && await readerDirectoryIdentity(directory)!==identity) throw Error("UNSAFE_READER_DIRECTORY");
    await rm(directory,{recursive:true,force:true,maxRetries:5,retryDelay:100});
    if(receipt && registry===await readerRegistry(parent,false)) await unlink(receipt);
  })();
  return {directory,cleanup};
}
