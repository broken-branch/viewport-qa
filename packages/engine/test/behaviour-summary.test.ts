import { describe, expect, it } from "vitest";
import type { BehaviourFinding } from "@vqa/contract";
import {
  behaviourFindingKeepsRow,
  behaviourSummaryText,
} from "../src/behaviour-summary.js";
import { REVIEW_JS } from "../src/review-report-script.js";

type Counts = Parameters<typeof behaviourSummaryText>[0];

/** The review page's own headline function, lifted out of the shipped script. */
function reviewPageSummaryText(): (counts: Counts) => string {
  const source = ["plural", "behaviourSummaryText"].map((name) => {
    const match = REVIEW_JS.match(new RegExp(`^function ${name}\\(.*$`, "mu"));
    if (!match) throw new Error(`review script has no ${name}()`);
    return match[0];
  }).join("\n");
  return new Function(`${source}\nreturn behaviourSummaryText;`)() as (counts: Counts) => string;
}

const PAGE = "https://shop.example/menu";
const cookie: BehaviourFinding = {
  kind: "storage-change", storage: "cookie", name: "tracker",
  attributes: { domain: "shop.example", path: "/", expires: -1, httpOnly: false, secure: true, sameSite: "Lax" },
};

describe("behaviour summary rules", () => {
  it("keeps console errors and same-origin 4xx/5xx responses as rows", () => {
    expect(behaviourFindingKeepsRow({ kind: "console-message", level: "error", text: "x", sourceUrl: PAGE, line: 1 }, PAGE)).toBe(true);
    expect(behaviourFindingKeepsRow({ kind: "console-message", level: "warning", text: "x", sourceUrl: PAGE, line: 1 }, PAGE)).toBe(false);
    expect(behaviourFindingKeepsRow({ kind: "failed-request", method: "GET", url: "https://shop.example/api", status: 500 }, PAGE)).toBe(true);
    expect(behaviourFindingKeepsRow({ kind: "failed-request", method: "GET", url: "https://shop.example/a.png", status: 404 }, PAGE)).toBe(true);
    expect(behaviourFindingKeepsRow({ kind: "failed-request", method: "GET", url: "https://tags.example/collect", status: 500 }, PAGE)).toBe(false);
    expect(behaviourFindingKeepsRow({ kind: "failed-request", method: "GET", url: "https://shop.example/api", failureReason: "net::ERR_FAILED" }, PAGE)).toBe(false);
    expect(behaviourFindingKeepsRow(cookie, PAGE)).toBe(false);
  });

  it("summarises the console echo of a cross-origin failed load but keeps a same-origin echo as a row", () => {
    const echo = (sourceUrl: string): BehaviourFinding => ({
      kind: "console-message", level: "error", sourceUrl, line: 0,
      text: "Failed to load resource: the server responded with a status of 503 (Service Unavailable)",
    });
    expect(behaviourFindingKeepsRow(echo("https://tags.example/collect"), PAGE)).toBe(false);
    expect(behaviourFindingKeepsRow(echo("https://shop.example/api/broken"), PAGE)).toBe(true);
    // Only the browser's own load-failure text is an echo; other cross-origin script errors stay rows.
    expect(behaviourFindingKeepsRow({ kind: "console-message", level: "error", text: "Uncaught TypeError", sourceUrl: "https://tags.example/tag.js", line: 4 }, PAGE)).toBe(true);
    // Warnings were already summarised; a same-text warning is not promoted.
    expect(behaviourFindingKeepsRow({ ...echo("https://shop.example/api/broken"), level: "warning" } as BehaviourFinding, PAGE)).toBe(false);
  });

  it("words the summary like the review headline", () => {
    expect(behaviourSummaryText({ console_messages: 7, failed_requests: 1, storage_writes: 125 }))
      .toBe("7 console messages · 1 failed request · 125 storage writes");
    expect(behaviourSummaryText({ console_messages: 1, failed_requests: 0, storage_writes: 0 })).toBe("1 console message");
  });

  it("words the review page headline exactly like the engine", () => {
    const page = reviewPageSummaryText();
    const cases: Counts[] = [
      // The behaviour-rollup fixture's summary, then singular, zero and large counts.
      { console_messages: 4, failed_requests: 1, storage_writes: 110 },
      { console_messages: 1, failed_requests: 0, storage_writes: 0 },
      { console_messages: 0, failed_requests: 2, storage_writes: 1 },
      { console_messages: 0, failed_requests: 0, storage_writes: 125 },
      { console_messages: 0, failed_requests: 0, storage_writes: 0 },
    ];
    for (const counts of cases) expect(page(counts)).toBe(behaviourSummaryText(counts));
  });
});
