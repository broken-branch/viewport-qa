import { describe, expect, it } from "vitest";
import type { ElementMetric, PageMetrics, Snapshot } from "@vqa/contract";
import {
  detectClippedText,
  detectColor,
  detectContrast,
  detectCrampedSpacing,
  detectElementOverflow,
  detectExcessiveGap,
  detectFontRendering,
  detectOffscreenInteractive,
  detectOverlap,
  detectPageOverflow,
  detectWrapping,
  runDetectors,
} from "../src/index.js";

const basePage: PageMetrics = {
  scrollWidth: 390,
  scrollHeight: 2000,
  viewportWidth: 390,
  viewportHeight: 844,
};

let counter = 0;

function el(overrides: Partial<ElementMetric>): ElementMetric {
  counter += 1;
  const element: ElementMetric = {
    index: overrides.index ?? counter,
    parent: -1,
    tag: "div",
    selector: overrides.selector ?? `div:nth-child(${counter})`,
    semanticName: "synthetic content",
    elementFingerprint: overrides.selector ?? `synthetic:${counter}`,
    rect: { x: 0, y: 0, width: 100, height: 20 },
    visibleRect: overrides.rect ?? { x: 0, y: 0, width: 100, height: 20 },
    clipRect: null,
    clientWidth: 100,
    clientHeight: 20,
    scrollWidth: 100,
    scrollHeight: 20,
    layoutScale: { x: 1, y: 1 },
    position: "static",
    transformed: false,
    display: "block",
    overflowX: "visible",
    overflowY: "visible",
    visible: true,
    interactive: false,
    inPageLink: false,
    inFixedLayer: false,
    srOnly: false,
    hasScrollableAncestor: false,
    stretchedTarget: -1,
    hasDirectText: true,
    textRects: [{ x: 0, y: 0, width: 100, height: 20 }],
    hasVisibleBorder: false,
    hasVisibleBackground: false,
    textExpectedVisible: true,
    wordCount: 5,
    longestWordWidth: 40,
    fontSizePx: 16,
    fontWeight: 400,
    lineHeightPx: 24,
    fontFamily: "sans-serif",
    requestedFontFamily: "sans-serif",
    fontFaceStatus: "untracked",
    textColor: { red: 0, green: 0, blue: 0, alpha: 1 },
    renderedTextColor: { red: 0, green: 0, blue: 0, alpha: 1 },
    effectiveBackgroundColor: {
      red: 255,
      green: 255,
      blue: 255,
      alpha: 1,
    },
    hasBackgroundImage: false,
    wordBreakRisky: false,
    ...overrides,
  };
  if (overrides.textColor && !overrides.renderedTextColor) {
    element.renderedTextColor = overrides.textColor;
  }
  return element;
}

function snap(
  elements: ElementMetric[],
  page: Partial<PageMetrics> = {},
): Snapshot {
  return { page: { ...basePage, ...page }, elements };
}

describe("detectPageOverflow", () => {
  it("flags a document wider than the viewport and names the culprit", () => {
    const culprit = el({
      selector: "div#wide",
      rect: { x: 0, y: 100, width: 3000, height: 40 },
    });
    const issues = detectPageOverflow(snap([culprit], { scrollWidth: 3000 }));
    expect(issues).toHaveLength(1);
    expect(issues[0]!.type).toBe("page-overflow");
    expect(issues[0]!.severity).toBe("high");
    expect(issues[0]!.selector).toBe("div#wide");
  });

  it("stays silent when the page fits", () => {
    expect(detectPageOverflow(snap([el({})]))).toHaveLength(0);
  });
});

describe("detectElementOverflow", () => {
  it("flags visible painted content outside a non-scrollable container", () => {
    const box = el({ index: 0, selector: "div#box", clientWidth: 200, scrollWidth: 320, hasDirectText: false, textRects: [], rect: { x: 0, y: 0, width: 200, height: 40 } });
    const spill = el({ index: 1, parent: 0, selector: "p#spill", rect: { x: 0, y: 0, width: 320, height: 24 } });
    const issues = detectElementOverflow(
      snap([box, spill]),
    );
    expect(issues).toHaveLength(1);
    expect(issues[0]!.type).toBe("element-overflow");
  });

  it("skips intentionally scrollable containers", () => {
    const issues = detectElementOverflow(
      snap([el({ clientWidth: 200, scrollWidth: 320, overflowX: "auto" })]),
    );
    expect(issues).toHaveLength(0);
  });

  it("suppresses a 5px delta and scroll metrics without painted spill", () => {
    const five = el({ index: 0, clientWidth: 200, scrollWidth: 205, rect: { x: 0, y: 0, width: 200, height: 40 } });
    const nested = el({ index: 1, clientWidth: 200, scrollWidth: 280, hasDirectText: false, textRects: [], rect: { x: 0, y: 50, width: 200, height: 40 } });
    expect(detectElementOverflow(snap([five, nested]))).toHaveLength(0);
  });

  // Inside a scale() transform, rect is painted pixels while client and
  // scroll sizes stay layout pixels (fixtures/scaled-overflow.html).
  it("ignores a panorama its overflow:hidden frame clips inside a scale(1.15) slide", () => {
    const frame = el({ index: 0, selector: "div#frame", overflowX: "hidden", overflowY: "hidden", clientWidth: 240, scrollWidth: 400, layoutScale: { x: 1.15, y: 1.15 }, hasDirectText: false, textRects: [], rect: { x: 10, y: 0, width: 276, height: 92 } });
    const panorama = el({ index: 1, parent: 0, selector: "div#panorama", hasDirectText: false, textRects: [], layoutScale: { x: 1.15, y: 1.15 }, rect: { x: 10, y: 0, width: 460, height: 92 } });
    panorama.visibleRect = { x: 10, y: 0, width: 276, height: 92 };
    expect(detectElementOverflow(snap([frame, panorama]))).toEqual([]);
  });

  it("still flags content wider than an unclipped box inside scale(1.15)", () => {
    const box = el({ index: 0, selector: "div#box", clientWidth: 200, scrollWidth: 235, layoutScale: { x: 1.15, y: 1.15 }, hasDirectText: false, textRects: [], rect: { x: 10, y: 0, width: 230, height: 46 } });
    const wide = el({ index: 1, parent: 0, selector: "div#wide", hasDirectText: false, textRects: [], layoutScale: { x: 1.15, y: 1.15 }, rect: { x: 10, y: 0, width: 270.25, height: 46 } });
    expect(detectElementOverflow(snap([box, wide])).map((issue) => issue.selector)).toEqual(["div#box"]);
  });

  it("flags content wider than an unclipped box inside scale(0.8) though it ends inside the layout width", () => {
    const box = el({ index: 0, selector: "div#box", clientWidth: 200, scrollWidth: 230, layoutScale: { x: 0.8, y: 0.8 }, hasDirectText: false, textRects: [], rect: { x: 10, y: 0, width: 160, height: 32 } });
    const wider = el({ index: 1, parent: 0, selector: "div#wider", hasDirectText: false, textRects: [], layoutScale: { x: 0.8, y: 0.8 }, rect: { x: 10, y: 0, width: 184, height: 32 } });
    expect(detectElementOverflow(snap([box, wider])).map((issue) => issue.selector)).toEqual(["div#box"]);
  });
});

describe("detectOverlap", () => {
  it("flags two colliding text boxes", () => {
    const a = el({
      index: 0,
      selector: "div#a",
      rect: { x: 10, y: 30, width: 160, height: 60 },
    });
    const b = el({
      index: 1,
      selector: "div#b",
      rect: { x: 90, y: 50, width: 160, height: 60 },
    });
    const issues = detectOverlap(snap([a, b]));
    expect(issues).toHaveLength(1);
    expect(issues[0]!.type).toBe("overlap");
    expect(issues[0]!.otherSelector).toBe("div#b");
    // Partial content-on-content collision stays high severity.
    expect(issues[0]!.severity).toBe("high");
    expect(issues[0]!.confidence).toBe("high");
  });

  it("downgrades full containment (overlay/badge pattern) to medium", () => {
    const big = el({
      index: 0,
      selector: "div#big",
      rect: { x: 0, y: 0, width: 300, height: 200 },
    });
    const badge = el({
      index: 1,
      selector: "span#badge",
      rect: { x: 10, y: 10, width: 60, height: 24 },
    });
    const issues = detectOverlap(snap([big, badge]));
    expect(issues).toHaveLength(1);
    expect(issues[0]!.severity).toBe("medium");
    expect(issues[0]!.confidence).toBe("needs-confirmation");
  });

  it("keeps positioned collage layering as a suggestion needing confirmation", () => {
    const a = el({ index: 0, position: "absolute", transformed: true, rect: { x: 0, y: 0, width: 180, height: 80 } });
    const b = el({ index: 1, rect: { x: 60, y: 30, width: 180, height: 80 } });
    expect(detectOverlap(snap([a, b]))[0]!.confidence).toBe("needs-confirmation");
  });

  it("keeps a visibly obstructed control high confidence despite positioning", () => {
    const control = el({ index: 0, tag: "button", interactive: true, position: "absolute", rect: { x: 0, y: 0, width: 180, height: 80 } });
    const obstruction = el({ index: 1, position: "absolute", rect: { x: 20, y: 20, width: 180, height: 80 } });
    expect(detectOverlap(snap([control, obstruction]))[0]!.confidence).toBe("high");
  });

  it("suppresses stretched-link overlaps with the covered card's content", () => {
    const card = el({
      index: 0,
      selector: "div#card",
      position: "relative",
      hasDirectText: false,
      rect: { x: 0, y: 0, width: 300, height: 120 },
    });
    const title = el({
      index: 1,
      parent: 0,
      selector: "h3#title",
      rect: { x: 16, y: 16, width: 268, height: 24 },
    });
    const link = el({
      index: 2,
      parent: 0,
      selector: "a#stretch",
      tag: "a",
      interactive: true,
      hasDirectText: false,
      stretchedTarget: 0,
      rect: { x: 0, y: 0, width: 300, height: 120 },
    });
    expect(detectOverlap(snap([card, title, link]))).toHaveLength(0);
  });

  it("still flags a stretched link colliding with content outside its card", () => {
    const card = el({
      index: 0,
      selector: "div#card",
      position: "relative",
      hasDirectText: false,
      rect: { x: 0, y: 0, width: 300, height: 120 },
    });
    const link = el({
      index: 1,
      parent: 0,
      selector: "a#stretch",
      tag: "a",
      interactive: true,
      hasDirectText: false,
      stretchedTarget: 0,
      rect: { x: 0, y: 0, width: 300, height: 160 },
    });
    const outside = el({
      index: 2,
      selector: "p#outside",
      rect: { x: 0, y: 130, width: 300, height: 24 },
    });
    const issues = detectOverlap(snap([card, link, outside]));
    expect(issues.length).toBeGreaterThan(0);
    expect(
      issues.some(
        (issue) =>
          issue.selector === "a#stretch" || issue.otherSelector === "p#outside",
      ),
    ).toBe(true);
  });

  it("ignores ancestor-descendant pairs", () => {
    const parent = el({
      index: 0,
      selector: "div#p",
      rect: { x: 0, y: 0, width: 300, height: 100 },
    });
    const child = el({
      index: 1,
      parent: 0,
      selector: "a#c",
      rect: { x: 10, y: 10, width: 100, height: 40 },
    });
    expect(detectOverlap(snap([parent, child]))).toHaveLength(0);
  });

  it("ignores tiny intersections", () => {
    const a = el({ index: 0, rect: { x: 0, y: 0, width: 100, height: 20 } });
    const b = el({ index: 1, rect: { x: 98, y: 0, width: 100, height: 20 } });
    expect(detectOverlap(snap([a, b]))).toHaveLength(0);
  });
});

describe("detectWrapping", () => {
  it("flags one-word-per-line columns", () => {
    // 8 words rendered as 8 line boxes in a 44px column.
    const issues = detectWrapping(
      snap([
        el({
          selector: "div#col",
          wordCount: 8,
          rect: { x: 0, y: 0, width: 44, height: 192 },
          textRects: Array.from({ length: 8 }, (_, line) => ({ x: 0, y: line * 24, width: 40, height: 24 })),
        }),
      ]),
    );
    expect(issues).toHaveLength(1);
    expect(issues[0]!.type).toBe("wrapping");
    expect(issues[0]!.description).toContain("one word per line");
  });

  it("flags mid-word breaks when the longest word exceeds the box", () => {
    const issues = detectWrapping(
      snap([
        el({
          selector: "div#narrow",
          wordCount: 1,
          longestWordWidth: 260,
          clientWidth: 80,
          scrollWidth: 80,
          rect: { x: 0, y: 0, width: 80, height: 96 },
          wordBreakRisky: true,
        }),
      ]),
    );
    expect(issues).toHaveLength(1);
    expect(issues[0]!.description).toContain("mid-word");
  });

  it("accepts healthy paragraphs", () => {
    const issues = detectWrapping(
      snap([
        el({
          wordCount: 40,
          rect: { x: 0, y: 0, width: 600, height: 96 },
          longestWordWidth: 80,
          clientWidth: 600,
        }),
      ]),
    );
    expect(issues).toHaveLength(0);
  });
});

describe("detectCrampedSpacing", () => {
  it("flags stacked text siblings whose glyphs touch", () => {
    // line-height equals font size, so a zero-margin stack has no leading.
    const parent = el({ index: 0, hasDirectText: false, selector: "div#wrap" });
    const first = el({
      index: 1,
      parent: 0,
      selector: "p#one",
      rect: { x: 0, y: 0, width: 300, height: 16 },
      lineHeightPx: 16,
    });
    const second = el({
      index: 2,
      parent: 0,
      selector: "p#two",
      rect: { x: 0, y: 16, width: 300, height: 16 },
      lineHeightPx: 16,
    });
    const issues = detectCrampedSpacing(snap([parent, first, second]));
    expect(issues).toHaveLength(1);
    expect(issues[0]!.type).toBe("cramped-spacing");
  });

  it("accepts a zero-margin stack whose line-height leaves air between lines", () => {
    // 16px text at line-height 24 keeps ~4px of leading on each side.
    const parent = el({ index: 0, hasDirectText: false, selector: "div#card" });
    const title = el({ index: 1, parent: 0, selector: "p#title", rect: { x: 0, y: 0, width: 300, height: 24 } });
    const subtitle = el({ index: 2, parent: 0, selector: "p#subtitle", rect: { x: 0, y: 24, width: 300, height: 24 } });
    expect(detectCrampedSpacing(snap([parent, title, subtitle]))).toHaveLength(0);
  });

  it("accepts siblings with normal spacing", () => {
    const parent = el({ index: 0, hasDirectText: false });
    const first = el({
      index: 1,
      parent: 0,
      rect: { x: 0, y: 0, width: 300, height: 24 },
    });
    const second = el({
      index: 2,
      parent: 0,
      rect: { x: 0, y: 40, width: 300, height: 24 },
    });
    expect(detectCrampedSpacing(snap([parent, first, second]))).toHaveLength(0);
  });

  it("suppresses bordered cells, painted cards, and segmented controls", () => {
    const parent = el({ index: 0, hasDirectText: false });
    const bordered = [
      el({ index: 1, parent: 0, hasVisibleBorder: true, rect: { x: 0, y: 0, width: 120, height: 40 } }),
      el({ index: 2, parent: 0, hasVisibleBorder: true, rect: { x: 120, y: 0, width: 120, height: 40 } }),
    ];
    const cards = [
      el({ index: 3, parent: 0, hasVisibleBackground: true, rect: { x: 0, y: 60, width: 120, height: 40 } }),
      el({ index: 4, parent: 0, hasVisibleBackground: true, rect: { x: 120, y: 60, width: 120, height: 40 } }),
    ];
    const segments = [
      el({ index: 5, parent: 0, interactive: true, rect: { x: 0, y: 120, width: 120, height: 40 } }),
      el({ index: 6, parent: 0, interactive: true, rect: { x: 120, y: 120, width: 120, height: 40 } }),
    ];
    expect(detectCrampedSpacing(snap([parent, ...bordered, ...cards, ...segments]))).toHaveLength(0);
  });
});

describe("detectExcessiveGap", () => {
  it("flags a gap far above the sibling rhythm", () => {
    const parent = el({ index: 0, hasDirectText: false });
    const children = [0, 1, 2, 3].map((i) =>
      el({
        index: i + 1,
        parent: 0,
        selector: `p#g${i}`,
        rect: { x: 0, y: [0, 40, 80, 520][i]!, width: 300, height: 24 },
      }),
    );
    const issues = detectExcessiveGap(snap([parent, ...children]));
    expect(issues).toHaveLength(1);
    expect(issues[0]!.type).toBe("excessive-gap");
    expect(issues[0]!.selector).toBe("p#g2");
  });

  it("accepts uniform rhythm", () => {
    const parent = el({ index: 0, hasDirectText: false });
    const children = [0, 1, 2, 3].map((i) =>
      el({
        index: i + 1,
        parent: 0,
        rect: { x: 0, y: i * 40, width: 300, height: 24 },
      }),
    );
    expect(detectExcessiveGap(snap([parent, ...children]))).toHaveLength(0);
  });
});

describe("detectClippedText", () => {
  it("flags hidden-overflow containers with cut-off text", () => {
    const issues = detectClippedText(
      snap([
        el({
          selector: "div#clip",
          overflowY: "hidden",
          clientHeight: 28,
          scrollHeight: 120,
          textRects: [{ x: 0, y: 0, width: 100, height: 90 }],
        }),
      ]),
    );
    expect(issues).toHaveLength(1);
    expect(issues[0]!.type).toBe("clipped-text");
    expect(issues[0]!.severity).toBe("high");
  });

  it("flags clipping when the text lives in a descendant", () => {
    const clip = el({
      index: 0,
      selector: "div#clip",
      overflowY: "hidden",
      clientHeight: 28,
      scrollHeight: 120,
      hasDirectText: false,
    });
    const inner = el({ index: 1, parent: 0, selector: "p#inner", textRects: [{ x: 0, y: 0, width: 100, height: 90 }] });
    expect(detectClippedText(snap([clip, inner]))).toHaveLength(1);
  });

  it("ignores scroll-height inflation from a positioned collage when text stays inside", () => {
    const clip = el({ index: 0, overflowY: "hidden", clientHeight: 60, scrollHeight: 140, hasDirectText: false, textRects: [], rect: { x: 0, y: 0, width: 200, height: 60 } });
    const collage = el({ index: 1, parent: 0, position: "absolute", transformed: true, textRects: [{ x: 10, y: 10, width: 120, height: 20 }], rect: { x: 0, y: 0, width: 200, height: 140 } });
    expect(detectClippedText(snap([clip, collage]))).toHaveLength(0);
  });

  it("ignores text that fits its clip inside a scale(1.15) slide", () => {
    const clip = el({ index: 0, selector: "div#fit", overflowY: "hidden", clientHeight: 60, scrollHeight: 90, layoutScale: { x: 1.15, y: 1.15 }, hasDirectText: false, textRects: [], rect: { x: 0, y: 0, width: 276, height: 69 } });
    const text = el({ index: 1, parent: 0, selector: "p#fit-text", layoutScale: { x: 1.15, y: 1.15 }, rect: { x: 0, y: 0, width: 276, height: 69 }, textRects: [{ x: 0, y: 2, width: 140, height: 20 }, { x: 0, y: 25, width: 70, height: 20 }, { x: 0, y: 48, width: 70, height: 20 }] });
    expect(detectClippedText(snap([clip, text]))).toEqual([]);
  });

  it("flags text cut off inside scale(0.8) though it ends inside the layout height", () => {
    const clip = el({ index: 0, selector: "p#cut", overflowY: "hidden", clientHeight: 100, scrollHeight: 120, layoutScale: { x: 0.8, y: 0.8 }, rect: { x: 0, y: 0, width: 192, height: 80 }, textRects: [{ x: 0, y: 1.6, width: 60, height: 15 }, { x: 0, y: 59.6, width: 70, height: 15 }, { x: 0, y: 78.8, width: 70, height: 15 }] });
    expect(detectClippedText(snap([clip])).map((issue) => issue.selector)).toEqual(["p#cut"]);
  });

  it("accepts fitting content and textless containers", () => {
    expect(
      detectClippedText(
        snap([
          el({ overflowY: "hidden", clientHeight: 120, scrollHeight: 120 }),
        ]),
      ),
    ).toHaveLength(0);
    expect(
      detectClippedText(
        snap([
          el({
            overflowY: "hidden",
            clientHeight: 28,
            scrollHeight: 120,
            hasDirectText: false,
          }),
        ]),
      ),
    ).toHaveLength(0);
  });
});

describe("detectOffscreenInteractive", () => {
  it("flags a fixed button parked outside the viewport", () => {
    const issues = detectOffscreenInteractive(
      snap([
        el({
          tag: "button",
          selector: "button#gone",
          interactive: true,
          position: "fixed",
          rect: { x: -300, y: 10, width: 120, height: 40 },
        }),
      ]),
    );
    expect(issues).toHaveLength(1);
    expect(issues[0]!.type).toBe("offscreen-interactive");
  });

  it("accepts reachable interactive elements", () => {
    const issues = detectOffscreenInteractive(
      snap([
        el({
          tag: "a",
          interactive: true,
          rect: { x: 10, y: 900, width: 120, height: 40 },
        }),
      ]),
    );
    expect(issues).toHaveLength(0);
  });

  it("accepts below-the-fold elements inside a scrollable container (app-shell)", () => {
    // Document does not scroll (scrollHeight == viewport) but the element
    // lives in an inner scroller: reachable, not an issue.
    const issues = detectOffscreenInteractive(
      snap(
        [
          el({
            tag: "button",
            interactive: true,
            hasScrollableAncestor: true,
            rect: { x: 33, y: 1500, width: 120, height: 40 },
          }),
        ],
        { scrollHeight: 844 },
      ),
    );
    expect(issues).toHaveLength(0);
  });

  it("still flags elements beyond the document scroll area with no scrollable ancestor", () => {
    const issues = detectOffscreenInteractive(
      snap(
        [
          el({
            tag: "button",
            selector: "button#lost",
            interactive: true,
            rect: { x: 33, y: 1500, width: 120, height: 40 },
          }),
        ],
        { scrollHeight: 844 },
      ),
    );
    expect(issues).toHaveLength(1);
    expect(issues[0]!.selector).toBe("button#lost");
  });
});

describe("detectContrast", () => {
  it("flags normal text below the WCAG AA 4.5:1 threshold", () => {
    const issues = detectContrast(
      snap([
        el({
          selector: "p#low-contrast",
          textColor: { red: 136, green: 136, blue: 136, alpha: 1 },
        }),
      ]),
    );
    expect(issues).toHaveLength(1);
    expect(issues[0]!.type).toBe("contrast");
    expect(issues[0]!.description).toContain("3.54:1");
    expect(issues[0]!.description).toContain("requires 4.5:1");
  });

  it("accepts AA text and applies the 3:1 large-text threshold", () => {
    expect(
      detectContrast(
        snap([
          el({
            selector: "p#healthy",
            textColor: { red: 80, green: 80, blue: 80, alpha: 1 },
          }),
          el({
            selector: "h1#large",
            fontSizePx: 24,
            textColor: { red: 136, green: 136, blue: 136, alpha: 1 },
          }),
        ]),
      ),
    ).toHaveLength(0);
  });

  it("skips text over image backgrounds whose effective color is unknown", () => {
    expect(
      detectContrast(
        snap([
          el({
            textColor: { red: 255, green: 255, blue: 255, alpha: 1 },
            hasBackgroundImage: true,
          }),
        ]),
      ),
    ).toHaveLength(0);
  });
});

describe("detectFontRendering", () => {
  it("flags a failed requested font face with computed-family evidence", () => {
    const issues = detectFontRendering(
      snap([
        el({
          selector: "p#fallback",
          fontFamily: '"Fixture Missing", sans-serif',
          requestedFontFamily: "Fixture Missing",
          fontFaceStatus: "missing",
        }),
      ]),
    );
    expect(issues).toHaveLength(1);
    expect(issues[0]!.type).toBe("font-rendering");
    expect(issues[0]!.severity).toBe("medium");
    expect(issues[0]!.description).toContain("Fixture Missing");
    expect(issues[0]!.description).toContain("fallback");
  });

  it("flags zero-dimension and overflowing rendered text", () => {
    const issues = detectFontRendering(
      snap([
        el({
          selector: "p#zero",
          visible: false,
          rect: { x: 0, y: 0, width: 0, height: 0 },
        }),
        el({
          selector: "p#overflow",
          clientWidth: 100,
          scrollWidth: 240,
        }),
      ]),
    );
    expect(issues).toHaveLength(2);
    expect(issues[0]!.description).toContain("zero-dimension");
    expect(issues[1]!.description).toContain("overflows");
  });

  it("accepts loaded, normally sized text that fits its box", () => {
    expect(
      detectFontRendering(
        snap([
          el({
            fontFamily: '"Fixture Loaded", sans-serif',
            requestedFontFamily: "Fixture Loaded",
            fontFaceStatus: "loaded",
          }),
        ]),
      ),
    ).toHaveLength(0);
  });
});

describe("detectColor", () => {
  it("flags foreground and background colors that are nearly identical", () => {
    const issues = detectColor(
      snap([
        el({
          selector: "p#invisible",
          textColor: { red: 249, green: 249, blue: 249, alpha: 1 },
        }),
      ]),
    );
    expect(issues).toHaveLength(1);
    expect(issues[0]!.type).toBe("color");
    expect(issues[0]!.description).toContain("largest RGB channel difference");
  });

  it("accepts visibly distinct colors", () => {
    expect(
      detectColor(
        snap([
          el({
            textColor: { red: 80, green: 80, blue: 80, alpha: 1 },
          }),
        ]),
      ),
    ).toHaveLength(0);
  });
});

describe("sr-only exclusions", () => {
  const srSpan = () =>
    el({
      selector: "span#sr",
      tag: "span",
      srOnly: true,
      rect: { x: 0, y: 100, width: 1, height: 1 },
      clientWidth: 1,
      clientHeight: 1,
      scrollWidth: 180,
      scrollHeight: 22,
      overflowX: "hidden",
      overflowY: "hidden",
    });

  it("does not report clipped-text for sr-only clamped elements", () => {
    expect(detectClippedText(snap([srSpan()]))).toHaveLength(0);
  });

  it("does not report element-overflow for sr-only clamped elements", () => {
    expect(detectElementOverflow(snap([srSpan()]))).toHaveLength(0);
  });

  it("still reports genuine clipping on non-sr-only elements", () => {
    const clipped = el({
      selector: "div#clip",
      overflowY: "hidden",
      clientHeight: 28,
      scrollHeight: 120,
      textRects: [{ x: 0, y: 0, width: 100, height: 90 }],
    });
    expect(detectClippedText(snap([clipped]))).toHaveLength(1);
  });
});

describe("runDetectors", () => {
  it("aggregates all detectors", () => {
    const wide = el({
      selector: "div#wide",
      rect: { x: 0, y: 0, width: 3000, height: 40 },
    });
    const issues = runDetectors(snap([wide], { scrollWidth: 3000 }));
    expect(issues.some((issue) => issue.type === "page-overflow")).toBe(true);
  });
});

describe("layered-for-effect compositions", () => {
  it("does not report text or a link laid over a photo as an overlap", () => {
    const photo = el({ index: 0, tag: "img", hasDirectText: false, textRects: [], rect: { x: 0, y: 0, width: 800, height: 500 } });
    const caption = el({ index: 1, selector: "p#hero", rect: { x: 40, y: 380, width: 400, height: 60 } });
    const link = el({ index: 2, selector: "a#cta", interactive: true, rect: { x: 40, y: 440, width: 160, height: 40 } });
    expect(detectOverlap(snap([photo, caption, link]))).toHaveLength(0);
    // A photo that only partly covers a paragraph is still a collision.
    const straddling = el({ index: 3, selector: "p#straddle", rect: { x: 700, y: 380, width: 300, height: 60 } });
    expect(detectOverlap(snap([photo, straddling])).map((issue) => issue.type)).toEqual(["overlap"]);
  });

  it("skips contrast and colour checks for text sitting on an image", () => {
    const photo = el({ index: 0, tag: "img", hasDirectText: false, textRects: [], rect: { x: 0, y: 0, width: 800, height: 500 } });
    const white = el({
      index: 1, selector: "h1#hero", rect: { x: 40, y: 200, width: 400, height: 60 },
      renderedTextColor: { red: 255, green: 255, blue: 255, alpha: 1 },
      effectiveBackgroundColor: { red: 250, green: 250, blue: 250, alpha: 1 },
    });
    expect(detectContrast(snap([photo, white]))).toHaveLength(0);
    expect(detectColor(snap([photo, white]))).toHaveLength(0);
    const alone = el({
      index: 1, selector: "h1#alone", rect: { x: 40, y: 900, width: 400, height: 60 },
      renderedTextColor: { red: 255, green: 255, blue: 255, alpha: 1 },
      effectiveBackgroundColor: { red: 250, green: 250, blue: 250, alpha: 1 },
    });
    expect(detectContrast(snap([photo, alone]))).toHaveLength(1);
  });

  it("treats overflow:hidden on the document as a scroll lock, not cut-off text", () => {
    const html = el({ index: 0, tag: "html", hasDirectText: false, textRects: [], overflowY: "hidden", clientHeight: 800, scrollHeight: 4500, rect: { x: 0, y: 0, width: 1280, height: 800 } });
    const text = el({ index: 1, parent: 0, selector: "p#below", rect: { x: 0, y: 1200, width: 400, height: 24 }, textRects: [{ x: 0, y: 1200, width: 400, height: 24 }] });
    expect(detectClippedText(snap([html, text]))).toHaveLength(0);
    const card = el({ ...html, index: 0, tag: "div", selector: "div#card", clientHeight: 28, scrollHeight: 120, rect: { x: 0, y: 0, width: 400, height: 28 } });
    const cardText = el({ ...text, index: 1, parent: 0, selector: "p#in-card", rect: { x: 0, y: 0, width: 400, height: 120 }, textRects: [{ x: 0, y: 0, width: 400, height: 120 }] });
    expect(detectClippedText(snap([card, cardText])).map((issue) => issue.type)).toEqual(["clipped-text"]);
  });

  it("ignores a control parked thousands of pixels off-canvas", () => {
    const parked = el({ index: 0, tag: "button", selector: "button#hidden", interactive: true, rect: { x: -9999, y: 300, width: 100, height: 40 } });
    const nudged = el({ index: 1, tag: "button", selector: "button#lost", interactive: true, rect: { x: -300, y: 300, width: 100, height: 40 } });
    const issues = detectOffscreenInteractive(snap([parked, nudged]));
    expect(issues.map((issue) => issue.selector)).toEqual(["button#lost"]);
  });
});

describe("carousel tracks", () => {
  /** `rect` clipped to `clip`, as the collector's visibleRect. */
  function clipTo(rect: ElementMetric["rect"], clip: ElementMetric["rect"] | null) {
    if (!clip) return rect;
    const x = Math.max(rect.x, clip.x);
    const y = Math.max(rect.y, clip.y);
    const right = Math.min(rect.x + rect.width, clip.x + clip.width);
    const bottom = Math.min(rect.y + rect.height, clip.y + clip.height);
    return right > x && bottom > y ? { x, y, width: right - x, height: bottom - y } : { x, y, width: 0, height: 0 };
  }

  /**
   * The shape a mounted Swiper leaves in a 390px page (fixtures/carousels.html):
   * a 360px clipping viewport, a flex track moved by `shift`, 160px slides
   * 6px apart, each with a title and a link, and an active slide scaled 1.2
   * so its title reaches 10px into the next slide's. `inset` narrows the
   * track inside its clip (Splide's padding option, a scroll-snap strip's
   * padding-inline); `insetEnd` sets the right-hand side on its own (a
   * one-sided peek).
   */
  function carousel({
    clipOverflow = "hidden",
    transformed = true,
    shift = -332,
    inset = 0,
    insetEnd = inset,
    active = 2,
    slideCount = 6,
    slideWidth = 160,
    pitch = slideWidth + 6,
  }: {
    clipOverflow?: string;
    transformed?: boolean;
    shift?: number;
    inset?: number;
    insetEnd?: number;
    active?: number;
    slideCount?: number;
    slideWidth?: number;
    pitch?: number;
  } = {}): ElementMetric[] {
    const elements: ElementMetric[] = [];
    const add = (overrides: Partial<ElementMetric>, clip: ElementMetric["rect"] | null) => {
      const rect = overrides.rect!;
      const element = el({
        index: elements.length,
        hasDirectText: false,
        textRects: [],
        clipRect: clip,
        ...overrides,
        visibleRect: clipTo(rect, clip),
      });
      elements.push(element);
      return element;
    };
    const viewport = add({
      selector: "div#carousel",
      overflowX: clipOverflow,
      rect: { x: 15, y: 0, width: 360, height: 230 },
    }, null);
    const clip = clipOverflow === "visible" ? null : viewport.rect;
    const trackWidth = 360 - inset - insetEnd;
    const track = add({
      parent: viewport.index,
      selector: "div#track",
      display: "flex",
      transformed,
      rect: { x: 15 + inset + shift, y: 10, width: trackWidth, height: 200 },
      clientWidth: trackWidth,
      scrollWidth: (slideCount - 1) * pitch + slideWidth,
    }, clip);
    for (let s = 0; s < slideCount; s++) {
      const scale = s === active ? 1.2 : 1;
      const x = track.rect.x + pitch * s - (slideWidth * (scale - 1)) / 2;
      const width = slideWidth * scale;
      const slide = add({
        parent: track.index,
        selector: `div#slide-${s}`,
        transformed: s === active,
        rect: { x, y: 10 - (200 * (scale - 1)) / 2, width, height: 200 * scale },
        clientWidth: slideWidth,
      }, clip);
      add({
        parent: slide.index,
        selector: `h3#title-${s}`,
        hasDirectText: true,
        rect: { x, y: s === active ? 120 : 124, width, height: s === active ? 29 : 24 },
      }, clip);
      add({
        parent: slide.index,
        tag: "a",
        selector: `a#link-${s}`,
        interactive: true,
        hasDirectText: true,
        rect: { x, y: 170, width: 50, height: 30 },
      }, clip);
    }
    return elements;
  }

  const selectors = (issues: { selector: string; otherSelector?: string }[]) =>
    issues.map((issue) => issue.otherSelector ? `${issue.selector} <> ${issue.otherSelector}` : issue.selector);

  it("does not report a moved Swiper track as overflowing its box", () => {
    expect(detectElementOverflow(snap(carousel()))).toEqual([]);
  });

  it("does not report neighbouring slides of a moved track as overlapping", () => {
    expect(detectOverlap(snap(carousel()))).toEqual([]);
  });

  it("does not report links on slides moved out of view as unreachable", () => {
    expect(detectOffscreenInteractive(snap(carousel()))).toEqual([]);
  });

  it("treats a peeking Splide track and a scroll-snap strip's inner list as tracks", () => {
    // Splide: the list is translated inside a padded overflow:hidden track.
    expect(detectElementOverflow(snap(carousel({ inset: 40, shift: -288 })))).toEqual([]);
    // Scroll-snap: the list is not transformed; the scroller around it moves.
    expect(detectElementOverflow(snap(carousel({ clipOverflow: "auto", transformed: false, inset: 16, shift: 0, active: -1 }))))
      .toEqual([]);
  });

  it("still reports an overlap inside one slide", () => {
    const elements = carousel();
    const slide = elements.find((element) => element.selector === "div#slide-3")!;
    const button = el({
      index: elements.length, parent: slide.index, tag: "button", selector: "button#add",
      interactive: true, rect: { x: 181, y: 20, width: 140, height: 40 },
    });
    const caption = el({
      index: elements.length + 1, parent: slide.index, selector: "p#caption",
      rect: { x: 201, y: 44, width: 120, height: 24 },
    });
    const issues = detectOverlap(snap([...elements, button, caption]));
    expect(selectors(issues)).toEqual(["button#add <> p#caption"]);
    expect(issues[0]!.confidence).toBe("high");
  });

  it("still reports a row of cards spilling out of an unclipped wrapper", () => {
    const issues = detectElementOverflow(snap(carousel({ clipOverflow: "visible", transformed: false, shift: 0, inset: 40, active: -1 })));
    expect(selectors(issues)).toEqual(["div#track"]);
    expect(issues[0]!.confidence).toBe("high");
  });

  it("still reports a row cut off by its parent when no slide is wholly hidden", () => {
    const issues = detectElementOverflow(snap(carousel({ transformed: true, shift: 0, inset: 40, active: -1, slideCount: 2 })));
    expect(selectors(issues)).toEqual(["div#track"]);
    expect(issues[0]!.confidence).toBe("high");
  });

  it("still reports slides of a moved track that overlap deeply, at needs-confirmation", () => {
    // Eight 160px slides 64px apart (a negative margin): neighbours overlap by
    // 96px (60%), not at the edge. Slides 6 and 7 are wholly hidden; slide 5
    // shows only 40px, and its overlap with slide 4 still counts as deep.
    const issues = detectOverlap(snap(carousel({ pitch: 64, shift: 0, active: -1, slideCount: 8 })));
    expect(selectors(issues)).toEqual(expect.arrayContaining(["h3#title-0 <> h3#title-1", "h3#title-4 <> h3#title-5"]));
    expect(issues.every((issue) => issue.type === "overlap" && issue.confidence === "needs-confirmation")).toBe(true);
  });

  it("downgrades a transformed two-card row that does not look like a slider, instead of skipping it", () => {
    // An overflow:hidden padded section with a translateZ(0) row of two 300px
    // cards: the first runs 20px past the row, the second is wholly hidden.
    // Two slides and a track no wider than its clip: the transform alone does
    // not make it a carousel.
    const issues = detectElementOverflow(snap(carousel({ shift: 0, inset: 40, active: -1, slideCount: 2, slideWidth: 300, pitch: 320 })));
    expect(selectors(issues)).toEqual(["div#track"]);
    expect(issues[0]!.confidence).toBe("needs-confirmation");
  });

  it("downgrades a carousel-shaped row that nothing moves to needs-confirmation", () => {
    const elements = carousel({ transformed: false, shift: 0, inset: 40, active: 1 });
    const overflow = detectElementOverflow(snap(elements));
    expect(selectors(overflow)).toEqual(["div#track"]);
    expect(overflow[0]!.confidence).toBe("needs-confirmation");
    const overlap = detectOverlap(snap(elements));
    expect(selectors(overlap)).toEqual(["h3#title-0 <> h3#title-1"]);
    expect(overlap.every((issue) => issue.confidence === "needs-confirmation")).toBe(true);
  });

  // -------------------------------------------------------------------------
  // Edge cases after #20: vertical tracks, one-sided peek, nested carousels.
  // -------------------------------------------------------------------------

  /**
   * The shape a mounted vertical Swiper leaves (fixtures/carousels-edge.html):
   * a 300x`clipHeight` clipping viewport, a column track moved up by `shift`,
   * slides `gap` apart (all `slideHeight` tall, or `heights`), each with a
   * 300x24 title at its top and a 50x30 link at its bottom, and with `media`
   * a 300px-wide image filling the slide. `within` mounts it inside another
   * element (a slide of a horizontal carousel) whose clip box it inherits.
   */
  function verticalCarousel({
    clipOverflow = "hidden",
    transformed = true,
    shift = -332,
    slideCount = 6,
    slideHeight = 160,
    gap = 6,
    heights = [],
    media = false,
    left = 15,
    top = 40,
    clipHeight = 240,
    prefix = "v",
    within,
  }: {
    clipOverflow?: string;
    transformed?: boolean;
    shift?: number;
    slideCount?: number;
    slideHeight?: number;
    gap?: number;
    heights?: number[];
    media?: boolean;
    left?: number;
    top?: number;
    clipHeight?: number;
    prefix?: string;
    within?: { elements: ElementMetric[]; parent: number; clip: ElementMetric["rect"] | null };
  } = {}): ElementMetric[] {
    const elements = within?.elements ?? [];
    const add = (overrides: Partial<ElementMetric>, clip: ElementMetric["rect"] | null) => {
      const rect = overrides.rect!;
      const element = el({
        index: elements.length,
        hasDirectText: false,
        textRects: [],
        clipRect: clip,
        ...overrides,
        visibleRect: clipTo(rect, clip),
      });
      elements.push(element);
      return element;
    };
    const sizes = Array.from({ length: slideCount }, (_, s) => heights[s] ?? slideHeight);
    const trackHeight = sizes.reduce((sum, size) => sum + size, 0) + gap * (slideCount - 1);
    const viewportRect = { x: left, y: top, width: 300, height: clipHeight };
    const viewport = add({
      parent: within?.parent ?? -1,
      selector: `div#${prefix}carousel`,
      overflowX: clipOverflow,
      overflowY: clipOverflow,
      rect: viewportRect,
      clientWidth: 300,
      clientHeight: clipHeight,
      scrollWidth: 300,
      scrollHeight: Math.max(clipHeight, trackHeight + shift),
    }, within?.clip ?? null);
    const clip = clipOverflow === "visible"
      ? within?.clip ?? null
      : within?.clip ? clipTo(viewportRect, within.clip) : viewportRect;
    const track = add({
      parent: viewport.index,
      selector: `div#${prefix}track`,
      display: "flex",
      transformed,
      rect: { x: left, y: top + shift, width: 300, height: trackHeight },
      clientHeight: trackHeight,
      scrollHeight: trackHeight,
    }, clip);
    let y = track.rect.y;
    for (let s = 0; s < slideCount; s++) {
      const height = sizes[s]!;
      const slide = add({
        parent: track.index,
        selector: `div#${prefix}slide-${s}`,
        rect: { x: left, y, width: 300, height },
        clientWidth: 300,
        clientHeight: height,
      }, clip);
      if (media) {
        add({ parent: slide.index, tag: "img", selector: `img#${prefix}img-${s}`, rect: { x: left, y, width: 300, height } }, clip);
      }
      const title = { x: left, y: y + 4, width: 300, height: 24 };
      add({ parent: slide.index, selector: `h3#${prefix}title-${s}`, hasDirectText: true, rect: title, textRects: [title] }, clip);
      const link = { x: left, y: y + height - 34, width: 50, height: 30 };
      add({
        parent: slide.index, tag: "a", selector: `a#${prefix}link-${s}`,
        interactive: true, hasDirectText: true, rect: link, textRects: [link],
      }, clip);
      y += height + gap;
    }
    return elements;
  }

  it("does not report text on slides of a moved vertical track as clipped by its viewport", () => {
    expect(detectClippedText(snap(verticalCarousel()))).toEqual([]);
  });

  it("does not report links on vertical slides moved out of view as unreachable", () => {
    expect(detectOffscreenInteractive(snap(verticalCarousel()))).toEqual([]);
  });

  it("measures neighbouring vertical slides meeting at the edge along y", () => {
    // 160px slides 150px apart: neighbouring images overlap by 10px of their
    // height (6%), but across their whole 300px width.
    expect(detectOverlap(snap(verticalCarousel({ gap: -10, media: true })))).toEqual([]);
  });

  it("still reports vertical slides that overlap deeply, at needs-confirmation", () => {
    // 160px slides 100px apart: neighbours overlap by 60px (37.5%).
    const issues = detectOverlap(snap(verticalCarousel({ gap: -60, media: true })));
    expect(selectors(issues)).toContain("img#vimg-2 <> img#vimg-3");
    expect(issues.every((issue) => issue.confidence === "needs-confirmation")).toBe(true);
  });

  it("still reports an overlap inside one vertical slide", () => {
    const elements = verticalCarousel();
    const slide = elements.find((element) => element.selector === "div#vslide-2")!;
    const button = el({
      index: elements.length, parent: slide.index, tag: "button", selector: "button#vadd",
      interactive: true, rect: { x: 15, y: 80, width: 200, height: 40 },
    });
    const caption = el({
      index: elements.length + 1, parent: slide.index, selector: "p#vcaption",
      rect: { x: 55, y: 104, width: 260, height: 24 },
    });
    const issues = detectOverlap(snap([...elements, button, caption]));
    expect(selectors(issues)).toEqual(["button#vadd <> p#vcaption"]);
    expect(issues[0]!.confidence).toBe("high");
  });

  it("still reports text cut off in a clipped column that nothing moves", () => {
    const issues = detectClippedText(snap(verticalCarousel({ transformed: false })));
    expect(selectors(issues)).toEqual(["div#vcarousel"]);
    expect(issues[0]!.confidence).toBe("high");
  });

  it("still reports text cut off in a transformed column whose items differ in height", () => {
    // A fixed-height overflow:hidden card whose content wrapper carries a
    // transform (translateZ(0), a hover lift): paragraphs, not slides.
    const issues = detectClippedText(snap(verticalCarousel({ shift: 0, slideCount: 5, heights: [70, 130, 90, 160, 110] })));
    expect(selectors(issues)).toEqual(["div#vcarousel"]);
    expect(issues[0]!.confidence).toBe("high");
  });

  it("does not treat a column in a vertical scroller as a carousel", () => {
    // Scrolled columns are everywhere (app shells, chat panes, menus): the
    // scroller alone does not make one a vertical carousel.
    const issues = detectOverlap(snap(verticalCarousel({ clipOverflow: "auto", transformed: false, gap: -60, media: true })));
    expect(selectors(issues)).toEqual(expect.arrayContaining(["img#vimg-3 <> img#vimg-4", "img#vimg-4 <> img#vimg-5"]));
    expect(issues.find((issue) => issue.selector === "img#vimg-3")!.confidence).toBe("high");
    expect(issues.flatMap((issue) => issue.confidenceReasons ?? []).filter((reason) => /carousel/u.test(reason))).toEqual([]);
  });

  it("still reports a column of stacked cards that overlap with no clip and no transform", () => {
    const issues = detectOverlap(snap(verticalCarousel({ clipOverflow: "visible", transformed: false, shift: 0, gap: -60, media: true })));
    expect(selectors(issues)).toEqual(expect.arrayContaining(["img#vimg-0 <> img#vimg-1", "img#vimg-4 <> img#vimg-5"]));
    expect(issues.every((issue) => issue.confidence === "high")).toBe(true);
  });

  it("treats a one-sided peek as a moved track: Splide padding on the right, Swiper at its last slide", () => {
    // Splide `padding: { right: 80 }`: the first slide flush left, the next peeking right.
    const splide = carousel({ insetEnd: 80, shift: 0, active: -1, slideCount: 5, slideWidth: 272, pitch: 280 });
    expect(detectElementOverflow(snap(splide))).toEqual([]);
    expect(detectOverlap(snap(splide))).toEqual([]);
    expect(detectOffscreenInteractive(snap(splide))).toEqual([]);
    // Swiper slidesPerView 1.2 on its last slide: flush right, the previous one peeking left.
    const swiper = carousel({ shift: -1470, active: -1, slideWidth: 300, pitch: 306 });
    expect(detectElementOverflow(snap(swiper))).toEqual([]);
    expect(detectOverlap(snap(swiper))).toEqual([]);
    expect(detectOffscreenInteractive(snap(swiper))).toEqual([]);
  });

  it("keeps a one-sided peek that nothing moves at needs-confirmation", () => {
    const issues = detectElementOverflow(snap(carousel({
      transformed: false, insetEnd: 80, shift: 0, active: -1, slideCount: 5, slideWidth: 272, pitch: 280,
    })));
    expect(selectors(issues)).toEqual(["div#track"]);
    expect(issues[0]!.confidence).toBe("needs-confirmation");
  });

  /**
   * A gallery carousel inside each slide of another (fixtures/carousels-edge.html):
   * an outer 360px viewport at x 15 and a moved track of five 300px slides
   * `outerPitch` apart (290: spaceBetween -10, overlapping cards), on slide
   * 2. Each outer slide holds a 300x120 gallery viewport with a moved track
   * of three 300px photos, each with a caption, then a title and a link.
   */
  function nested({ outerPitch = 290, outerShift = -580 }: { outerPitch?: number; outerShift?: number } = {}) {
    const elements: ElementMetric[] = [];
    const add = (overrides: Partial<ElementMetric>, clip: ElementMetric["rect"] | null) => {
      const rect = overrides.rect!;
      const element = el({
        index: elements.length,
        hasDirectText: false,
        textRects: [],
        clipRect: clip,
        ...overrides,
        visibleRect: clipTo(rect, clip),
      });
      elements.push(element);
      return element;
    };
    const viewport = add({ selector: "div#outer", overflowX: "hidden", overflowY: "hidden", rect: { x: 15, y: 0, width: 360, height: 260 } }, null);
    const outerClip = viewport.rect;
    const track = add({
      parent: viewport.index, selector: "div#outer-track", display: "flex", transformed: true,
      rect: { x: 15 + outerShift, y: 0, width: 360, height: 260 },
    }, outerClip);
    const outerSlides: ElementMetric[] = [];
    for (let o = 0; o < 5; o++) {
      const x = track.rect.x + o * outerPitch;
      const slide = add({ parent: track.index, selector: `div#outer-${o}`, rect: { x, y: 0, width: 300, height: 260 }, clientWidth: 300, clientHeight: 260 }, outerClip);
      outerSlides.push(slide);
      const gallery = add({ parent: slide.index, selector: `div#gallery-${o}`, overflowX: "hidden", overflowY: "hidden", rect: { x, y: 0, width: 300, height: 120 } }, outerClip);
      const innerClip = clipTo(gallery.rect, outerClip);
      const inner = add({ parent: gallery.index, selector: `div#gallery-track-${o}`, display: "flex", transformed: true, rect: { x, y: 0, width: 300, height: 120 } }, innerClip);
      for (let i = 0; i < 3; i++) {
        const photo = add({ parent: inner.index, selector: `div#photo-${o}-${i}`, rect: { x: x + 300 * i, y: 0, width: 300, height: 120 }, clientWidth: 300 }, innerClip);
        add({ parent: photo.index, selector: `p#caption-${o}-${i}`, hasDirectText: true, rect: { x: x + 300 * i, y: 90, width: 300, height: 24 } }, innerClip);
      }
      add({ parent: slide.index, selector: `h3#title-${o}`, hasDirectText: true, rect: { x, y: 130, width: 300, height: 24 } }, outerClip);
      add({ parent: slide.index, tag: "a", selector: `a#link-${o}`, interactive: true, hasDirectText: true, rect: { x, y: 170, width: 120, height: 30 } }, outerClip);
    }
    return { elements, outerSlides, outerClip };
  }

  it("does not report an inner carousel's slide meeting the next outer slide at the edge", () => {
    expect(detectOverlap(snap(nested().elements))).toEqual([]);
  });

  it("still reports an overlap inside one slide of an inner carousel", () => {
    const { elements } = nested();
    const photo = elements.find((element) => element.selector === "div#photo-2-0")!;
    const button = el({
      index: elements.length, parent: photo.index, tag: "button", selector: "button#dates",
      interactive: true, rect: { x: 35, y: 20, width: 200, height: 40 },
    });
    const caption = el({
      index: elements.length + 1, parent: photo.index, selector: "p#pulled",
      rect: { x: 75, y: 44, width: 200, height: 24 },
    });
    const issues = detectOverlap(snap([...elements, button, caption]));
    expect(selectors(issues)).toEqual(["button#dates <> p#pulled"]);
    expect(issues[0]!.confidence).toBe("high");
  });

  it("still reports inner and outer slides that overlap deeply, at needs-confirmation", () => {
    // Outer slides 200px apart: neighbours overlap by 100px (33%).
    const issues = detectOverlap(snap(nested({ outerPitch: 200, outerShift: -400 }).elements));
    expect(selectors(issues)).toEqual(expect.arrayContaining(["p#caption-1-0 <> p#caption-2-0", "p#caption-2-0 <> p#caption-3-0"]));
    expect(issues.every((issue) => issue.confidence === "needs-confirmation")).toBe(true);
  });

  /** A clipped row of ten 32px swatch buttons (nothing moves it) at `x`, inside `parent`. */
  function swatches(elements: ElementMetric[], parent: number, x: number, clip: ElementMetric["rect"] | null) {
    const rowRect = { x, y: 220, width: 300, height: 32 };
    const box = el({ index: elements.length, parent, selector: "div#swatches", hasDirectText: false, textRects: [], overflowX: "hidden", rect: rowRect, visibleRect: clipTo(rowRect, clip), clipRect: clip });
    elements.push(box);
    const inner = clip ? clipTo(rowRect, clip) : rowRect;
    const row = el({ index: elements.length, parent: box.index, selector: "div#swatch-row", display: "flex", hasDirectText: false, textRects: [], rect: rowRect, visibleRect: inner, clipRect: inner });
    elements.push(row);
    for (let k = 0; k < 10; k++) {
      const rect = { x: x + 36 * k, y: 220, width: 32, height: 32 };
      elements.push(el({
        index: elements.length, parent: row.index, tag: "button", selector: `button#swatch-${k}`, interactive: true,
        hasDirectText: false, textRects: [], rect, visibleRect: clipTo(rect, inner), clipRect: inner,
      }));
    }
    return elements;
  }

  it("does not report controls in a clipped row on an outer slide moved past the page edge", () => {
    // The row is a static track of its own; the outer carousel moved its slide.
    const { elements, outerSlides, outerClip } = nested();
    const slide = outerSlides[3]!;
    swatches(elements, slide.index, slide.rect.x, outerClip);
    expect(detectOffscreenInteractive(snap(elements))).toEqual([]);
  });

  it("still reports controls past the page edge in a clipped row that no carousel moves", () => {
    const issues = detectOffscreenInteractive(snap(swatches([], -1, 305, null)));
    expect(selectors(issues)).toContain("button#swatch-3");
  });

  it("does not report text on a vertical carousel inside a horizontal slide as clipped", () => {
    const { elements, outerSlides, outerClip } = nested();
    const slide = outerSlides[2]!;
    verticalCarousel({
      within: { elements, parent: slide.index, clip: outerClip },
      prefix: "r", left: slide.rect.x, top: 130, clipHeight: 120, slideCount: 4, slideHeight: 64, shift: -70,
    });
    expect(detectClippedText(snap(elements))).toEqual([]);
    expect(detectOffscreenInteractive(snap(elements))).toEqual([]);
  });
});
