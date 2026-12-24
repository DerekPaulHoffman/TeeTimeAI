import { constants, copyFileSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { verifySearchPackages } from "./verify-discovery-runtime-schema.mjs";

// Only the additions from the reviewed lock transition. No network, package
// scripts, deletion or replacement of the worker's existing dependencies.
const packages = ["bignumber.js", "data-uri-to-buffer", "extend", "fetch-blob",
  "fetch-blob/node_modules/web-streams-polyfill", "formdata-polyfill", "gaxios",
  "gaxios/node_modules/node-fetch", "gcp-metadata", "google-auth-library",
  "google-logging-utils", "json-bigint"];
const requireProof = value => { if (!value) throw Error("SEARCH_PACKAGES_UNAVAILABLE"); };
const read = file => JSON.parse(readFileSync(file, "utf8"));
const info = path => lstatSync(path, { throwIfNoEntry: false });

// A partial copy can resume only if every existing byte still matches.
export function checkPackageTree(source, destination, apply) {
  requireProof(info(source)?.isDirectory() && !relative(source, realpathSync.native(source)));
  if (!info(destination) && apply) mkdirSync(destination);
  const existing = info(destination);
  if (existing) requireProof(existing.isDirectory() && !relative(destination, realpathSync.native(destination)));
  const names = new Set(readdirSync(source));
  if (existing) requireProof(readdirSync(destination).every(name => names.has(name)));
  for (const name of names) {
    const from = join(source, name), to = join(destination, name);
    const entry = lstatSync(from);
    if (entry.isDirectory()) checkPackageTree(from, to, apply);
    else {
      requireProof(entry.isFile() && entry.nlink === 1);
      if (!info(to) && apply) copyFileSync(from, to, constants.COPYFILE_EXCL);
      const current = info(to);
      if (current) requireProof(current.isFile() && current.nlink === 1 && readFileSync(to).equals(readFileSync(from)));
    }
  }
}

function install(oldHead, version, runtimeRoot, mode, ...extra) {
  requireProof(!extra.length && ["--inspect", "--apply"].includes(mode) &&
    [oldHead,version].every(v => /^[a-f0-9]{40}$/.test(v)) && verifySearchPackages(oldHead, version, runtimeRoot));
  const source = fileURLToPath(new URL("../../", import.meta.url));
  const installed = read(join(source,"node_modules",".package-lock.json")).packages;
  const expected = read(join(source,"package-lock.json")).packages;
  for (const root of [source, runtimeRoot]) {
    const modules = join(root,"node_modules");
    requireProof(info(modules)?.isDirectory() && !relative(modules,realpathSync.native(modules)));
  }
  for (const name of packages) {
    const path = "node_modules/" + name, record = expected[path], match = installed[path];
    const manifest = read(join(source,path,"package.json"));
    requireProof(record?.integrity && match?.integrity === record.integrity && record.version === match.version &&
      manifest.version === record.version && manifest.name === name.split("/").at(-1) && !record.hasInstallScript);
  }
  for (const apply of mode === "--apply" ? [false,true] : [false]) {
    for (const name of packages.filter(pkg => !pkg.includes("/"))) {
      checkPackageTree(join(source,"node_modules",name),join(runtimeRoot,"node_modules",name),apply);
    }
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { install(...process.argv.slice(2)); console.log("REVIEWED_PACKAGE_TREE_READY"); }
  catch { process.exitCode = 1; }
}
