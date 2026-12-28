// @vitest-environment node
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createReaderTemporary, readerRegistry } from "./reader-temporary";
import { recoverReaderTemporary } from "../../../scripts/automation/reader-temporary-recovery";

let root:string;
const prefix="tee-reader-fixture-";
const later=()=>Date.now()+31*60_000;
const idle=async()=>new Set<string>();
beforeEach(async()=>{root=await mkdtemp(join(resolve(tmpdir()),prefix));});
afterEach(async()=>{
  if(dirname(root)===resolve(tmpdir()) && basename(root).startsWith(prefix)) await rm(root,{recursive:true,force:true});
});

// This child creates only test-owned directories. An abrupt exit leaves both
// a profile and a launcher without running the usual cleanup callbacks.
async function crash() {
  const source=`
    const {createReaderTemporary}=require("./src/lib/course-discovery/reader-temporary.ts");
    Promise.all(["public-browser","calendar"].map(k=>createReaderTemporary(k,process.argv[1],true)))
      .then(()=>process.exit(43)).catch(()=>process.exit(44));`;
  const code=await new Promise<number|undefined>((done)=>{
    execFile(process.execPath,["--import","tsx","-e",source,root],{windowsHide:true,timeout:15000},e=>done(Number(e?.code)));
  });
  expect(code).toBe(43);
  const names=await readdir(root);
  return ["public-browser","calendar"].map(kind=>join(root,names.find(s=>s.startsWith("tee-time-"+kind+"-"))!));
}

it("reclaims only crashed workers while independent workers stay active",async()=>{
  const [profile,launcher]=await crash();
  const live=await Promise.all(["calendar","public-browser"].map(k=>createReaderTemporary(k as "calendar"|"public-browser",root,true)));
  const historical=join(root,"tee-time-public-browser-LEGACY");
  await mkdir(historical);
  const probe=vi.fn(idle);
  expect(await recoverReaderTemporary(root,Date.now(),probe)).toBe(0);
  expect(probe).not.toHaveBeenCalled();
  const sweep=()=>recoverReaderTemporary(root,later(),idle);
  const counts=await Promise.all([sweep(),sweep()]);
  expect(counts.sort()).toEqual([0,2]);
  expect([profile,launcher].some(existsSync)).toBe(false);
  expect(existsSync(historical)).toBe(true);
  expect(live.every(v=>existsSync(v.directory))).toBe(true);
  await Promise.all(live.flatMap(v=>[v.cleanup(),v.cleanup()]));
  expect(await readdir(await readerRegistry(root,false))).toEqual([]);
},25000);

it("defers on incomplete process evidence or surviving children and retries when idle",async()=>{
  const paths=await crash();
  expect(await recoverReaderTemporary(root,later(),async()=>{throw Error("Unknown process owner");})).toBe(0);
  expect(await recoverReaderTemporary(root,later(),async()=>new Set(paths.map(p=>basename(p).toLowerCase())))).toBe(0);
  expect(paths.every(existsSync)).toBe(true);
  expect(await recoverReaderTemporary(root,later(),idle)).toBe(2);
},25000);

it("preserves an unrelated replacement directory, symlink targets and malformed receipts",async()=>{
  const [profile,launcher]=await crash(),registry=await readerRegistry(root,false);
  const kept=join(root,"keep");
  await rename(profile,kept);
  await mkdir(profile);
  await writeFile(join(profile,"leave.txt"),"mine");
  await symlink(kept,join(launcher,"link"),"junction");
  const fake=join(registry,"abcd0000-0000-0000-0000-000000000000.2000000000.lease");
  await writeFile(fake,JSON.stringify({name:"../keep",owner:2000000000,created:1,identity:"1/1/1"}));
  expect(await recoverReaderTemporary(root,later(),idle)).toBe(0);
  expect(await readFile(join(profile,"leave.txt"),"utf8")).toBe("mine");
  expect([launcher,kept,fake].every(existsSync)).toBe(true);
},25000);

it("cannot mistake a reused PID or an existing live cleaner for a dead one",async()=>{
  await crash();
  const registry=await readerRegistry(root,false);
  for(const file of await readdir(registry)) {
    const [token]=file.split(".");
    await rename(join(registry,file),join(registry,token+"."+process.pid+".lease"));
  }
  const probe=vi.fn(idle);
  expect(await recoverReaderTemporary(root,later(),probe)).toBe(0);
  expect(probe).not.toHaveBeenCalled();
},25000);

it.runIf(process.platform==="win32")("checks the actual Windows process inventory after a test crash",async()=>{
  const paths=await crash();
  expect(await recoverReaderTemporary(root,later())).toBe(2);
  expect(paths.some(existsSync)).toBe(false);
},35000);
