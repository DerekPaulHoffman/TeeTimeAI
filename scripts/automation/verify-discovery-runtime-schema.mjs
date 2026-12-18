import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual, parseEnv } from "node:util";
import pg from "pg";

// Explicit operator rollout only. The unattended worker cannot opt in.
// The worker has no database credential. Only this read-only preflight
// uses the operator's production environment, before the worker drains.
function compatiblePackage(before, after) {
  const { scripts: oldScripts, ...oldPackage } = before;
  const { scripts: newScripts, ...newPackage } = after;
  return isDeepStrictEqual(oldPackage, newPackage) &&
    Object.entries(oldScripts).every(([key, value]) => newScripts[key] === value) &&
    Object.keys(newScripts).every(key => Object.hasOwn(oldScripts, key) ||
      (/^(?:automation|seo):[a-z-]+$/u.test(key) && typeof newScripts[key] === "string"));
}

export function verifyAddedCommands(before, after, changes) {
  return changes.length === 1 && changes[0] === "M\tpackage.json" &&
    compatiblePackage(before, after) && Object.keys(after.scripts).length > Object.keys(before.scripts).length;
}

export function verifyRuntimeFiles(before, after, changes, readMigration, applied) {
  if (!compatiblePackage(before, after)) return false;
  let schema = false, migrations = 0;
  for (const line of changes) {
    if (line === "M\tpackage.json") continue;
    if (line === "M\tprisma/schema.prisma") { schema = true; continue; }
    const match = /^A\tprisma\/migrations\/(\d{14}_[a-z0-9_]+)\/migration\.sql$/u.exec(line);
    if (!match) return false;
    // Prisma records the checksum of the local file. The same Git blob can
    // have LF or CRLF endings on the machine that deployed the migration.
    const sql = readMigration(match[1]).replace(/\r\n/gu, "\n");
    const hashes = [sql, sql.replace(/\n/gu, "\r\n")].map(text => createHash("sha256").update(text).digest("hex"));
    const entries = applied.filter(row => row.migration_name === match[1]);
    if (entries.length !== 1 || !entries[0].finished_at || entries[0].rolled_back_at ||
        !hashes.includes(entries[0].checksum)) return false;
    migrations++;
  }
  return schema && migrations > 0;
}

async function verify(oldHead, version, envPath) {
  if (![oldHead, version].every(sha => /^[a-f0-9]{40}$/u.test(sha))) return false;
  const git = (...args) => execFileSync("git", args, { encoding: "utf8", windowsHide: true });
  if (envPath === "--commands-only") {
    // The operator checks the installed reader separately. No database access
    // or client regeneration is necessary for new operator commands alone.
    const files = git("diff", "--name-status", "--no-renames", oldHead, version, "--",
      "package.json", "package-lock.json", "prisma").trimEnd().split(/\r?\n/u);
    return verifyAddedCommands(JSON.parse(git("show", oldHead + ":package.json")),
      JSON.parse(git("show", version + ":package.json")), files);
  }
  if (!isAbsolute(envPath)) return false;
  const changes = git("diff", "--name-status", "--no-renames", oldHead, version, "--", "package.json",
    "package-lock.json", "prisma", "tools/local-chrome-reader").trimEnd().split(/\r?\n/u);
  const env = parseEnv(readFileSync(envPath, "utf8"));
  const url = new URL(env.DATABASE_URL);
  if (env.VERCEL_ENV !== "production" || url.protocol !== "postgresql:" || !url.hostname.endsWith(".neon.tech") ||
      !["require", "verify-full"].includes(url.searchParams.get("sslmode"))) return false;
  url.searchParams.set("sslmode", "verify-full");
  const client = new pg.Client({ connectionString: url.href, connectionTimeoutMillis: 10000, query_timeout: 10000 });
  try {
    await client.connect();
    await client.query("BEGIN READ ONLY");
    const { rows } = await client.query("SELECT migration_name, checksum, finished_at, rolled_back_at FROM _prisma_migrations");
    return verifyRuntimeFiles(JSON.parse(git("show", oldHead + ":package.json")), JSON.parse(git("show", version + ":package.json")),
      changes, name => git("show", version + ":prisma/migrations/" + name + "/migration.sql"), rows);
  } finally {
    await client.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  verify(...process.argv.slice(2)).then(ok => {
    if (ok) console.log(process.argv[4] === "--commands-only" ? "COMMANDS_VERIFIED" : "MIGRATIONS_VERIFIED");
    else process.exitCode = 1;
  }).catch(() => { process.exitCode = 1; });
}
