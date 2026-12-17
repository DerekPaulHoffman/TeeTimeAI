import { createHash } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { verifyRuntimeFiles } from "../verify-discovery-runtime-schema.mjs";

const before = { scripts: { start: "run" }, dependencies: { lib: "2" } };
const after = { ...before, scripts: { ...before.scripts, "automation:audit": "audit" } };
const migration = "20300101090000_extra_column";
const entries = ["M\tpackage.json", "M\tprisma/schema.prisma", "A\tprisma/migrations/" + migration + "/migration.sql"];
const sql = "ALTER TABLE example ADD COLUMN extra text;\n";
const checksum = text => createHash("sha256").update(text).digest("hex");
const record = { migration_name: migration, finished_at: new Date(), rolled_back_at: null, checksum: checksum(sql) };
const verify = (files = entries, rows = [record], pkg = after) => verifyRuntimeFiles(before, pkg, files, () => sql, rows);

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
