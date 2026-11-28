import type {
  CaptureNetworkSummary,
  CaptureWarning,
  CaptureWarningEvidence,
  CaptureWarningSignal,
  PageMetrics,
  ViewportResult,
} from "@vqa/contract";
import { describeViewport } from "./viewports.js";

/**
 * Thresholds for calling a capture "not representative". They are deliberately
 * conservative: a normal page, including a short one or one with a missing
 * asset, must never trip them. See docs/report-formats.md.
 */
export const CAPTURE_QUALITY_THRESHOLDS = {
  /** A blocked-asset verdict needs at least this many same-origin requests... */
  minSameOriginRequests: 4,
  /** ...at least this many of them answered 429 or 403... */
  minBlockedRequests: 3,
  /** ...and blocked responses must be more than this share of them. */
  blockedShare: 0.5,
  /** "About one viewport tall": document height at most this multiple of the viewport height. */
  shortPageViewports: 1.25,
  /** A 200-status challenge page has at most this much visible text. */
  challengeTextMaxLength: 600,
  /** Human lead-ins (CLI, report header, handoff) show at most this many evidence lines; JSON keeps all. */
  maxLeadEvidenceLines: 5,
} as const;

export const CAPTURE_WARNING_MESSAGE =
  "This capture is not representative: the site rate-limited or challenged the scan.";

/**
 * Phrases shown by common bot-challenge and interstitial pages. Matched only
 * on a short page with very little text, so an ordinary page that mentions one
 * of them in passing is not affected.
 */
const CHALLENGE_PHRASES: readonly RegExp[] = [
  /\bpress\s*(?:&|and)\s*hold\b/iu,
  /\bverify(?:ing)?\s+(?:that\s+)?you\s+are\s+(?:a\s+)?human\b(?!\s+resources)/iu,
  /\bare\s+you\s+a\s+(?:robot|human)\s*\?/iu,
  /\bchecking\s+(?:if\s+the\s+site\s+connection\s+is\s+secure|your\s+browser(?=\s+before\b))/iu,
  /\benable\s+javascript\s+and\s+cookies\s+to\s+continue\b/iu,
  /\bunusual\s+traffic\s+from\s+your\s+(?:computer|network)\b/iu,
];

/** The challenge phrase in `text`, when the page reads like a bot challenge. */
export function matchChallengeText(text: string): string | undefined {
  const compact = text.replace(/\s+/gu, " ").trim();
  if (compact.length === 0 || compact.length > CAPTURE_QUALITY_THRESHOLDS.challengeTextMaxLength) {
    return undefined;
  }
  for (const phrase of CHALLENGE_PHRASES) {
    const match = phrase.exec(compact);
    if (match) return match[0];
  }
  return undefined;
}

function isShortPage(page: PageMetrics): boolean {
  return page.viewportHeight > 0 &&
    page.scrollHeight <= page.viewportHeight * CAPTURE_QUALITY_THRESHOLDS.shortPageViewports;
}

function blockedCounts(network: CaptureNetworkSummary): string {
  const blocked = network.rateLimited + network.forbidden;
  const statuses = network.rateLimited > 0 && network.forbidden > 0
    ? `429 or 403 (${network.rateLimited} × 429, ${network.forbidden} × 403)`
    : network.rateLimited > 0 ? "429" : "403";
  return `${blocked} of ${network.sameOriginRequests} same-origin requests got ${statuses}`;
}

/**
 * Judge one capture. Returns evidence only when the site visibly rate-limited
 * or challenged the browser; returns undefined for every ordinary page.
 */
export function assessCapture(input: {
  network: CaptureNetworkSummary;
  page: PageMetrics;
  /** Challenge phrase found on the page (see matchChallengeText). */
  challengePhrase?: string;
}): CaptureWarningEvidence | undefined {
  const { network, page, challengePhrase } = input;
  const limits = CAPTURE_QUALITY_THRESHOLDS;
  const blocked = network.rateLimited + network.forbidden;
  const short = isShortPage(page);
  // A tall page whose same-origin API answers 403 is usually a logged-out
  // app, not a block: 403s alone count only when the page also collapsed to
  // about one viewport. Enough 429s count on any page.
  const mostlyBlocked = network.sameOriginRequests >= limits.minSameOriginRequests &&
    blocked >= limits.minBlockedRequests &&
    blocked > network.sameOriginRequests * limits.blockedShare &&
    (network.rateLimited >= limits.minBlockedRequests || short);
  const documentBlocked = network.documentStatus === 429 || network.documentStatus === 403;
  const flagged = mostlyBlocked ||
    (documentBlocked && (short || challengePhrase !== undefined)) ||
    (challengePhrase !== undefined && short);
  if (!flagged) return undefined;

  const signals = new Set<CaptureWarningSignal>();
  if (network.rateLimited > 0 || network.documentStatus === 429) signals.add("rate-limited");
  if (network.forbidden > 0 || network.documentStatus === 403) signals.add("access-denied");
  if (challengePhrase !== undefined) signals.add("challenge-page");

  const evidence: string[] = [];
  if (blocked > 0 && (mostlyBlocked || blocked > 1)) evidence.push(blockedCounts(network));
  if (documentBlocked) evidence.push(`the page itself answered ${network.documentStatus}`);
  if (challengePhrase !== undefined) {
    evidence.push(`the page shows a bot challenge (${JSON.stringify(challengePhrase)})`);
  }
  if (short) {
    evidence.push(`the captured page is ${page.scrollHeight}px tall, about one viewport (${page.viewportHeight}px)`);
  }
  return {
    signals: [...signals].sort(),
    evidence: evidence.join("; "),
  };
}

/** Roll per-capture verdicts up to the report-level warning, or undefined when every capture is fine. */
export function summarizeCaptureWarnings(
  viewports: readonly ViewportResult[],
  reportUrl: string,
): CaptureWarning | undefined {
  const affected = viewports.filter((viewport) => viewport.captureWarning);
  if (affected.length === 0) return undefined;
  const pages = new Set(viewports.map((viewport) => viewport.pageUrl ?? reportUrl));
  const signals = new Set<CaptureWarningSignal>();
  const evidence = affected.map((viewport) => {
    const warning = viewport.captureWarning!;
    warning.signals.forEach((signal) => signals.add(signal));
    const where = [
      pages.size > 1 ? viewport.pageUrl ?? reportUrl : undefined,
      viewport.scenarioLabel,
      describeViewport(viewport.viewport),
    ].filter((part): part is string => Boolean(part)).join(", ");
    return `${where}: ${warning.evidence}`;
  });
  return {
    kind: "not-representative",
    signals: [...signals].sort(),
    message: CAPTURE_WARNING_MESSAGE,
    evidence,
    affectedCaptures: affected.length,
    totalCaptures: viewports.length,
  };
}

/**
 * The evidence lines a human lead-in shows: the first few, then "and N more".
 * The full list stays in the JSON report.
 */
export function leadEvidenceLines(warning: CaptureWarning): string[] {
  const limit = CAPTURE_QUALITY_THRESHOLDS.maxLeadEvidenceLines;
  if (warning.evidence.length <= limit) return [...warning.evidence];
  const hidden = warning.evidence.length - limit;
  return [
    ...warning.evidence.slice(0, limit),
    `and ${hidden} more affected capture${hidden === 1 ? "" : "s"} (full list in the JSON report)`,
  ];
}

/** Human lines that lead a summary or handoff: the warning, then its evidence. */
export function captureWarningLines(warning: CaptureWarning | undefined): string[] {
  if (!warning) return [];
  const scope = warning.affectedCaptures === warning.totalCaptures
    ? `all ${warning.totalCaptures} capture${warning.totalCaptures === 1 ? "" : "s"}`
    : `${warning.affectedCaptures} of ${warning.totalCaptures} captures`;
  return [
    `WARNING: ${warning.message} Findings below may describe the block page, not the site (${scope} affected).`,
    ...leadEvidenceLines(warning).map((line) => `  - ${line}`),
  ];
}
