import { readFileSync } from "node:fs";
import { setImmediate } from "node:timers/promises";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";

import {
  validateLocalReaderResultForJob,
  type LocalReaderJob,
  type LocalReaderResult
} from "./contracts";

const tenant = "9fbb9fe9-28e1-45f1-9a13-3b4df8bf6326";
const job: LocalReaderJob = {
  id: "offline-noteefy",
  courseKey: `noteefy:${tenant}`,
  courseName: "Heron Lakes Golf Course",
  bookingUrl: `https://booking.noteefy.app/e/${tenant}?date=2026-12-23`,
  targetDate: "2026-12-23",
  players: 2,
  cardTextIncludes: [],
  requiredCapability: { key: "NOTEEFY_RENDERED", parserVersion: 1 },
  requestedAt: "2026-12-23T16:00:00.000Z",
  expiresAt: "2026-12-23T16:05:00.000Z"
};
const page = job.bookingUrl.replace("/e/", "/e/parks-");
const scripts = ["noteefy-reader.js", "content.js"]
  .map(name => readFileSync(`tools/local-chrome-reader/${name}`, "utf8"))
  .join("\n");

// Run the packaged content script, including its catch path, without a browser.
async function readPage(innerText: string, url = page) {
  let now = Date.parse(job.requestedAt);
  const results: LocalReaderResult[] = [];
  runInNewContext(scripts, {
    location: new URL(url),
    document: { body: { innerText }, querySelectorAll: () => [] },
    Date: class extends Date {
      constructor(value?: string | number) { super(value ?? now); }
      static now() { return now; }
    },
    setTimeout(callback: () => void, delay: number) {
      now += delay;
      queueMicrotask(callback);
    },
    chrome: {
      storage: { local: { get: async () => ({ pendingJobs: { 1: { job } } }) } },
      runtime: {
        onMessage: { addListener: () => undefined },
        sendMessage: async (message: { type: string; result?: Omit<LocalReaderResult, "jobId"> }) => {
          if (message.type === "LOCAL_READER_IDENTIFY_TAB") return { tabId: 1 };
          if (message.type !== "LOCAL_READER_RESULT" || !message.result) throw Error("Unexpected message");
          // The paired worker adds the real job ID before signing the result.
          results.push({ ...message.result, jobId: job.id });
        }
      }
    }
  });
  // Drain simulated timers even when an unrelated route correctly stays silent.
  await setImmediate();
  return results;
}

describe("Noteefy results submitted by the content script", () => {
  const datedEmpty = "Heron Lakes Golf Course\nWed. December 23, 2026\nNo tee times on this date";

  it.each([
    ["a loading timeout", "READER_ERROR", "Log in\nLoading..."],
    ["missing sign-out evidence", "READER_ERROR", datedEmpty],
    ["human verification", "ACCESS_CHALLENGE", "Verify you are human"],
    ["a required CAPTCHA", "ACCESS_CHALLENGE", `Log in\n${datedEmpty}\nCAPTCHA required`],
    ["a challenge with attribution", "ACCESS_CHALLENGE",
      `Log in\n${datedEmpty}\nThis site is protected by CAPTCHA\nVerify you are human`],
    ["a dated empty calendar", "NO_AVAILABILITY", `Log in\n${datedEmpty}`],
    ["a padded login label", "NO_AVAILABILITY", `  Log in \t\n${datedEmpty}`],
    ["reCAPTCHA attribution", "NO_AVAILABILITY", `Log in\n${datedEmpty}\nThis site is protected by reCAPTCHA`],
    ["CAPTCHA attribution", "NO_AVAILABILITY", `Log in\n${datedEmpty}\nThis site is protected by CAPTCHA`]
  ])("reports %s as %s without openings", async (_, status, body) => {
    const replies = await readPage(body);
    expect(replies).toHaveLength(1);
    const { result } = validateLocalReaderResultForJob(job, replies[0]);
    expect(result).toMatchObject({
      status, pageUrl: page, pageTitle: job.courseName, readerVersion: "noteefy-rendered-v1", slots: []
    });
  });

  it.each([
    ["sign-in prompt", `Log in to continue\n${datedEmpty}`],
    ["conflicting account controls", `Log in\n${datedEmpty}\nLog out`]
  ])("keeps %s from qualifying as a public calendar", async (_, body) => {
    const replies = await readPage(body);
    expect(replies).toHaveLength(1);
    const { result } = validateLocalReaderResultForJob(job, replies[0]);
    expect(["READER_ERROR", "PAGE_MISMATCH", "ACCESS_CHALLENGE"]).toContain(result.status);
    expect(result.slots).toEqual([]);
  });

  it.each([
    ["tenant", page.replace(tenant, "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa")],
    ["date", page.replace(job.targetDate, "2026-12-24")]
  ])("rejects a different %s even for a challenge", async (_, wrongPage) => {
    expect(await readPage("Verify you are human", wrongPage)).toEqual([]);
    const [challenge] = await readPage("Verify you are human");
    expect(() => validateLocalReaderResultForJob(job, { ...challenge, pageUrl: wrongPage })).toThrow();
  });
});
