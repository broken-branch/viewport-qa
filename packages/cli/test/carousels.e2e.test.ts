import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Report } from "@vqa/contract";
import { assertBuilt, FIXTURES, runBin } from "./helpers.js";

/**
 * Carousel noise canary (issue #9). fixtures/carousels.html reproduces the
 * mounted DOM and CSS of a Swiper, a peeking Splide, a scroll-snap strip with
 * an inner list, and a CSS marquee, none of which is a defect, next to two
 * real defects the carousel rule must not hide: an overlap inside one slide
 * and a row of cards spilling out of an unclipped wrapper.
 */

let outDir: string;
let report: Report;

beforeAll(async () => {
  assertBuilt();
  outDir = mkdtempSync(join(tmpdir(), "vqa-carousels-"));
  const result = await runBin([
    "scan",
    join(FIXTURES, "carousels.html"),
    "--viewports",
    "390x844,1280x800",
    "--out",
    outDir,
  ]);
  expect(result.code, `stdout:\n${result.stdout}\nstderr:\n${result.stderr}`).toBe(0);
  report = JSON.parse(
    readFileSync(join(outDir, "issues.json"), "utf8"),
  ) as Report;
}, 180_000);

afterAll(() => {
  if (outDir) rmSync(outDir, { recursive: true, force: true });
});

function issuesTouching(fragment: string) {
  return report.issues.filter(
    (issue) =>
      issue.selector.includes(fragment) ||
      (issue.otherSelector ?? "").includes(fragment),
  );
}

describe("vqa scan (carousel fixture, real binary)", () => {
  it("reports no overlap or overflow for Swiper slides and their track", () => {
    expect(issuesTouching("cc-swiper")).toEqual([]);
  });

  it("reports no overlap or overflow for a peeking Splide", () => {
    expect(issuesTouching("cc-splide")).toEqual([]);
  });

  it("reports no overflow for a scroll-snap strip's inner list", () => {
    expect(issuesTouching("cc-snap")).toEqual([]);
  });

  it("reports no overflow for a CSS marquee", () => {
    expect(issuesTouching("cc-marquee")).toEqual([]);
  });

  it("still reports an overlap inside one slide at every size", () => {
    const overlaps = issuesTouching("cc-defect-caption").filter((issue) => issue.type === "overlap");
    expect(overlaps.map((issue) => issue.viewport).sort()).toEqual(["1280x800@1", "390x844@1"]);
    expect(overlaps.every((issue) => issue.confidence === "high")).toBe(true);
  });

  it("still reports cards spilling out of an unclipped wrapper at every size", () => {
    const spills = issuesTouching("cc-defect-row").filter((issue) => issue.type === "element-overflow");
    expect(spills.map((issue) => issue.viewport).sort()).toEqual(["1280x800@1", "390x844@1"]);
    expect(spills.every((issue) => issue.confidence === "high")).toBe(true);
  });

  it("reports nothing else on the page", () => {
    expect(
      report.issues
        .filter((issue) => !issue.selector.includes("cc-defect") && !(issue.otherSelector ?? "").includes("cc-defect"))
        .map((issue) => `${issue.type} ${issue.selector}`),
    ).toEqual([]);
  });
});
