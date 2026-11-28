import type {
  BehaviourFinding,
  Issue,
  ReviewManifest,
  ReviewManifestBehaviourSummary,
} from "@vqa/contract";

function sameOrigin(url: string, pageUrl: string): boolean {
  try {
    const page = new URL(pageUrl);
    const target = new URL(url, page);
    if (page.protocol === "file:" || target.protocol === "file:") {
      return page.protocol === target.protocol;
    }
    return page.origin !== "null" && target.origin === page.origin;
  } catch {
    return false;
  }
}

/**
 * The browser repeats every failed load as a console error ("Failed to load
 * resource: the server responded with a status of 503 ..."), with the failed
 * resource as its source. For a cross-origin load that error is only an echo
 * of a request the summary already lists.
 */
function crossOriginLoadFailureEcho(
  finding: Extract<BehaviourFinding, { kind: "console-message" }>,
  pageUrl: string,
): boolean {
  return finding.text.startsWith("Failed to load resource") && !sameOrigin(finding.sourceUrl, pageUrl);
}

/**
 * Behaviour evidence that stays its own review row: console errors (except
 * the browser's echo of a cross-origin failed load), and 4xx/5xx responses
 * from the page's own origin. Everything else (console warnings, storage
 * writes, third-party or network-level request failures and their echoes)
 * is rolled into the per-screenshot behaviour summary.
 */
export function behaviourFindingKeepsRow(finding: BehaviourFinding, pageUrl: string): boolean {
  if (finding.kind === "console-message") {
    return finding.level === "error" && !crossOriginLoadFailureEcho(finding, pageUrl);
  }
  if (finding.kind === "failed-request") {
    return finding.status !== undefined && finding.status >= 400 && sameOrigin(finding.url, pageUrl);
  }
  return false;
}

/** Whether every piece of an issue's behaviour evidence belongs in the summary. */
export function behaviourIssueRollsUp(issue: Issue, pageUrl: string): boolean {
  if (issue.type === "storage-change") return true;
  if (issue.type !== "console-message" && issue.type !== "failed-request") return false;
  const findings = [
    ...(issue.behaviour ? [issue.behaviour] : []),
    ...(issue.occurrences ?? []).flatMap((occurrence) => occurrence.behaviour ? [occurrence.behaviour] : []),
  ];
  // Evidence written before structured behaviour fields cannot prove it is low-signal.
  if (findings.length === 0) return false;
  return findings.every((finding) => !behaviourFindingKeepsRow(finding, pageUrl));
}

function plural(count: number, singular: string, pluralForm: string): string {
  return `${count} ${count === 1 ? singular : pluralForm}`;
}

/** "7 console messages · 1 failed request · 125 storage writes" (zero counts left out). */
export function behaviourSummaryText(
  counts: Pick<ReviewManifestBehaviourSummary, "console_messages" | "failed_requests" | "storage_writes">,
): string {
  return [
    counts.console_messages ? plural(counts.console_messages, "console message", "console messages") : "",
    counts.failed_requests ? plural(counts.failed_requests, "failed request", "failed requests") : "",
    counts.storage_writes ? plural(counts.storage_writes, "storage write", "storage writes") : "",
  ].filter(Boolean).join(" · ");
}

/**
 * Keys a review-state.json `issues` map may hold: every manifest issue id plus
 * each capture's behaviour summary id. Every reader that checks review state
 * against its manifest uses this one list.
 */
export function reviewableIds(manifest: Pick<ReviewManifest, "issues" | "captures">): Set<string> {
  return new Set([
    ...manifest.issues.map((issue) => issue.id),
    ...manifest.captures.flatMap((capture) => capture.behaviour_summary ? [capture.behaviour_summary.id] : []),
  ]);
}
