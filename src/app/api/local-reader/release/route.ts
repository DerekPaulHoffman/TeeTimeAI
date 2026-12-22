import manifest from "../../../../../tools/local-chrome-reader/manifest.json";

export function GET() {
  return Response.json({
    version: manifest.version,
    commit: process.env.VERCEL_GIT_COMMIT_SHA ?? null,
  }, { headers: { "cache-control": "no-store" } });
}
