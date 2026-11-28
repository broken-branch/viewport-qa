import { describe, expect, it } from "vitest";
import type { ViewportResult } from "@vqa/contract";
import {
  assessCapture,
  captureWarningLines,
  leadEvidenceLines,
  matchChallengeText,
  summarizeCaptureWarnings,
} from "../src/capture-quality.js";

const tall = { scrollWidth: 390, scrollHeight: 4200, viewportWidth: 390, viewportHeight: 844 };
const short = { scrollWidth: 390, scrollHeight: 844, viewportWidth: 390, viewportHeight: 844 };

describe("assessCapture thresholds", () => {
  it("flags most same-origin requests answered 429, naming the counts", () => {
    const warning = assessCapture({
      network: { sameOriginRequests: 51, rateLimited: 43, forbidden: 0, documentStatus: 200 },
      page: short,
    });
    expect(warning).toEqual({
      signals: ["rate-limited"],
      evidence: "43 of 51 same-origin requests got 429; the captured page is 844px tall, about one viewport (844px)",
    });
  });

  it("names both statuses when 429 and 403 are mixed", () => {
    expect(assessCapture({
      network: { sameOriginRequests: 10, rateLimited: 4, forbidden: 3, documentStatus: 200 },
      page: tall,
    })?.evidence).toBe("7 of 10 same-origin requests got 429 or 403 (4 × 429, 3 × 403)");
  });

  it("does not flag a minority of blocked requests, or a handful on a tiny page", () => {
    expect(assessCapture({ network: { sameOriginRequests: 51, rateLimited: 25, forbidden: 0, documentStatus: 200 }, page: short })).toBeUndefined();
    expect(assessCapture({ network: { sameOriginRequests: 3, rateLimited: 2, forbidden: 0, documentStatus: 200 }, page: tall })).toBeUndefined();
    expect(assessCapture({ network: { sameOriginRequests: 4, rateLimited: 2, forbidden: 0, documentStatus: 200 }, page: tall })).toBeUndefined();
  });

  it("does not flag a tall logged-out app whose same-origin API answers 403", () => {
    // Document + 1 JS + 4 API calls answered 403: 4 of 6, but the page rendered in full.
    expect(assessCapture({ network: { sameOriginRequests: 6, rateLimited: 0, forbidden: 4, documentStatus: 200 }, page: tall })).toBeUndefined();
    expect(assessCapture({ network: { sameOriginRequests: 6, rateLimited: 2, forbidden: 2, documentStatus: 200 }, page: tall })).toBeUndefined();
  });

  it("flags mostly-403 assets when the page collapsed, and enough 429s on any page", () => {
    expect(assessCapture({ network: { sameOriginRequests: 6, rateLimited: 0, forbidden: 4, documentStatus: 200 }, page: short })?.signals)
      .toEqual(["access-denied"]);
    expect(assessCapture({ network: { sameOriginRequests: 6, rateLimited: 4, forbidden: 0, documentStatus: 200 }, page: tall })?.evidence)
      .toBe("4 of 6 same-origin requests got 429");
    expect(assessCapture({ network: { sameOriginRequests: 51, rateLimited: 43, forbidden: 0, documentStatus: 200 }, page: tall })?.signals)
      .toEqual(["rate-limited"]);
  });

  it("flags a blocked document only when the page is about one viewport or reads as a challenge", () => {
    expect(assessCapture({ network: { sameOriginRequests: 1, rateLimited: 0, forbidden: 1, documentStatus: 403 }, page: short })?.signals)
      .toEqual(["access-denied"]);
    expect(assessCapture({ network: { sameOriginRequests: 1, rateLimited: 1, forbidden: 0, documentStatus: 429 }, page: short })?.signals)
      .toEqual(["rate-limited"]);
    expect(assessCapture({ network: { sameOriginRequests: 1, rateLimited: 0, forbidden: 1, documentStatus: 403 }, page: tall })).toBeUndefined();
  });

  it("flags a 200 challenge interstitial but never a short page that loads fine", () => {
    expect(assessCapture({
      network: { sameOriginRequests: 2, rateLimited: 0, forbidden: 0, documentStatus: 200 },
      page: short,
      challengePhrase: "Verify you are human",
    })?.signals).toEqual(["challenge-page"]);
    expect(assessCapture({ network: { sameOriginRequests: 3, rateLimited: 0, forbidden: 0, documentStatus: 200 }, page: short })).toBeUndefined();
    expect(assessCapture({ network: { sameOriginRequests: 8, rateLimited: 0, forbidden: 0, documentStatus: 404 }, page: short })).toBeUndefined();
  });
});

describe("matchChallengeText", () => {
  it("recognises common challenge wording on a nearly empty page", () => {
    expect(matchChallengeText("Before we continue... Press & Hold to confirm you are a human")).toBe("Press & Hold");
    expect(matchChallengeText("Checking your browser before accessing the site.")).toBe("Checking your browser");
  });

  it("ignores ordinary pages and long pages that mention the words in passing", () => {
    expect(matchChallengeText("Thanks for subscribing. We will be in touch soon.")).toBeUndefined();
    expect(matchChallengeText(`${"Long article copy. ".repeat(60)}Press and hold the button to record.`)).toBeUndefined();
  });

  it("needs whole words and the challenge's own phrasing, not lookalike text", () => {
    expect(matchChallengeText("Are you a robot?")).toBe("Are you a robot?");
    expect(matchChallengeText("Please verify you are human.")).toBe("verify you are human");
    expect(matchChallengeText("Are you a human resources manager? Join our webinar.")).toBeUndefined();
    expect(matchChallengeText("Are you a robotics engineer? We are hiring.")).toBeUndefined();
    expect(matchChallengeText("Care you a human touch.")).toBeUndefined();
    expect(matchChallengeText("Verify you are human resources staff to open the HR portal.")).toBeUndefined();
    expect(matchChallengeText("Express and holdings: our quarterly results.")).toBeUndefined();
    expect(matchChallengeText("Rechecking your browser settings can fix playback.")).toBeUndefined();
    expect(matchChallengeText("Checking your browser settings can fix playback.")).toBeUndefined();
    expect(matchChallengeText("Please enable JavaScript and cookies to continued reading.")).toBeUndefined();
    expect(matchChallengeText("We saw unusual traffic from your networking event.")).toBeUndefined();
  });
});

describe("summarizeCaptureWarnings", () => {
  const capture = (label: string, width: number, warned: boolean): ViewportResult => ({
    pageUrl: "https://shop.example/",
    viewport: { width, height: 844, deviceScaleFactor: 1, label, device: width < 600 ? "mobile" : "desktop" },
    page: short,
    screenshot: `screenshots/${label}/full.png`,
    issueCount: 0,
    rawIssueCount: 0,
    ...(warned ? { captureWarning: { signals: ["rate-limited" as const], evidence: "43 of 51 same-origin requests got 429" } } : {}),
  });

  it("is absent when every capture is representative", () => {
    expect(summarizeCaptureWarnings([capture("390x844", 390, false)], "https://shop.example/")).toBeUndefined();
    expect(captureWarningLines(undefined)).toEqual([]);
  });

  it("names each affected capture and leads human output with the warning", () => {
    const warning = summarizeCaptureWarnings(
      [capture("390x844", 390, false), capture("1366x844", 1366, true)],
      "https://shop.example/",
    )!;
    expect(warning).toEqual({
      kind: "not-representative",
      signals: ["rate-limited"],
      message: "This capture is not representative: the site rate-limited or challenged the scan.",
      evidence: ["Desktop 1366×844: 43 of 51 same-origin requests got 429"],
      affectedCaptures: 1,
      totalCaptures: 2,
    });
    expect(captureWarningLines(warning)).toEqual([
      "WARNING: This capture is not representative: the site rate-limited or challenged the scan. Findings below may describe the block page, not the site (1 of 2 captures affected).",
      "  - Desktop 1366×844: 43 of 51 same-origin requests got 429",
    ]);
  });

  it("caps the human lead-in at 5 evidence lines and keeps the full list in JSON", () => {
    const sizes = [320, 360, 390, 414, 768, 1024, 1366, 1920];
    const warning = summarizeCaptureWarnings(sizes.map((width) => capture(`${width}x844`, width, true)), "https://shop.example/")!;
    expect(warning.evidence).toHaveLength(8);
    const lead = leadEvidenceLines(warning);
    expect(lead).toHaveLength(6);
    expect(lead.slice(0, 5)).toEqual(warning.evidence.slice(0, 5));
    expect(lead[5]).toBe("and 3 more affected captures (full list in the JSON report)");
    const lines = captureWarningLines(warning);
    expect(lines).toHaveLength(7);
    expect(lines[6]).toBe("  - and 3 more affected captures (full list in the JSON report)");
    expect(leadEvidenceLines({ ...warning, evidence: warning.evidence.slice(0, 5) })).toEqual(warning.evidence.slice(0, 5));
    expect(leadEvidenceLines({ ...warning, evidence: warning.evidence.slice(0, 6) })[5]).toBe("and 1 more affected capture (full list in the JSON report)");
  });
});
