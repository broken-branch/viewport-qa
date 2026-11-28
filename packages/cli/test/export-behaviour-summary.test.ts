import { createHash } from "node:crypto";
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PRODUCT_VERSION, type BehaviourFinding, type ReviewManifest, type ReviewManifestIssue, type ReviewState } from "@vqa/contract";
import { markRunAsBaseline, validateCompletedReport } from "@vqa/engine";
import {
  createHumanHandoffContent,
  createPortableBundleContent,
  EXPORT_POLICY_ID,
  reviewStateSha256,
  validateReviewManifest,
} from "../src/export-bundle.js";

const fixture = JSON.parse(
  readFileSync(
    new URL("../../engine/test/fixtures/review-journey/review-manifest.json", import.meta.url),
    "utf8",
  ),
) as ReviewManifest;

const CAPTURE = "page-home--state-alternate--390x844";
const CONTRAST = "VQ-ISSUE-HOME-LOW-CONTRAST-CTA";
const SUMMARY = "behaviours-home-alternate-390";

function behaviourIssue(id: string, type: ReviewManifestIssue["type"], behaviour: BehaviourFinding, message: string): ReviewManifestIssue {
  return {
    id, title: `${id}: page storage was written`, type, severity: "low", description: message,
    finding_kind: "behaviour", semantic_name: id, technical_locator: id, confidence: "needs-confirmation",
    occurrence_count: 1, selector: id, capture_coordinate_ids: [CAPTURE], rects: { [CAPTURE]: { x: 0, y: 0, width: 390, height: 844 } },
    occurrences: [{ capture_coordinate_id: CAPTURE, rect: { x: 0, y: 0, width: 390, height: 844 }, semantic_name: id, technical_locator: id, message, behaviour }],
    heuristic_suggestion: "Confirm the entry is needed.",
    ai_recommendation_status: { status: "unavailable", reason: "no model adapter wired" },
  };
}

function manifestWithSummary(): ReviewManifest {
  const manifest = structuredClone(fixture);
  const issues = [
    behaviourIssue("storage-optimizely", "storage-change", { kind: "storage-change", storage: "localStorage", key: "optimizely_data" }, "localStorage key \"optimizely_data\" was written for the page origin."),
    behaviourIssue("storage-tracker", "storage-change", {
      kind: "storage-change", storage: "cookie", name: "_ga",
      attributes: { domain: ".northstar.example", path: "/", expires: -1, httpOnly: false, secure: true, sameSite: "Lax" },
    }, "Cookie \"_ga\" was written for .northstar.example/."),
    behaviourIssue("console-warning", "console-message", { kind: "console-message", level: "warning", text: "Deprecated API", sourceUrl: "https://northstar.example/", line: 3 }, "Console warning at https://northstar.example/:3: Deprecated API"),
  ];
  manifest.issues.push(...issues);
  const capture = manifest.captures.find((candidate) => candidate.coordinate_id === CAPTURE)!;
  capture.issue_ids.push(...issues.map((issue) => issue.id));
  capture.behaviour_summary = {
    id: SUMMARY, issue_ids: issues.map((issue) => issue.id),
    console_messages: 1, failed_requests: 0, storage_writes: 2,
  };
  return manifest;
}

function state(decisions: Record<string, "export" | "dismissed">, notes: Record<string, string> = {}): ReviewState {
  return {
    artifact_type: "vq-review-state", schema_version: 2, manifest_id: fixture.manifest_id, manifest_sha256: "fixture-manifest",
    issues: Object.fromEntries(Object.entries(decisions).map(([id, status]) => [id, {
      status, ...(notes[id] ? { note: notes[id] } : {}), updated_at: "2026-11-28T12:00:00.000Z",
    }])),
    highlights: {},
  };
}

function bundleFor(manifest: ReviewManifest, reviewState: ReviewState) {
  const digest = reviewStateSha256(manifest, reviewState.manifest_sha256, reviewState);
  return createPortableBundleContent({
    manifest, manifestSha256: reviewState.manifest_sha256, reviewState,
    identity: {
      export_id: `vqexp-v1-${digest}`, exported_at: "2026-11-28T12:00:00.000Z", policy_id: EXPORT_POLICY_ID,
      schema_version: 1, manifest_sha256: reviewState.manifest_sha256, review_state_sha256: digest,
    },
  }).bundle;
}

describe("behaviour summaries in the export", () => {
  it("carries the summary by count when only a row issue is exported", () => {
    const manifest = manifestWithSummary();
    const bundle = bundleFor(manifest, state({ [CONTRAST]: "export" }));
    expect(bundle.items.map((item) => item.issue_id)).toEqual([CONTRAST]);
    expect(bundle.behaviour_summaries).toEqual([expect.objectContaining({
      summary_id: SUMMARY, coordinate_id: CAPTURE, text: "1 console message · 2 storage writes",
      console_messages: 1, failed_requests: 0, storage_writes: 2, list_included: false,
    })]);
    expect(bundle.behaviour_summaries![0]).not.toHaveProperty("entries");
    const human = createHumanHandoffContent({ manifest, reviewState: state({ [CONTRAST]: "export" }) });
    expect(human).toContain("1 issue selected by the reviewer.");
    expect(human).toContain("- Home at Mobile 390×844: 1 console message · 2 storage writes");
    expect(human).toContain("Behaviour lists the reviewer did not add are summarised by count only.");
    expect(human).not.toContain("optimizely_data");
  });

  it("carries the full list, note and screenshot once the reviewer adds the summary", () => {
    const manifest = manifestWithSummary();
    const reviewState = state({ [SUMMARY]: "export" }, { [SUMMARY]: "Tag manager noise; check the cookie scope." });
    const bundle = bundleFor(manifest, reviewState);
    expect(bundle.items).toEqual([]);
    const summary = bundle.behaviour_summaries![0]!;
    expect(summary).toMatchObject({ list_included: true, reviewer_note: "Tag manager noise; check the cookie scope." });
    expect(summary.entries!.map((entry) => entry.issue_id)).toEqual(["storage-optimizely", "storage-tracker", "console-warning"]);
    expect(summary.entries![1]!.behaviour).toMatchObject({ storage: "cookie", name: "_ga" });
    const screenshot = manifest.assets.find((asset) => asset.id === manifest.captures.find((capture) => capture.coordinate_id === CAPTURE)!.full_asset_id)!;
    expect(summary.full_screenshot_asset_sha256).toBe(screenshot.sha256);
    expect(bundle.assets.map((asset) => asset.sha256)).toEqual([screenshot.sha256]);
    const human = createHumanHandoffContent({ manifest, reviewState });
    expect(human).toContain("0 issues and 1 behaviour list selected by the reviewer.");
    expect(human).toContain("   Reviewer note: Tag manager noise; check the cookie scope.");
    expect(human).toContain("   localStorage key \"optimizely_data\" was written for the page origin.");
    expect(human).toContain("   Console warning at https://northstar.example/:3: Deprecated API");
  });

  it("leaves dismissed summaries out and still refuses an empty export", () => {
    const manifest = manifestWithSummary();
    const bundle = bundleFor(manifest, state({ [CONTRAST]: "export", [SUMMARY]: "dismissed" }));
    expect(bundle).not.toHaveProperty("behaviour_summaries");
    expect(() => createHumanHandoffContent({ manifest, reviewState: state({ [SUMMARY]: "dismissed" }) }))
      .toThrow(/nothing is in the export yet/u);
  });

  it("keeps manifests without summaries byte-compatible and rejects a misbound summary", () => {
    const bundle = bundleFor(fixture, state({ [CONTRAST]: "export" }));
    expect(bundle).not.toHaveProperty("behaviour_summaries");
    const broken = manifestWithSummary();
    broken.captures.find((capture) => capture.coordinate_id === CAPTURE)!.behaviour_summary!.issue_ids.push(CONTRAST.replace("HOME", "NOPE"));
    expect(() => validateReviewManifest(broken)).toThrow(/misbound behaviour summary/u);
    const colliding = manifestWithSummary();
    colliding.captures.find((capture) => capture.coordinate_id === CAPTURE)!.behaviour_summary!.id = CONTRAST;
    expect(() => validateReviewManifest(colliding)).toThrow(/behaviour summary id/u);
  });
});

describe("behaviour summary decisions in a completed report", () => {
  const roots: string[] = [];
  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });

  /** The fixture manifest with its summary, written out as a finished report whose review state decides the summary. */
  function completedReport(decisions: Record<string, "export" | "dismissed">): string {
    const root = mkdtempSync(join(tmpdir(), "vqa-summary-baseline-"));
    roots.push(root);
    const fixtureDir = new URL("../../engine/test/fixtures/review-journey/", import.meta.url);
    for (const name of readdirSync(fixtureDir).filter((entry) => entry.endsWith(".png"))) {
      copyFileSync(new URL(name, fixtureDir), join(root, name));
    }
    const manifest = manifestWithSummary();
    const manifestBytes = `${JSON.stringify(manifest, null, 2)}\n`;
    const reviewState = {
      ...state(decisions),
      manifest_sha256: createHash("sha256").update(manifestBytes).digest("hex"),
    };
    writeFileSync(join(root, "issues.json"), `${JSON.stringify({
      formatVersion: "3", tool: "viewport-qa", toolVersion: PRODUCT_VERSION, url: "https://northstar.example/",
      createdAt: "2026-11-28T12:00:00.000Z", adapter: { impl: "stub", wired: false }, viewports: [], issues: [],
    }, null, 2)}\n`);
    writeFileSync(join(root, "review-manifest.json"), manifestBytes);
    writeFileSync(join(root, "review-state.json"), `${JSON.stringify(reviewState, null, 2)}\n`);
    writeFileSync(join(root, "report.html"), '<script id="vqa-manifest"></script>');
    return root;
  }

  it.each([
    ["adds", { [SUMMARY]: "export" as const }],
    ["dismisses", { [CONTRAST]: "export" as const, [SUMMARY]: "dismissed" as const }],
  ])("stays a valid report and can become the baseline when the review state %s a summary", async (_label, decisions) => {
    const root = completedReport(decisions);
    await expect(validateCompletedReport(root)).resolves.toBeUndefined();
    const marked = await markRunAsBaseline(root);
    expect(marked.baseline?.markedAt).toBeTruthy();
  });

  it("still rejects a review state key that is neither an issue nor a summary", async () => {
    const root = completedReport({ "behaviours-not-in-this-manifest": "export" });
    await expect(validateCompletedReport(root)).rejects.toThrow(/outside the manifest/u);
  });
});
