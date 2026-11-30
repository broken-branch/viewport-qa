import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Report } from "@vqa/contract";
import { assertBuilt, FIXTURES, runBin } from "./helpers.js";

/**
 * Clip boxes inside scale() transforms. fixtures/scaled-overflow.html puts an
 * overflow:hidden frame inside an emphasised slide at scale(1.15), a
 * hover-zoomed card at scale(1.08) that clips its own image, and text that
 * fits an overflow:hidden box inside scale(1.15); none is a defect. Next to
 * them sit real defects: content wider than an unclipped box inside
 * scale(1.15) and inside scale(0.8), and text cut off inside scale(0.8).
 */

let outDir: string;
let report: Report;

const VIEWPORTS = ["1280x800@1", "390x844@1"];

beforeAll(async () => {
  assertBuilt();
  outDir = mkdtempSync(join(tmpdir(), "vqa-scaled-overflow-"));
  const result = await runBin([
    "scan",
    join(FIXTURES, "scaled-overflow.html"),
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

function viewportsOf(type: string, selector: string): string[] {
  return report.issues
    .filter((issue) => issue.type === type && issue.selector === selector)
    .map((issue) => issue.viewport)
    .sort();
}

describe("vqa scan (scaled overflow fixture, real binary)", () => {
  it("reports no element-overflow for a frame that clips its panorama inside a scale(1.15) slide", () => {
    expect(viewportsOf("element-overflow", "div#so-frame")).toEqual([]);
  });

  it("reports no element-overflow for a hover-zoomed card that clips its own image", () => {
    expect(viewportsOf("element-overflow", "div#so-card")).toEqual([]);
  });

  it("reports no clipped-text for text that fits its box inside a scale(1.15) slide", () => {
    expect(viewportsOf("clipped-text", "div#so-fit")).toEqual([]);
  });

  it("still reports content wider than an unclipped box inside scale(1.15) and scale(0.8), at every size", () => {
    expect(viewportsOf("element-overflow", "div#so-defect-spill-up")).toEqual(VIEWPORTS);
    expect(viewportsOf("element-overflow", "div#so-defect-spill-down")).toEqual(VIEWPORTS);
  });

  it("still reports text cut off inside scale(0.8), at every size", () => {
    expect(viewportsOf("clipped-text", "p#so-defect-cut-down")).toEqual(VIEWPORTS);
  });

  it("reports nothing else on the page", () => {
    expect(
      report.issues
        .filter((issue) => !issue.selector.includes("so-defect-"))
        .map((issue) => `${issue.viewport} ${issue.type} ${issue.selector}`),
    ).toEqual([]);
  });
});
