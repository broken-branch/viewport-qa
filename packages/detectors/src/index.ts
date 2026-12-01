import type {
  DetectedIssue,
  ElementMetric,
  Rect,
  RgbaColor,
  Snapshot,
} from "@vqa/contract";

export type Detector = (snapshot: Snapshot) => DetectedIssue[];

const heuristic = (text: string) => ({ kind: "heuristic" as const, text });

function round(rect: Rect): Rect {
  return {
    x: Math.round(rect.x),
    y: Math.round(rect.y),
    width: Math.round(rect.width),
    height: Math.round(rect.height),
  };
}

function isAncestor(
  elements: ElementMetric[],
  maybeAncestor: number,
  index: number,
): boolean {
  let cursor = elements[index]?.parent ?? -1;
  while (cursor !== -1) {
    if (cursor === maybeAncestor) return true;
    cursor = elements[cursor]?.parent ?? -1;
  }
  return false;
}

function subtreeHasText(
  byParent: Map<number, ElementMetric[]>,
  element: ElementMetric,
): boolean {
  if (element.hasDirectText) return true;
  const children = byParent.get(element.index) ?? [];
  return children.some((child) => subtreeHasText(byParent, child));
}

function childrenByParent(
  elements: ElementMetric[],
): Map<number, ElementMetric[]> {
  const map = new Map<number, ElementMetric[]>();
  for (const element of elements) {
    const list = map.get(element.parent);
    if (list) list.push(element);
    else map.set(element.parent, [element]);
  }
  return map;
}

const SCROLLABLE = new Set(["auto", "scroll", "overlay"]);
/** overflow-x / overflow-y values that clip content along that axis. */
const CLIPS = new Set(["hidden", "clip", ...SCROLLABLE]);

// ---------------------------------------------------------------------------
// carousel tracks (Swiper, Splide, scroll-snap strips, marquees, tickers)
// ---------------------------------------------------------------------------

/**
 * "moved": the track's clip is a scroll container, or the track carries a
 * transform (every slider library and CSS marquee positions its track that
 * way) and looks like a slider: at least three slides, or a box at least
 * 1.5x its clip's size along the track. A transform alone is not enough
 * (translateZ(0), scale, a translateY reveal). "static": only the shape
 * matches, which a row of controls cut off by its parent can share.
 *
 * A vertical track (one column of slides, clipped along y) is only ever
 * "moved", and only by a transform: every block layout is a column, so the
 * column shape alone, or a column in a scroller, says nothing. Its slides
 * must also share one layout height, as a vertical Swiper's, a Splide ttb
 * list's and a ticker's do, and a card's paragraphs rarely do.
 */
type CarouselAxis = "x" | "y";

interface CarouselTrack {
  kind: "moved" | "static";
  axis: CarouselAxis;
  /** Index of the element whose overflow clips the track (the track itself or its parent). */
  clip: number;
}

const CAROUSEL_MIN_SLIDES = 3;
const CAROUSEL_WIDE_TRACK_RATIO = 1.5;
/** Neighbouring slides may meet at the edge by at most this share of the smaller element's size along the track. */
const CAROUSEL_EDGE_OVERLAP_SHARE = 0.2;
/** Slides of a vertical track share one layout height, within this many pixels. */
const CAROUSEL_SLIDE_HEIGHT_TOLERANCE = 1;

/** Where a rect starts and how long it is along the track's axis (`main`) and across it (`cross`). */
const AXES = {
  x: {
    start: (rect: Rect) => rect.x,
    size: (rect: Rect) => rect.width,
    crossStart: (rect: Rect) => rect.y,
    crossSize: (rect: Rect) => rect.height,
    overflow: (element: ElementMetric) => element.overflowX,
  },
  y: {
    start: (rect: Rect) => rect.y,
    size: (rect: Rect) => rect.height,
    crossStart: (rect: Rect) => rect.x,
    crossSize: (rect: Rect) => rect.width,
    overflow: (element: ElementMetric) => element.overflowY,
  },
} as const;

/**
 * Items share one line along `axis` (a row for x, a column for y): each
 * starts past the previous one, on a common band across the axis.
 */
function inOneLine(items: ElementMetric[], axis: CarouselAxis): boolean {
  const { start, crossStart, crossSize } = AXES[axis];
  const sorted = [...items].sort((a, b) => start(a.rect) - start(b.rect));
  for (let i = 1; i < sorted.length; i++) {
    const a = sorted[i - 1]!.rect;
    const b = sorted[i]!.rect;
    const crossOverlap =
      Math.min(crossStart(a) + crossSize(a), crossStart(b) + crossSize(b)) - Math.max(crossStart(a), crossStart(b));
    if (start(b) <= start(a) || crossOverlap < Math.min(crossSize(a), crossSize(b)) * 0.5) return false;
  }
  return true;
}

function sameLayoutHeight(items: ElementMetric[]): boolean {
  const heights = items.map((item) => item.clientHeight);
  return Math.min(...heights) > 0 &&
    Math.max(...heights) - Math.min(...heights) <= CAROUSEL_SLIDE_HEIGHT_TOLERANCE;
}

/**
 * A carousel track is a line of two or more slides clipped along that line
 * by the track itself or its parent (the library's viewport), with at least
 * one slide wholly outside that clip: there are more slides than fit, and
 * the carousel shows them by moving. Slides running past the track's box and
 * neighbouring slides touching are how it works, not a broken layout.
 */
function carouselTracks(
  elements: ElementMetric[],
  byParent: Map<number, ElementMetric[]>,
): Map<number, CarouselTrack> {
  const tracks = new Map<number, CarouselTrack>();
  for (const track of elements) {
    if (!track.visible) continue;
    const parent = track.parent >= 0 ? elements[track.parent] : undefined;
    const slides = (byParent.get(track.index) ?? []).filter(
      (child) => child.rect.width > 0 && child.rect.height > 0,
    );
    if (slides.length < 2) continue;
    for (const axis of ["x", "y"] as const) {
      const { start, size, overflow } = AXES[axis];
      const clip = CLIPS.has(overflow(track))
        ? track
        : parent && CLIPS.has(overflow(parent)) ? parent : undefined;
      if (!clip || clip.tag === "html" || clip.tag === "body") continue;
      const box = clip.visibleRect;
      if (size(box) <= 0) continue;
      if (!inOneLine(slides, axis)) continue;
      const hiddenSlide = slides.some(
        (slide) =>
          start(slide.rect) >= start(box) + size(box) - 1 ||
          start(slide.rect) + size(slide.rect) <= start(box) + 1,
      );
      if (!hiddenSlide) continue;
      const slider =
        track.transformed &&
        (slides.length >= CAROUSEL_MIN_SLIDES || size(track.rect) >= size(clip.rect) * CAROUSEL_WIDE_TRACK_RATIO);
      if (axis === "y") {
        if (slider && sameLayoutHeight(slides)) tracks.set(track.index, { kind: "moved", axis, clip: clip.index });
      } else {
        const kind = slider || SCROLLABLE.has(clip.overflowX) ? "moved" : "static";
        tracks.set(track.index, { kind, axis, clip: clip.index });
      }
      break;
    }
  }
  return tracks;
}

/**
 * Every carousel track above `element`, nearest first, each with the slide
 * that holds the element. A carousel inside a slide of another carousel
 * gives two entries.
 */
function carouselSlidesOf(
  elements: ElementMetric[],
  tracks: Map<number, CarouselTrack>,
  element: ElementMetric,
): { track: number; slide: number }[] {
  const chain: { track: number; slide: number }[] = [];
  let child = element.index;
  let cursor = element.parent;
  while (cursor !== -1) {
    if (tracks.has(cursor)) chain.push({ track: cursor, slide: child });
    child = cursor;
    cursor = elements[cursor]?.parent ?? -1;
  }
  return chain;
}

/** Some carousel above `element` is moved: what it hides comes back when it moves. */
function onMovedCarousel(
  elements: ElementMetric[],
  tracks: Map<number, CarouselTrack>,
  element: ElementMetric,
): boolean {
  return carouselSlidesOf(elements, tracks, element).some((entry) => tracks.get(entry.track)!.kind === "moved");
}

// ---------------------------------------------------------------------------
// page-overflow: the document is wider than the viewport (horizontal scroll)
// ---------------------------------------------------------------------------

export const detectPageOverflow: Detector = ({ page, elements }) => {
  if (page.scrollWidth <= page.viewportWidth + 1) return [];
  let culprit: ElementMetric | undefined;
  for (const element of elements) {
    if (!element.visible) continue;
    const right = element.rect.x + element.rect.width;
    if (right <= page.viewportWidth + 8) continue;
    if (!culprit || right > culprit.rect.x + culprit.rect.width)
      culprit = element;
  }
  const overflowPx = page.scrollWidth - page.viewportWidth;
  return [
    {
      type: "page-overflow",
      severity: "high",
      confidence: "high",
      confidenceReasons: ["Visible page content extends beyond the viewport and widens the document."],
      selector: culprit?.selector ?? "html",
      description:
        `Page scrolls horizontally: document is ${page.scrollWidth}px wide in a ${page.viewportWidth}px viewport ` +
        `(${overflowPx}px overflow)` +
        (culprit ? `; widest offender: ${culprit.selector}` : ""),
      rect: culprit
        ? round(culprit.rect)
        : {
            x: 0,
            y: 0,
            width: page.viewportWidth,
            height: page.viewportHeight,
          },
      heuristicSuggestion: heuristic(
        "Constrain the offending element (max-width: 100%, min-width: 0 on flex children, or overflow-x: hidden on a deliberate bleed) so the document fits the viewport width.",
      ),
    },
  ];
};

// ---------------------------------------------------------------------------
// element-overflow: content wider than its container (non-scrollable)
// ---------------------------------------------------------------------------

const OVERFLOW_PAINT_TOLERANCE = 5;

export const detectElementOverflow: Detector = ({ elements }) => {
  const issues: DetectedIssue[] = [];
  const tracks = carouselTracks(elements, childrenByParent(elements));
  for (const element of elements) {
    if (!element.visible || element.srOnly) continue;
    if (element.tag === "html" || element.tag === "body") continue; // covered by page-overflow
    if (element.clientWidth <= 0) continue;
    if (SCROLLABLE.has(element.overflowX)) continue; // intentionally scrollable
    if (element.scrollWidth <= element.clientWidth + OVERFLOW_PAINT_TOLERANCE) continue;
    const left = element.rect.x;
    // rect is the painted box, clientWidth a layout width: inside a scale()
    // transform they differ, so convert the width to painted pixels too.
    const right = left + element.clientWidth * element.layoutScale.x;
    // Only what is painted outside the box is a spill: a descendant clipped by
    // this element or an ancestor (a carousel track, an overflow:hidden card)
    // never reaches the viewer.
    const clipLeft = element.clipRect ? element.clipRect.x : -Infinity;
    const clipRight = element.clipRect ? element.clipRect.x + element.clipRect.width : Infinity;
    const descendants = elements.filter(
      (candidate) => candidate.visible && isAncestor(elements, element.index, candidate.index),
    );
    const paintedCulprit = descendants
      .filter((candidate) =>
        candidate.visibleRect.width > 0 &&
        (candidate.visibleRect.x < left - OVERFLOW_PAINT_TOLERANCE ||
          candidate.visibleRect.x + candidate.visibleRect.width > right + OVERFLOW_PAINT_TOLERANCE),
      )
      .sort((a, b) =>
        (b.visibleRect.x + b.visibleRect.width - right) - (a.visibleRect.x + a.visibleRect.width - right),
      )[0];
    const directTextSpills = element.overflowX === "visible" && element.textRects.some(
      (rect) =>
        Math.max(rect.x, clipLeft) < left - 1 ||
        Math.min(rect.x + rect.width, clipRight) > right + 1,
    );
    if (!paintedCulprit && !directTextSpills) continue;
    // Slides past a carousel track's box are the carousel working; a slide
    // whose own content spills is still reported on that slide.
    // element-overflow measures along x, so only a horizontal track explains it.
    const horizontal = tracks.get(element.index);
    const track = directTextSpills || horizontal?.axis !== "x" ? undefined : horizontal.kind;
    if (track === "moved") continue;
    const source = paintedCulprit ?? element;
    issues.push({
      type: "element-overflow",
      severity: "medium",
      confidence: track === "static" ? "needs-confirmation" : "high",
      confidenceReasons: track === "static"
        ? ["A row of items runs past a clipping parent like a carousel track, but nothing moves it; confirm visually."]
        : ["Rendered content crosses the container boundary by more than the layout-noise tolerance."],
      selector: element.selector,
      semanticName: source.semanticName,
      elementFingerprint: `visible-spill:${source.elementFingerprint}`,
      description:
        `Content overflows its container horizontally: ${element.selector} has ` +
        `scrollWidth ${element.scrollWidth}px > clientWidth ${element.clientWidth}px ` +
        `(overflow-x: ${element.overflowX}).`,
      rect: round(element.rect),
      heuristicSuggestion: heuristic(
        "Let the content shrink (max-width: 100%; overflow-wrap: break-word; min-width: 0 for flex/grid children) or make the container scrollable on purpose (overflow-x: auto).",
      ),
    });
  }
  return issues;
};

// ---------------------------------------------------------------------------
// overlap: two content-bearing elements whose boxes intersect
// ---------------------------------------------------------------------------

const MEDIA_TAGS = new Set(["img", "picture", "video", "canvas", "svg"]);

/** Share of `inner` that lies within `outer`, 0..1. */
function containedShare(inner: Rect, outer: Rect): number {
  const width = Math.min(inner.x + inner.width, outer.x + outer.width) - Math.max(inner.x, outer.x);
  const height = Math.min(inner.y + inner.height, outer.y + outer.height) - Math.max(inner.y, outer.y);
  const area = inner.width * inner.height;
  return area > 0 && width > 0 && height > 0 ? (width * height) / area : 0;
}

/**
 * A visible image, or a layer painted with one, that the element's box sits
 * on. Text or a control placed over a photo is composition (a hero, a card,
 * a caption), so neither contrast nor overlap can be judged from CSS alone.
 */
function underlyingImage(elements: ElementMetric[], element: ElementMetric): ElementMetric | undefined {
  if (MEDIA_TAGS.has(element.tag)) return undefined;
  return elements.find((candidate) =>
    candidate.visible &&
    (MEDIA_TAGS.has(candidate.tag) || candidate.hasBackgroundImage) &&
    candidate.index !== element.index &&
    !isAncestor(elements, element.index, candidate.index) &&
    !isAncestor(elements, candidate.index, element.index) &&
    candidate.visibleRect.width >= 40 && candidate.visibleRect.height >= 40 &&
    containedShare(element.visibleRect, candidate.visibleRect) >= 0.9);
}

function rectsIntersect(a: Rect, b: Rect): boolean {
  return (
    a.x < b.x + b.width && b.x < a.x + a.width &&
    a.y < b.y + b.height && b.y < a.y + a.height
  );
}

const OVERLAP_MIN_DIM = 8;
const OVERLAP_MIN_AREA = 100;
const OVERLAP_CANDIDATE_CAP = 1500;
/** Intersection >= this share of the smaller box counts as containment. */
const OVERLAP_CONTAINMENT_RATIO = 0.9;

/**
 * True when `maybeStretched` is a stretched-link (whole-card hit target) and
 * `other` is the covered card itself or content inside it: an intentional
 * overlap, not a defect.
 */
function stretchedLinkCovers(
  elements: ElementMetric[],
  maybeStretched: ElementMetric,
  other: ElementMetric,
): boolean {
  if (maybeStretched.stretchedTarget < 0) return false;
  return (
    other.index === maybeStretched.stretchedTarget ||
    isAncestor(elements, maybeStretched.stretchedTarget, other.index)
  );
}

export const detectOverlap: Detector = ({ elements }) => {
  const candidates = elements
    .filter(
      (element) =>
        element.visible &&
        element.position !== "fixed" &&
        element.position !== "sticky" &&
        (element.hasDirectText || element.interactive || element.tag === "img"),
    )
    .slice(0, OVERLAP_CANDIDATE_CAP);
  const tracks = carouselTracks(elements, childrenByParent(elements));
  const slides = new Map(
    candidates.map((element) => [element.index, carouselSlidesOf(elements, tracks, element)]),
  );
  const issues: DetectedIssue[] = [];
  for (let i = 0; i < candidates.length; i++) {
    for (let j = i + 1; j < candidates.length; j++) {
      const a = candidates[i]!;
      const b = candidates[j]!;
      if (
        isAncestor(elements, a.index, b.index) ||
        isAncestor(elements, b.index, a.index)
      )
        continue;
      if (
        stretchedLinkCovers(elements, a, b) ||
        stretchedLinkCovers(elements, b, a)
      )
        continue;
      // A fixed layer (modal, cookie banner, sticky bar) sits over the page by
      // design; only elements in the same layer can collide.
      if (a.inFixedLayer !== b.inFixedLayer) continue;
      // Two elements are on different slides of the nearest track above both
      // of them: with nested carousels, an inner slide's content and the
      // next outer slide meet on the outer track.
      const chainB = slides.get(b.index)!;
      const slideA = slides.get(a.index)!.find((entry) => chainB.some((other) => other.track === entry.track));
      const slideB = slideA && chainB.find((entry) => entry.track === slideA.track);
      const shared = slideA && tracks.get(slideA.track);
      const acrossSlides = slideA !== undefined && slideB !== undefined && slideA.slide !== slideB.slide;
      // Text or a control laid over a photo is composition, not a collision.
      if (MEDIA_TAGS.has(a.tag) !== MEDIA_TAGS.has(b.tag)) {
        const [media, laid] = MEDIA_TAGS.has(a.tag) ? [a, b] : [b, a];
        if (containedShare(laid.visibleRect, media.visibleRect) >= 0.9) continue;
      }
      // Cheap pass on raw boxes; a pair that does not even touch there is
      // done. Pairs that do are judged on what is actually painted: the boxes
      // clipped by ancestor overflow (image wrappers, carousels, scrollers).
      if (!rectsIntersect(a.rect, b.rect)) continue;
      const av = a.visibleRect;
      const bv = b.visibleRect;
      const left = Math.max(av.x, bv.x);
      const right = Math.min(av.x + av.width, bv.x + bv.width);
      const top = Math.max(av.y, bv.y);
      const bottom = Math.min(av.y + av.height, bv.y + bv.height);
      const width = right - left;
      const height = bottom - top;
      if (width < OVERLAP_MIN_DIM || height < OVERLAP_MIN_DIM) continue;
      if (width * height < OVERLAP_MIN_AREA) continue;
      // Neighbouring slides of a moved carousel meet at the edge by design
      // (an emphasised active slide, coverflow). A deeper overlap (negative
      // margin, wrong spacing) stays a finding, at needs-confirmation below.
      // Depth is measured along the track on the unclipped boxes, so a slide
      // half hidden by the carousel's viewport does not make a deep overlap
      // look shallow.
      const along = shared && AXES[shared.axis];
      const edgeOfMovedTrack =
        acrossSlides &&
        shared?.kind === "moved" &&
        along !== undefined &&
        Math.min(along.start(a.rect) + along.size(a.rect), along.start(b.rect) + along.size(b.rect)) -
          Math.max(along.start(a.rect), along.start(b.rect)) <=
          Math.min(along.size(a.rect), along.size(b.rect)) * CAROUSEL_EDGE_OVERLAP_SHARE;
      if (edgeOfMovedTrack) continue;
      // Severity calibration: one box sitting almost entirely inside/over the
      // other is usually an intentional overlay/badge -> medium; a partial
      // collision of two content boxes is the genuinely broken case -> high.
      const smallerArea = Math.min(av.width * av.height, bv.width * bv.height);
      const contained =
        smallerArea > 0 &&
        width * height >= smallerArea * OVERLAP_CONTAINMENT_RATIO;
      const positionedComposition =
        a.position === "absolute" ||
        b.position === "absolute" ||
        a.transformed ||
        b.transformed;
      const obstructsControl = a.interactive || b.interactive;
      const confidence = acrossSlides || (!obstructsControl && (positionedComposition || contained))
        ? "needs-confirmation" as const
        : "high" as const;
      issues.push({
        type: "overlap",
        severity: contained ? "medium" : "high",
        confidence,
        confidenceReasons: confidence === "high"
          ? ["Independent text or control regions visibly intersect without an intentional composition signal."]
          : acrossSlides
            ? [shared?.kind === "moved"
              ? "Slides of a carousel track overlap by more than an edge; confirm visually."
              : "Neighbouring slides of a carousel-shaped row touch, but nothing moves the row; confirm visually."]
            : ["Positioning, transforms, or near-containment can indicate intentional layering; confirm visually."],
        selector: a.selector,
        otherSelector: b.selector,
        description:
          `${a.selector} and ${b.selector} overlap by ${Math.round(width)}x${Math.round(height)}px; ` +
          (contained
            ? `one sits almost entirely over the other (possibly an intentional overlay -- verify visually).`
            : `neither is an ancestor of the other, so they likely collide unintentionally.`),
        rect: round({
          x: Math.min(av.x, bv.x),
          y: Math.min(av.y, bv.y),
          width: Math.max(av.x + av.width, bv.x + bv.width) - Math.min(av.x, bv.x),
          height: Math.max(av.y + av.height, bv.y + bv.height) - Math.min(av.y, bv.y),
        }),
        heuristicSuggestion: heuristic(
          "Check absolute/negative-margin positioning and fixed sizes at this viewport; give the elements flow layout (flex/grid with gap) or enough room so their boxes no longer intersect.",
        ),
      });
    }
  }
  return issues;
};

// ---------------------------------------------------------------------------
// wrapping: one-word-per-line columns and forced mid-word breaks
// ---------------------------------------------------------------------------

/**
 * Number of rendered text lines. Each text-line box is one row; boxes on the
 * same row (bidi runs, inline children) share a vertical band. Falls back to a
 * box-height estimate when no line boxes were recorded.
 */
function textLineCount(element: ElementMetric): number {
  if (element.textRects.length === 0) {
    return element.lineHeightPx > 0 ? Math.round(element.rect.height / element.lineHeightPx) : 0;
  }
  const rows = [...element.textRects].sort((a, b) => a.y - b.y);
  let count = 0;
  let rowBottom = -Infinity;
  for (const rect of rows) {
    if (rect.y >= rowBottom - rect.height / 2) count += 1;
    rowBottom = Math.max(rowBottom, rect.y + rect.height);
  }
  return count;
}

export const detectWrapping: Detector = ({ elements }) => {
  const issues: DetectedIssue[] = [];
  for (const element of elements) {
    if (!element.visible || !element.hasDirectText) continue;
    if (element.lineHeightPx <= 0) continue;
    const lineCount = textLineCount(element);

    // One-word-per-line column.
    if (
      element.wordCount >= 4 &&
      lineCount >= 3 &&
      element.wordCount / Math.max(lineCount, 1) < 1.5
    ) {
      issues.push({
        type: "wrapping",
        severity: "medium",
        selector: element.selector,
        description:
          `Text wraps to roughly one word per line: ${element.selector} shows ` +
          `${element.wordCount} words over ~${lineCount} lines in a ${Math.round(element.rect.width)}px-wide box.`,
        rect: round(element.rect),
        heuristicSuggestion: heuristic(
          "Widen the column at this breakpoint (adjust flex-basis/width or stack the layout) so the text gets a usable measure.",
        ),
      });
      continue;
    }

    // Mid-word break: the longest word is wider than the box, yet nothing
    // overflows horizontally, so the word must have been broken.
    if (
      element.longestWordWidth > element.clientWidth + 2 &&
      element.clientWidth > 0 &&
      (element.wordBreakRisky || element.scrollWidth <= element.clientWidth + 2)
    ) {
      issues.push({
        type: "wrapping",
        severity: "medium",
        selector: element.selector,
        description:
          `Likely mid-word break: the longest word in ${element.selector} measures ` +
          `${Math.round(element.longestWordWidth)}px but the box is ${element.clientWidth}px wide` +
          (element.wordBreakRisky
            ? " (word-break/overflow-wrap forces arbitrary breaks)."
            : "."),
        rect: round(element.rect),
        heuristicSuggestion: heuristic(
          "Give the box room for the longest word, hyphenate (hyphens: auto), or shorten the copy; avoid word-break: break-all on prose.",
        ),
      });
    }
  }
  return issues;
};

// ---------------------------------------------------------------------------
// cramped-spacing: sibling content elements touching (< 2px gap)
// ---------------------------------------------------------------------------

const CRAMPED_MAX_GAP = 2;
/** Half the vertical leading of an element's text lines: the visible air above or below its glyphs. */
function halfLeading(element: ElementMetric): number {
  return Math.max(0, element.lineHeightPx - element.fontSizePx) / 2;
}

export const detectCrampedSpacing: Detector = ({ elements }) => {
  const issues: DetectedIssue[] = [];
  const byParent = childrenByParent(elements);
  for (const children of byParent.values()) {
    const content = children.filter(
      (child) =>
        child.visible &&
        (child.hasDirectText || child.interactive) &&
        child.position !== "fixed" &&
        // Inline runs (spans in a paragraph) wrap onto consecutive lines;
        // the "gap" between them is line spacing, not block layout.
        child.display !== "inline",
    );
    for (let i = 0; i < content.length; i++) {
      for (let j = i + 1; j < content.length; j++) {
        const a = content[i]!;
        const b = content[j]!;
        // Vertical stack: b below a, columns overlapping.
        const horizontalOverlap =
          Math.min(a.rect.x + a.rect.width, b.rect.x + b.rect.width) -
          Math.max(a.rect.x, b.rect.x);
        const verticalOverlap =
          Math.min(a.rect.y + a.rect.height, b.rect.y + b.rect.height) -
          Math.max(a.rect.y, b.rect.y);
        // Stacked text is judged by the air between glyphs, not boxes: the
        // leading that line-height adds around each line separates a
        // zero-margin title from its subtitle; text at line-height 1 does not.
        const boxGap = b.rect.y - (a.rect.y + a.rect.height);
        const verticalGap = a.hasDirectText && b.hasDirectText
          ? boxGap + halfLeading(a) + halfLeading(b)
          : boxGap;
        const horizontalGap = b.rect.x - (a.rect.x + a.rect.width);
        const stackedTight =
          horizontalOverlap > Math.min(a.rect.width, b.rect.width) * 0.5 &&
          verticalGap >= -1 &&
          verticalGap < CRAMPED_MAX_GAP;
        const rowTight =
          verticalOverlap > Math.min(a.rect.height, b.rect.height) * 0.5 &&
          horizontalGap >= -1 &&
          horizontalGap < CRAMPED_MAX_GAP;
        if (!stackedTight && !rowTight) continue;
        const visuallySeparated =
          a.hasVisibleBorder ||
          b.hasVisibleBorder ||
          (a.hasVisibleBackground && b.hasVisibleBackground) ||
          (a.interactive && b.interactive);
        if (visuallySeparated) continue;
        const gap = stackedTight ? verticalGap : horizontalGap;
        issues.push({
          type: "cramped-spacing",
          severity: "low",
          confidence: "needs-confirmation",
          confidenceReasons: ["Unseparated content boxes are unusually close, but readability still needs visual confirmation."],
          selector: a.selector,
          otherSelector: b.selector,
          description:
            `${a.selector} and ${b.selector} are ${stackedTight ? "stacked" : "side by side"} with a ` +
            `${Math.max(0, Math.round(gap))}px gap; content blocks touching each other read as cramped.`,
          rect: round({
            x: Math.min(a.rect.x, b.rect.x),
            y: Math.min(a.rect.y, b.rect.y),
            width:
              Math.max(a.rect.x + a.rect.width, b.rect.x + b.rect.width) -
              Math.min(a.rect.x, b.rect.x),
            height:
              Math.max(a.rect.y + a.rect.height, b.rect.y + b.rect.height) -
              Math.min(a.rect.y, b.rect.y),
          }),
          heuristicSuggestion: heuristic(
            "Add breathing room between the siblings (margin, or gap on the flex/grid parent) -- 8px or more usually reads as intentional.",
          ),
        });
      }
    }
  }
  return issues;
};

// ---------------------------------------------------------------------------
// excessive-gap: a gap far larger than the surrounding vertical rhythm
// ---------------------------------------------------------------------------

const EXCESSIVE_FLOOR_PX = 64;
const EXCESSIVE_RATIO = 3;

export const detectExcessiveGap: Detector = ({ elements }) => {
  const issues: DetectedIssue[] = [];
  const byParent = childrenByParent(elements);
  for (const children of byParent.values()) {
    const flow = children
      .filter(
        (child) =>
          child.visible &&
          child.position !== "fixed" &&
          child.position !== "absolute",
      )
      .sort((a, b) => a.rect.y - b.rect.y);
    if (flow.length < 4) continue;
    const gaps: { gap: number; a: ElementMetric; b: ElementMetric }[] = [];
    for (let i = 0; i < flow.length - 1; i++) {
      const a = flow[i]!;
      const b = flow[i + 1]!;
      const gap = b.rect.y - (a.rect.y + a.rect.height);
      if (gap >= 0) gaps.push({ gap, a, b });
    }
    if (gaps.length < 3) continue;
    const sorted = gaps.map((entry) => entry.gap).sort((x, y) => x - y);
    const median = sorted[Math.floor(sorted.length / 2)]!;
    for (const { gap, a, b } of gaps) {
      if (
        gap < EXCESSIVE_FLOOR_PX ||
        gap < median * EXCESSIVE_RATIO ||
        median <= 0
      )
        continue;
      issues.push({
        type: "excessive-gap",
        severity: "low",
        selector: a.selector,
        otherSelector: b.selector,
        description:
          `Unusually large vertical gap: ${Math.round(gap)}px between ${a.selector} and ${b.selector}, ` +
          `while the surrounding rhythm is ~${Math.round(median)}px.`,
        rect: round({
          x: Math.min(a.rect.x, b.rect.x),
          y: a.rect.y + a.rect.height,
          width: Math.max(a.rect.width, b.rect.width),
          height: gap,
        }),
        heuristicSuggestion: heuristic(
          "Check for a collapsed/empty element or an oversized margin at this breakpoint; align the gap with the surrounding spacing scale.",
        ),
      });
    }
  }
  return issues;
};

// ---------------------------------------------------------------------------
// clipped-text: text taller than a container that hides vertical overflow
// ---------------------------------------------------------------------------

export const detectClippedText: Detector = ({ elements }) => {
  const issues: DetectedIssue[] = [];
  const byParent = childrenByParent(elements);
  const tracks = carouselTracks(elements, byParent);
  for (const element of elements) {
    if (!element.visible || element.srOnly || element.clientHeight <= 0)
      continue;
    if (element.overflowY !== "hidden" && element.overflowY !== "clip")
      continue;
    // overflow:hidden on the document itself is a scroll lock (a modal is
    // open); the page below is still there, not cut off.
    if (element.tag === "html" || element.tag === "body") continue;
    if (element.scrollHeight <= element.clientHeight + 2) continue;
    if (!subtreeHasText(byParent, element)) continue;
    const clipTop = element.rect.y;
    const clipBottom = clipTop + element.clientHeight * element.layoutScale.y;
    // Slides of a moved vertical carousel that this element clips run past
    // it by design: the next slide peeks in, the rest wait their turn.
    const onSlideClippedHere = (candidate: ElementMetric) =>
      carouselSlidesOf(elements, tracks, candidate).some((entry) => {
        const track = tracks.get(entry.track)!;
        return track.axis === "y" && track.kind === "moved" && track.clip === element.index;
      });
    const textCandidates = [
      element,
      ...elements.filter((candidate) => isAncestor(elements, element.index, candidate.index)),
    ].filter((candidate) => !onSlideClippedHere(candidate));
    const crossingText = textCandidates.some((candidate) =>
      candidate.textRects.some(
        (rect) => rect.y < clipTop - 1 || rect.y + rect.height > clipBottom + 1,
      ),
    );
    if (!crossingText) continue;
    issues.push({
      type: "clipped-text",
      severity: "high",
      confidence: "high",
      confidenceReasons: ["A rendered text rectangle crosses an active clipping boundary."],
      selector: element.selector,
      description:
        `Text is cut off: ${element.selector} needs ${element.scrollHeight}px but is clipped at ` +
        `${element.clientHeight}px (overflow-y: ${element.overflowY}).`,
      rect: round(element.rect),
      heuristicSuggestion: heuristic(
        "Let the container grow (min-height/auto height), truncate deliberately with text-overflow or line-clamp, or shorten the content.",
      ),
    });
  }
  return issues;
};

// ---------------------------------------------------------------------------
// offscreen-interactive: interactive elements a user cannot reach
// ---------------------------------------------------------------------------

export const detectOffscreenInteractive: Detector = ({ page, elements }) => {
  const issues: DetectedIssue[] = [];
  const tracks = carouselTracks(elements, childrenByParent(elements));
  for (const element of elements) {
    if (!element.visible || !element.interactive) continue;
    const { x, y, width, height } = element.rect;
    const right = x + width;
    const bottom = y + height;
    // A non-fixed element inside a scrollable ancestor is reachable by
    // scrolling that container even when its page coordinates fall outside the
    // document's own scroll bounds (app-shell pages where <main> scrolls, not
    // the document). Below-the-fold on any scrollable surface is NOT an issue.
    const unreachable =
      element.position === "fixed"
        ? right <= 0 ||
          bottom <= 0 ||
          x >= page.viewportWidth ||
          y >= page.viewportHeight
        : !element.hasScrollableAncestor &&
          (right <= 0 ||
            bottom <= 0 ||
            x >= page.scrollWidth - 1 ||
            y >= page.scrollHeight - 1);
    if (!unreachable) continue;
    // A same-page link parked above or left of the page is the standard
    // skip-link pattern (revealed on focus), not a control users lost.
    if (element.inPageLink && (bottom <= 0 || right <= 0)) continue;
    // Anything parked thousands of pixels off-canvas (left: -9999px) was hidden
    // on purpose; a layout bug lands a control a few hundred pixels out.
    if (right <= -2000 || bottom <= -2000) continue;
    // A control on a slide the carousel has moved out of view comes back when
    // the carousel moves (arrows, swipe, autoplay).
    // With nested carousels, any moved one above the control brings it back.
    if (element.position !== "fixed" && onMovedCarousel(elements, tracks, element)) continue;
    issues.push({
      type: "offscreen-interactive",
      severity: "high",
      selector: element.selector,
      description:
        `Interactive element ${element.selector} (<${element.tag}>) sits at ` +
        `(${Math.round(x)}, ${Math.round(y)}), outside the reachable ` +
        `${element.position === "fixed" ? "viewport" : "page"} area, so users cannot operate it.`,
      rect: round(element.rect),
      heuristicSuggestion: heuristic(
        "If the element should be hidden, hide it accessibly (hidden attribute or display: none); otherwise fix the positioning so it lands inside the page.",
      ),
    });
  }
  return issues;
};

// ---------------------------------------------------------------------------
// contrast: WCAG 2 relative-luminance contrast for rendered direct text
// ---------------------------------------------------------------------------

function linearChannel(channel: number): number {
  const normalized = Math.min(255, Math.max(0, channel)) / 255;
  return normalized <= 0.04045
    ? normalized / 12.92
    : ((normalized + 0.055) / 1.055) ** 2.4;
}

function relativeLuminance(color: RgbaColor): number {
  return (
    0.2126 * linearChannel(color.red) +
    0.7152 * linearChannel(color.green) +
    0.0722 * linearChannel(color.blue)
  );
}

export function contrastRatio(foreground: RgbaColor, background: RgbaColor) {
  const lighter = Math.max(
    relativeLuminance(foreground),
    relativeLuminance(background),
  );
  const darker = Math.min(
    relativeLuminance(foreground),
    relativeLuminance(background),
  );
  return (lighter + 0.05) / (darker + 0.05);
}

function colorLabel(color: RgbaColor): string {
  return `rgb(${Math.round(color.red)}, ${Math.round(color.green)}, ${Math.round(color.blue)})`;
}

export const detectContrast: Detector = ({ elements }) => {
  const issues: DetectedIssue[] = [];
  for (const element of elements) {
    if (
      !element.visible ||
      !element.hasDirectText ||
      !element.textExpectedVisible ||
      element.srOnly ||
      element.hasBackgroundImage ||
      underlyingImage(elements, element)
    ) {
      continue;
    }
    const foreground = element.renderedTextColor;
    const background = element.effectiveBackgroundColor;
    const ratio = contrastRatio(foreground, background);
    const largeText =
      element.fontSizePx >= 24 ||
      (element.fontSizePx >= 18.66 && element.fontWeight >= 700);
    const threshold = largeText ? 3 : 4.5;
    if (ratio + 0.001 >= threshold) continue;
    issues.push({
      type: "contrast",
      severity: "high",
      confidence: "high",
      confidenceReasons: ["The measured flat-color text contrast is below the applicable WCAG AA threshold."],
      selector: element.selector,
      description:
        `Text contrast is ${ratio.toFixed(2)}:1 for ${colorLabel(foreground)} on ` +
        `${colorLabel(background)}; WCAG AA requires ${threshold.toFixed(1)}:1 for ` +
        `${largeText ? "large" : "normal"} text (${element.fontSizePx.toFixed(1)}px, weight ${element.fontWeight}).`,
      rect: round(element.rect),
      heuristicSuggestion: heuristic(
        `Change the text or background color so this ${largeText ? "large-text" : "normal-text"} pairing reaches at least ${threshold.toFixed(1)}:1 contrast.`,
      ),
    });
  }
  return issues;
};

// ---------------------------------------------------------------------------
// font-rendering: unavailable requested faces and broken text geometry
// ---------------------------------------------------------------------------

export const detectFontRendering: Detector = ({ elements }) => {
  const issues: DetectedIssue[] = [];
  // A font that fails to load fails for every element that requests it. One
  // finding per family, anchored on its first affected element, says that
  // once instead of once per paragraph.
  const missingFamilies = new Map<string, ElementMetric[]>();
  for (const element of elements) {
    if (
      !element.hasDirectText ||
      !element.textExpectedVisible ||
      element.srOnly
    ) {
      continue;
    }
    if (element.rect.width <= 0.5 || element.rect.height <= 0.5) {
      issues.push({
        type: "font-rendering",
        severity: "high",
        selector: element.selector,
        description:
          `Rendered text has a zero-dimension box: ${element.selector} measures ` +
          `${element.rect.width.toFixed(1)}x${element.rect.height.toFixed(1)}px.`,
        rect: round(element.rect),
        heuristicSuggestion: heuristic(
          "Restore a non-zero text box by checking width/height constraints, transforms, and the surrounding layout; hide the content explicitly if it is not meant to render.",
        ),
      });
      continue;
    }
    if (element.fontFaceStatus === "missing") {
      const affected = missingFamilies.get(element.requestedFontFamily) ?? [];
      affected.push(element);
      missingFamilies.set(element.requestedFontFamily, affected);
      continue;
    }
    const horizontalOverflow =
      element.clientWidth > 0 &&
      element.scrollWidth > element.clientWidth + 2;
    const verticalOverflow =
      element.clientHeight > 0 &&
      element.scrollHeight > element.clientHeight + 2;
    if (!horizontalOverflow && !verticalOverflow) continue;
    issues.push({
      type: "font-rendering",
      severity: "high",
      selector: element.selector,
      description:
        `Rendered text overflows its ${element.clientWidth}x${element.clientHeight}px box: ` +
        `text layout needs ${element.scrollWidth}x${element.scrollHeight}px` +
        ` (${[
          horizontalOverflow ? "horizontal" : "",
          verticalOverflow ? "vertical" : "",
        ]
          .filter(Boolean)
          .join(" and ")} overflow).`,
      rect: round(element.rect),
      heuristicSuggestion: heuristic(
        "Let the text container grow or wrap, or use deliberate truncation; verify the loaded font and line-height do not exceed fixed box dimensions.",
      ),
    });
  }
  for (const [family, affected] of missingFamilies) {
    const first = affected[0]!;
    const others = affected.length - 1;
    issues.push({
      type: "font-rendering",
      severity: "medium",
      selector: first.selector,
      description:
        `Font "${family}" failed to load, so text renders in a fallback face from the stack ` +
        `"${first.fontFamily}". First affected: ${first.selector}` +
        (others > 0 ? `; ${others} other text element${others === 1 ? "" : "s"} on this page use the same font.` : "."),
      rect: round(first.rect),
      heuristicSuggestion: heuristic(
        "Fix the @font-face source/CORS path or remove the unavailable family, and keep an intentional fallback stack with compatible metrics.",
      ),
    });
  }
  return issues;
};

// ---------------------------------------------------------------------------
// color: deterministic near-invisible foreground/background collisions
// ---------------------------------------------------------------------------

const NEAR_INVISIBLE_CHANNEL_DELTA = 12;

export const detectColor: Detector = ({ elements }) => {
  const issues: DetectedIssue[] = [];
  for (const element of elements) {
    if (
      !element.visible ||
      !element.hasDirectText ||
      !element.textExpectedVisible ||
      element.srOnly ||
      element.hasBackgroundImage ||
      underlyingImage(elements, element)
    ) {
      continue;
    }
    const foreground = element.renderedTextColor;
    const background = element.effectiveBackgroundColor;
    const channelDelta = Math.max(
      Math.abs(foreground.red - background.red),
      Math.abs(foreground.green - background.green),
      Math.abs(foreground.blue - background.blue),
    );
    if (channelDelta > NEAR_INVISIBLE_CHANNEL_DELTA) continue;
    const ratio = contrastRatio(foreground, background);
    issues.push({
      type: "color",
      severity: "high",
      selector: element.selector,
      description:
        `Text is nearly indistinguishable from its background: ${colorLabel(foreground)} on ` +
        `${colorLabel(background)} (largest RGB channel difference ${channelDelta.toFixed(1)}, contrast ${ratio.toFixed(2)}:1).`,
      rect: round(element.rect),
      heuristicSuggestion: heuristic(
        "Choose a visibly distinct foreground/background pair and verify that inherited color, opacity, and background styles are intentional.",
      ),
    });
  }
  return issues;
};

// ---------------------------------------------------------------------------

export const ALL_DETECTORS: readonly Detector[] = [
  detectPageOverflow,
  detectElementOverflow,
  detectOverlap,
  detectWrapping,
  detectCrampedSpacing,
  detectExcessiveGap,
  detectClippedText,
  detectOffscreenInteractive,
  detectContrast,
  detectFontRendering,
  detectColor,
];

export function runDetectors(
  snapshot: Snapshot,
  detectors: readonly Detector[] = ALL_DETECTORS,
): DetectedIssue[] {
  return detectors.flatMap((detector) => detector(snapshot));
}
