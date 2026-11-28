import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PNG } from "pngjs";
import type { BehaviourFinding, Issue, Report } from "@vqa/contract";
import { buildReviewManifest } from "../src/review-manifest.js";

const PAGE = "https://shop.example/menu";
const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

function behaviourIssue(index: number, viewport: string, finding: BehaviourFinding): Issue {
  const type = finding.kind;
  return {
    id: `${type}-${viewport}-${index}`,
    type,
    severity: type === "storage-change" ? "low" : "high",
    selector: `behaviour-${index}`,
    semanticName: `behaviour ${index}`,
    elementFingerprint: `${type}:${index}`,
    technicalLocator: `behaviour-${index}`,
    description: `Behaviour ${index}`,
    rect: { x: 0, y: 0, width: 390, height: 844 },
    heuristicSuggestion: { kind: "heuristic", text: "Check it." },
    behaviour: finding,
    viewport,
    instanceCount: 1,
    occurrences: [{
      semanticName: `behaviour ${index}`, elementFingerprint: `${type}:${index}`,
      technicalLocator: `behaviour-${index}`, rect: { x: 0, y: 0, width: 390, height: 844 }, behaviour: finding,
    }],
    screenshots: { viewport: `screenshots/${viewport}.png` },
    aiRecommendation: { status: "unavailable", reason: "no model adapter wired" },
  };
}

async function reportWith(findings: BehaviourFinding[], viewports = ["390x844"]): Promise<{ report: Report; dir: string }> {
  const dir = await mkdtemp(join(tmpdir(), "vqa-behaviour-summary-"));
  roots.push(dir);
  await mkdir(join(dir, "screenshots"));
  const png = new PNG({ width: 390, height: 844 });
  for (const viewport of viewports) await writeFile(join(dir, "screenshots", `${viewport}.png`), PNG.sync.write(png));
  const report: Report = {
    formatVersion: "3",
    tool: "viewport-qa",
    toolVersion: "test",
    url: PAGE,
    createdAt: "2026-11-28T00:00:00.000Z",
    adapter: { impl: "stub", wired: false },
    viewports: viewports.map((label) => ({
      viewport: { width: Number(label.split("x")[0]), height: 844, deviceScaleFactor: 1, label },
      page: { scrollWidth: 390, scrollHeight: 844, viewportWidth: 390, viewportHeight: 844 },
      screenshot: `screenshots/${label}.png`,
      issueCount: findings.length,
      rawIssueCount: findings.length,
    })),
    issues: viewports.flatMap((viewport) => findings.map((finding, index) => behaviourIssue(index, viewport, finding))),
  };
  return { report, dir };
}

const storage = (count: number): BehaviourFinding[] => Array.from({ length: count }, (_, index) =>
  index % 2 === 0
    ? { kind: "storage-change", storage: "localStorage", key: `optimizely.${index}` }
    : {
        kind: "storage-change", storage: "cookie", name: `tracker_${index}`,
        attributes: { domain: "shop.example", path: "/", expires: -1, httpOnly: false, secure: true, sameSite: "Lax" },
      });

describe("review manifest behaviour summary", () => {
  it("rolls 125 storage writes, warnings and a third-party failure into one summary per capture", async () => {
    const findings: BehaviourFinding[] = [
      ...storage(125),
      ...Array.from({ length: 7 }, (_, index): BehaviourFinding => ({
        kind: "console-message", level: "warning", text: `warning ${index}`, sourceUrl: PAGE, line: index,
      })),
      { kind: "failed-request", method: "GET", url: "https://tags.example/collect", status: 503 },
      { kind: "console-message", level: "error", text: "Uncaught TypeError", sourceUrl: PAGE, line: 9 },
      { kind: "failed-request", method: "POST", url: "https://shop.example/api/cart", status: 500 },
    ];
    const { report, dir } = await reportWith(findings, ["390x844", "1280x844"]);
    const manifest = await buildReviewManifest(report, dir);

    expect(manifest.issues).toHaveLength(findings.length);
    expect(manifest.captures).toHaveLength(2);
    const ids = new Set<string>();
    for (const capture of manifest.captures) {
      const summary = capture.behaviour_summary!;
      expect(summary).toMatchObject({ console_messages: 7, failed_requests: 1, storage_writes: 125 });
      expect(summary.issue_ids).toHaveLength(133);
      expect(capture.issue_ids).toEqual(expect.arrayContaining(summary.issue_ids));
      const rows = capture.issue_ids.filter((id) => !summary.issue_ids.includes(id))
        .map((id) => manifest.issues.find((issue) => issue.id === id)!.occurrences![0]!.behaviour);
      expect(rows).toEqual(expect.arrayContaining([
        expect.objectContaining({ kind: "console-message", level: "error" }),
        expect.objectContaining({ kind: "failed-request", url: "https://shop.example/api/cart", status: 500 }),
      ]));
      expect(rows).toHaveLength(2);
      ids.add(summary.id);
    }
    expect(ids.size).toBe(2);
    expect(manifest.issues.some((issue) => ids.has(issue.id))).toBe(false);
    // The verdict keeps its meaning: it still counts every high-confidence issue.
    expect(manifest.audit_verdict.value).toBe("FAIL");
  });

  it("keeps a concern as a row when any of its evidence is an error", async () => {
    const { report, dir } = await reportWith([
      { kind: "console-message", level: "warning", text: "same text", sourceUrl: PAGE, line: 1 },
    ]);
    const issue = report.issues[0]!;
    issue.occurrences = [
      { semanticName: "a", elementFingerprint: "console-message:same", technicalLocator: "a", rect: issue.rect, behaviour: issue.behaviour! },
      { semanticName: "a", elementFingerprint: "console-message:same", technicalLocator: "a", rect: issue.rect,
        behaviour: { kind: "console-message", level: "error", text: "same text", sourceUrl: PAGE, line: 2 } },
    ];
    const manifest = await buildReviewManifest(report, dir);
    expect(manifest.captures[0]!.behaviour_summary).toBeUndefined();
  });

  it("keeps a whole concern as a row when one of its raw issues is a row and another is low-signal", async () => {
    // One concern seen at two sizes: a warning at 390 px, an error at 1280 px.
    const { report, dir } = await reportWith([
      { kind: "console-message", level: "warning", text: "same text", sourceUrl: PAGE, line: 1 },
      ...storage(3),
    ], ["390x844", "1280x844"]);
    const wide = report.issues.find((issue) => issue.viewport === "1280x844" && issue.type === "console-message")!;
    const error: BehaviourFinding = { kind: "console-message", level: "error", text: "same text", sourceUrl: PAGE, line: 1 };
    wide.behaviour = error;
    wide.occurrences = [{ ...wide.occurrences![0]!, behaviour: error }];
    const manifest = await buildReviewManifest(report, dir);
    const concern = manifest.issues.filter((issue) => issue.type === "console-message");
    expect(concern).toHaveLength(1);
    expect(concern[0]!.capture_coordinate_ids).toHaveLength(2);
    for (const capture of manifest.captures) {
      expect(capture.issue_ids).toContain(concern[0]!.id);
      expect(capture.behaviour_summary).toMatchObject({ console_messages: 0, storage_writes: 3 });
      expect(capture.behaviour_summary!.issue_ids).not.toContain(concern[0]!.id);
    }
  });

  it("writes no summary for a run without low-signal behaviour", async () => {
    const { report, dir } = await reportWith([
      { kind: "console-message", level: "error", text: "boom", sourceUrl: PAGE, line: 1 },
    ]);
    const manifest = await buildReviewManifest(report, dir);
    expect(manifest.captures[0]).not.toHaveProperty("behaviour_summary");
  });
});
