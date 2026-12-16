// Run npm run --silent seo:audit for a read-only snapshot of public HTML.
// The sitemap and course links measure discoverability, not Google's indexing decisions.
import { JSDOM } from "jsdom";

const origin = "https://teetimespot.com";
async function read(path) {
  const response = await fetch(origin + path, {
    redirect: "manual", signal: AbortSignal.timeout(30000)
  });
  if (response.status !== 200) throw new Error(`HTTP ${response.status}`);
  return response;
}

const sitemap = await read("/sitemap.xml");
const xml = new JSDOM(await sitemap.text(), { contentType: "application/xml" });
const paths = [...xml.window.document.querySelectorAll("loc")].map(node => {
  const url = new URL(node.textContent);
  if (url.origin !== origin || url.href !== origin + url.pathname || !/^\/[a-z0-9/-]*$/.test(url.pathname)) {
    throw new Error("Unexpected sitemap entry");
  }
  return url.pathname;
});
xml.window.close();
const published = new Set(paths);
if (!published.has("/") || !published.has("/courses") || published.size !== paths.length) {
  throw new Error("Missing homepage, missing directory or duplicate sitemap URL");
}

async function inspect(path) {
  const response = await read(path);
  const dom = new JSDOM(await response.text(), { url: origin + path });
  try {
    const doc = dom.window.document;
    const issues = [];
    const canonical = doc.querySelector('link[rel="canonical"]')?.href;
    const rules = [response.headers.get("x-robots-tag"), ...Array.from(
      doc.querySelectorAll('meta[name="robots" i],meta[name="googlebot" i]'), el => el.content
    )].join(" ");
    if (/\b(noindex|none)\b/i.test(rules)) issues.push("indexing disabled");
    if (canonical !== origin + path) issues.push("canonical mismatch");
    if (doc.querySelectorAll("h1").length !== 1) issues.push("expected one heading");
    const title = doc.title.trim();
    const description = doc.querySelector('meta[name="description"]')?.content.trim();
    if (!title || !description) issues.push("missing metadata");
    const links = new Set();
    for (const a of doc.querySelectorAll("a[href]")) {
      if (a.origin !== origin || a.search) continue;
      if (published.has(a.pathname)) links.add(a.pathname);
      else if (/^\/(courses|guides|locations)\//.test(a.pathname)) issues.push("unlisted link " + a.pathname);
    }
    return { path, title, description, links, issues };
  } finally {
    dom.window.close();
  }
}

const pages = new Map();
const pending = paths.values();
async function worker() {
  for (const path of pending) {
    try {
      pages.set(path, await inspect(path));
    } catch (error) {
      pages.set(path, { path, links: new Set(), issues: [error.message] });
    }
  }
}
await Promise.all([worker(), worker()]);
const reachable = new Set(["/"]);
for (const path of reachable) {
  for (const target of pages.get(path).links) reachable.add(target);
}
const areas = paths.filter(path => path.startsWith("/locations/"));
const courses = paths.filter(path => path.startsWith("/courses/"));
const titles = new Map();
const descriptions = new Map();
const results = paths.map(path => {
  const { title, description, issues } = pages.get(path);
  for (const [value, seen, field] of [[title, titles, "title"], [description, descriptions, "description"]]) {
    if (!value) continue;
    if (seen.has(value)) issues.push(`duplicate ${field} with ${seen.get(value)}`);
    else seen.set(value, path);
  }
  if (!reachable.has(path)) issues.push("unreachable from homepage");
  if (path.startsWith("/courses/") && !pages.get("/courses").links.has(path)) issues.push("missing from directory");
  const regions = path.startsWith("/courses/") ? areas.filter(area => pages.get(area).links.has(path)) : undefined;
  return { path, regions, issues };
});
const failed = results.filter(page => page.issues.length);
console.log(JSON.stringify({
  checkedAt: new Date().toISOString(), total: paths.length, courses: courses.length,
  locations: areas.length, withoutRegion: results.filter(page => page.regions?.length === 0).length,
  failed: failed.length, results
}, null, 2));
if (failed.length) process.exitCode = 1;
