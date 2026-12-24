import { createHash } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { reviewedSearchPackages, verifySearchPackages, verifyAddedCommands, verifyRuntimeFiles } from "../verify-discovery-runtime-schema.mjs";

const before = { scripts: { start: "run" }, dependencies: { lib: "2" } };
const after = { ...before, scripts: { ...before.scripts, "automation:audit": "audit" } };
const migration = "20300101090000_extra_column";
const entries = ["M\tpackage.json", "M\tprisma/schema.prisma", "A\tprisma/migrations/" + migration + "/migration.sql"];
const sql = "ALTER TABLE example ADD COLUMN extra text;\n";
const checksum = text => createHash("sha256").update(text).digest("hex");
const record = { migration_name: migration, finished_at: new Date(), rolled_back_at: null, checksum: checksum(sql) };
const verify = (files = entries, rows = [record], pkg = after) => verifyRuntimeFiles(before, pkg, files, () => sql, rows);

test("reviewed search additions require four pinned blobs and unchanged installed reader packages", () => {
  const blobs = ["b18c04f0c2541032ff4a9e1f10d979973b43be50", "550ce37c78f9633c948e8e84aef2d156816a37bf",
    "d432f1e0174ebbc22d8ddb980b8a974ed0473993", "ff23ef57b310688b264ee6620d15eb00d1742bdc"];
  const changes = ["M\tpackage-lock.json", "M\tpackage.json"];
  const lock = new Proxy({}, { get: () => ({ version: "1.0.0" }) });
  const installed = name => ({ name, version:"1.0.0" });
  const evidence = { changes, blobs, before: lock, after: lock, installed };
  assert.equal(reviewedSearchPackages(evidence), true);
  for (const index of blobs.keys()) {
    assert.equal(reviewedSearchPackages({ ...evidence, blobs: blobs.with(index, "a".repeat(40)) }), false);
  }
  for (const files of [changes.slice(1), [...changes, "M\tprisma/schema.prisma"],
    [...changes, "M\ttools/local-chrome-reader/manifest.json"]]) {
    assert.equal(reviewedSearchPackages({ ...evidence, changes:files }), false);
  }
  for (const change of [{after:{}}, {before:{}}, {installed:()=>null}, {installed:name=>({name,version:"2.0.0"})},
    {installed:name=>name==="@openai/codex"?{name:"alias", version:"1.0.0"}:installed(name)}]) {
    assert.equal(reviewedSearchPackages({ ...evidence, ...change }), false);
  }
  assert.equal(verifySearchPackages("a".repeat(40), "b".repeat(40), "relative"), false);
  assert.equal(verifySearchPackages("HEAD", "b".repeat(40), process.cwd()), false);
});

test("new operator commands alone require no migration and cannot authorize other changes", () => {
  const files = ["M\tpackage.json"];
  assert.equal(verifyAddedCommands(before, after, files), true);
  assert.equal(verifyAddedCommands(before, before, files), false);
  assert.equal(verify(files), false);
  for (const extra of ["M\tpackage-lock.json", ...entries.slice(1), "A\tprisma/seed.ts"]) {
    assert.equal(verifyAddedCommands(before, after, [...files, extra]), false);
  }
  for (const pkg of [{ ...after, dependencies: {} }, { ...after, type: "module" },
    { ...after, scripts: { ...after.scripts, start: "changed" } },
    { ...after, scripts: { ...after.scripts, postinstall: "run" } },
    { ...after, scripts: { ...after.scripts, "automation:bad": null } },
    { ...after, scripts: { "automation:report": "run", "seo:audit": "audit" } }]) {
    assert.equal(verifyAddedCommands(before, pkg, files), false);
  }
});

test("worker refresh requires every new migration to be complete and identical, allowing Windows line endings", () => {
  assert.equal(verify(), true);
  assert.equal(verify(entries, [{ ...record, checksum: checksum(sql.replace("\n", "\r\n")) }]), true);
  for (const rows of [[], [record, record], [{ ...record, finished_at: null }], [{ ...record, rolled_back_at: new Date() }],
    [{ ...record, checksum: checksum("unrelated") }], [{ ...record, migration_name: "other" }]]) {
    assert.equal(verify(entries, rows), false);
  }
});

test("worker refresh cannot change dependencies, existing scripts, the installed reader or past migrations", () => {
  for (const extra of ["M\ttools/local-chrome-reader/manifest.json", "M\tpackage-lock.json",
    "M\tprisma/migrations/20290101090000_initial/migration.sql", "A\tprisma/seed.ts"]) {
    assert.equal(verify([...entries, extra]), false);
  }
  assert.equal(verify(entries.slice(0, 2)), false);
  assert.equal(verify(entries.slice(2)), false);
  for (const pkg of [{ ...after, dependencies: { lib: "3" } }, { ...after, scripts: { start: "other" } },
    { ...after, scripts: { ...after.scripts, postinstall: "other" } }]) assert.equal(verify(entries, [record], pkg), false);
});
