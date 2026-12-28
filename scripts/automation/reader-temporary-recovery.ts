import { execFile } from "node:child_process";
import { lstat, readdir, readFile, realpath, rename, rm, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { readerDirectoryIdentity, readerRegistry } from "../../src/lib/course-discovery/reader-temporary";

const minAge=30*60_000;
const name=/^tee-time-(?:public-browser|calendar)-[a-zA-Z0-9]{6}$/u;
const lease=/^([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})\.([1-9]\d{0,9})\.lease$/u;
const record=z.object({name:z.string().regex(name),owner:z.number().int().positive().max(2147483647),
  identity:z.string().regex(/^\d+\/\d+\/\d+$/u),created:z.number().int().positive()}).strict();

// A live PID, including a reused one, is always protected. No signal is sent.
function exited(pid:number) {
  try { process.kill(pid,0); return false; }
  catch(error) { return (error as NodeJS.ErrnoException).code==="ESRCH"; }
}

// A child can outlive its Node owner. Emit only matching temporary basenames,
// never the command lines. If inventory is incomplete, leave the files alone.
async function readerChildren() {
  const root=process.env.SystemRoot;
  if(process.platform!=="win32" || !root) throw Error("NO_PROCESS_INVENTORY");
  const script=`
    $ErrorActionPreference='Stop'
    $processes=Get-CimInstance Win32_Process -Filter "Name='chrome.exe' OR Name='chromium.exe' OR Name='msedge.exe' OR Name='headless_shell.exe' OR Name='chrome-headless-shell.exe' OR Name='chrome_crashpad_handler.exe' OR Name='SimulatorCalendarChrome.exe' OR Name='csc.exe'"
    foreach($p in $processes) {
      if([string]::IsNullOrWhiteSpace($p.CommandLine)){throw 'Unknown child'}
      foreach($m in [regex]::Matches($p.CommandLine,'(?i)tee-time-(?:public-browser|calendar)-[a-z0-9]{6}')){
        [Console]::WriteLine($m.Value)
      }
    }
    [Console]::WriteLine('complete')
  `;
  const {stdout}=await promisify(execFile)(join(root,"System32","WindowsPowerShell","v1.0","powershell.exe"),
    ["-NoProfile","-NonInteractive","-Command",script],{windowsHide:true,timeout:7000,maxBuffer:32768,
      env:{SystemRoot:root,windir:root,TEMP:tmpdir(),TMP:tmpdir(),NODE_ENV:"production"}});
  const result=stdout.trim().toLowerCase().split(/\r?\n/u);
  if(result.pop()!=="complete" || !result.every(v=>name.test(v))) throw Error("UNKNOWN_READER_CHILDREN");
  return new Set(result);
}

async function inertTree(directory:string,cutoff:number) {
  const queue=[directory];
  let budget=4000;
  while(queue.length) {
    const path=queue.pop()!;
    const stat=await lstat(path);
    if(--budget<0 || stat.mtimeMs>cutoff || stat.isSymbolicLink()) return false;
    if(stat.isDirectory()) {
      if(await realpath(path)!==path) return false;
      const children=await readdir(path);
      if(children.length+queue.length>budget) return false;
      for(const child of children) queue.push(join(path,child));
    } else if(!stat.isFile() || stat.nlink!==1) return false;
  }
  return true;
}

async function readReceipt(path:string,cutoff:number) {
  const stat=await lstat(path);
  if(!stat.isFile() || stat.nlink!==1 || stat.size>512 || stat.mtimeMs>cutoff) return null;
  const parsed=record.parse(JSON.parse(await readFile(path,"utf8")));
  return parsed.created<=cutoff && exited(parsed.owner)?parsed:null;
}

// Two concurrent callers in one process would share the same claim filename.
// Separate processes coordinate by claiming the receipt with their own PID.
const sweeping=new Set<string>();
// Only the released, scheduled verification companion runs this sweep. No
// enumeration of user profiles or adoption of unregistered legacy directories.
export async function recoverReaderTemporary(parent=tmpdir(),now=Date.now(),inventory=readerChildren) {
  const root=await realpath(parent),cutoff=now-minAge;
  let registry:string;
  try {registry=await readerRegistry(root,false);}
  catch(error) {if((error as NodeJS.ErrnoException).code==="ENOENT") return 0; throw error;}
  if(sweeping.has(registry)) return 0;
  sweeping.add(registry);
  try {return await sweep(root,registry,now,cutoff,inventory);}
  finally {sweeping.delete(registry);}
}

async function sweep(root:string,registry:string,now:number,cutoff:number,inventory:typeof readerChildren) {
  const files=await readdir(registry);
  let removed=0,checks=0;
  // Rotate past malformed receipts and protected owners. A single run has a
  // small cap even if many workers were interrupted at once.
  const start=Math.floor(now/600000)%Math.max(1,files.length);
  for(let i=0;i<Math.min(48,files.length) && checks<3;i++) {
    const file=files[(i+start)%files.length],match=lease.exec(file);
    if(!match || !exited(Number(match[2]))) continue;
    try {
      const path=join(registry,file),saved=await readReceipt(path,cutoff);
      if(!saved) continue;
      const directory=join(root,saved.name),marker=join(directory,".reader-"+match[1]);
      try {
        if(await readerDirectoryIdentity(directory)!==saved.identity) continue;
      } catch(error) {
        if((error as NodeJS.ErrnoException).code==="ENOENT" && await readerRegistry(root,false)===registry) await unlink(path);
        continue;
      }
      const mark=await lstat(marker,{bigint:true});
      if(!mark.isFile() || mark.size!==0n || mark.nlink!==1n) continue;
      checks++;
      if(!await inertTree(directory,cutoff)) continue;
      if((await inventory()).has(saved.name.toLowerCase())) continue;
      if(await readerRegistry(root,false)!==registry || !exited(saved.owner)) continue;
      // Atomic claim. If we crash here a later sweep can recover the claim
      // after our PID exits, without a second lock or a new folder.
      const claimed=join(registry,match[1]+"."+process.pid+".lease");
      await rename(path,claimed);
      const live=await readReceipt(claimed,cutoff);
      if(live?.identity!==saved.identity || live.name!==saved.name || live.owner!==saved.owner ||
         await readerDirectoryIdentity(directory)!==saved.identity ||
         (await lstat(marker,{bigint:true})).ino!==mark.ino || !await inertTree(directory,cutoff)) continue;
      await rm(directory,{recursive:true,force:false});
      await unlink(claimed);
      removed++;
    } catch { /* Missing, in use, or unverifiable. Never block other venues. */ }
  }
  return removed;
}
