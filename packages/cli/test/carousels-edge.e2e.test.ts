import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Report } from "@vqa/contract";
import { assertBuilt, FIXTURES, runBin } from "./helpers.js";

/**
 * Carousel edge cases left after #20. fixtures/carousels-edge.html reproduces
 * the mounted DOM and CSS of a vertical Swiper, a vertical scroll-snap list,
 * a CSS and a JS-stepped vertical ticker, a one-sided-peek Splide and Swiper,
 * and nested carousels (horizontal inside horizontal, vertical inside
 * horizontal), none of which is a defect. Every carousel shape carries a
 * caption pulled over a button inside one visible slide, and two real
 * defects that are not carousels sit next to them: a column of cards
 * spilling out of an unclipped wrapper, and stacked cards that overlap.
 */

let outDir: string;
let report: Report;

const VIEWPORTS = ["1280x800@1", "390x844@1"];
const SLIDE_DEFECTS = ["vswiper", "vsnap", "jticker", "peek", "nested-hh", "nested-vh"];

beforeAll(async () => {
  assertBuilt();
  outDir = mkdtempSync(join(tmpdir(), "vqa-carousels-edge-"));
  const result = await runBin([
    "scan",
    join(FIXTURES, "carousels-edge.html"),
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

type Issue = Report["issues"][number];

function mentions(issue: Issue, fragment: string): boolean {
  return [issue.selector, issue.otherSelector, issue.elementFingerprint, issue.otherElementFingerprint]
    .some((value) => (value ?? "").includes(fragment));
}

/** One of the defects the fixture seeds on purpose. */
function seeded(issue: Issue): boolean {
  if (issue.type !== "overlap") return false;
  const pair = `${issue.selector} <> ${issue.otherSelector ?? ""}`;
  return SLIDE_DEFECTS.some((kind) => pair === `button#ce-defect-${kind}-button <> p#ce-defect-${kind}-caption`) ||
    mentions(issue, "ce-defect-column") ||
    (issue.selector.includes("ce-defect-stack") && (issue.otherSelector ?? "").includes("ce-defect-stack"));
}

/** Findings that are not seeded defects and mention one of `fragments` (ids or section scopes). */
function noise(...fragments: string[]) {
  return report.issues
    .filter((issue) => !seeded(issue) && fragments.some((fragment) => mentions(issue, fragment)))
    .map((issue) => `${issue.viewport} ${issue.type} ${issue.selector}${issue.otherSelector ? ` <> ${issue.otherSelector}` : ""}`);
}

describe("vqa scan (carousel edge-case fixture, real binary)", () => {
  it("reports nothing for a vertical Swiper: no clipped text, no unreachable links", () => {
    expect(noise("ce-vswiper", "scope:vertical%20swiper", "scope:overlap%20inside%20one%20vertical%20swiper")).toEqual([]);
  });

  it("reports nothing for a vertical scroll-snap list", () => {
    expect(noise("ce-vsnap", "scope:vertical%20scroll-snap")).toEqual([]);
  });

  it("reports nothing for a CSS or a JS-stepped vertical ticker", () => {
    expect(noise("ce-vticker", "ce-jticker", "scope:vertical%20ticker", "scope:overlap%20inside%20one%20item")).toEqual([]);
  });

  it("reports nothing for a one-sided peek (Splide padding right, Swiper at its last slide)", () => {
    expect(noise("ce-peek", "scope:one-sided%20peek")).toEqual([]);
  });

  it("reports nothing for a horizontal carousel inside a horizontal one", () => {
    expect(noise("ce-nested-hh", "scope:horizontal%20inside%20horizontal")).toEqual([]);
  });

  it("reports nothing for a vertical carousel inside a horizontal one", () => {
    expect(noise("ce-nested-vh", "scope:vertical%20inside%20horizontal")).toEqual([]);
  });

  it("still reports an overlap inside one slide of every carousel shape, at every size", () => {
    for (const kind of SLIDE_DEFECTS) {
      const overlaps = report.issues.filter((issue) =>
        issue.type === "overlap" &&
        issue.selector === `button#ce-defect-${kind}-button` &&
        issue.otherSelector === `p#ce-defect-${kind}-caption`);
      expect(overlaps.map((issue) => issue.viewport).sort(), kind).toEqual(VIEWPORTS);
      expect(overlaps.every((issue) => issue.confidence === "high"), kind).toBe(true);
    }
  });

  it("still reports cards spilling out of an unclipped column at every size", () => {
    const spills = report.issues.filter((issue) => issue.type === "overlap" && mentions(issue, "ce-defect-column"));
    expect([...new Set(spills.map((issue) => issue.viewport))].sort()).toEqual(VIEWPORTS);
    expect(spills.some((issue) => mentions(issue, "ce-defect-column-next"))).toBe(true);
    expect(spills.every((issue) => issue.confidence === "high")).toBe(true);
  });

  it("still reports stacked cards that overlap (no clip, no transform) at every size", () => {
    const overlaps = report.issues.filter((issue) =>
      issue.type === "overlap" && issue.selector.includes("ce-defect-stack") && (issue.otherSelector ?? "").includes("ce-defect-stack"));
    expect(overlaps).toHaveLength(6);
    expect([...new Set(overlaps.map((issue) => issue.viewport))].sort()).toEqual(VIEWPORTS);
    expect(overlaps.every((issue) => issue.confidence === "high")).toBe(true);
  });

  it("reports nothing else on the page", () => {
    expect(
      report.issues
        .filter((issue) => !seeded(issue))
        .map((issue) => `${issue.viewport} ${issue.type} ${issue.selector}${issue.otherSelector ? ` <> ${issue.otherSelector}` : ""}`),
    ).toEqual([]);
  });
});
