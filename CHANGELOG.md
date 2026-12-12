# Changelog

## Unreleased

- Reopening a report straight after closing it no longer fails now and then with "report is already open for writing". The launch page waits until the closed report's writer lock is gone before it answers Return Home, Start New Review, or a second open of the same report.
- `element-overflow` and `clipped-text` measure a clip box inside a `scale()` transform at its painted size. An `overflow: hidden` frame inside an emphasised carousel slide at `scale(1.15)`, or a hover-zoomed card that clips its own image, is no longer reported as spilling content it clips, and text that fits its box inside a scaled-up slide is no longer reported as cut off. Inside a scaled-down element (`scale(0.8)`), content that runs past the box or text cut off by it is now reported where it used to be missed. Untransformed pages report exactly as before.
- Vertical and nested carousels are no longer reported as broken layout. A vertical Swiper, Splide `ttb` list or ticker (a column of slides of equal height, moved by a transform, with at least three slides or a track at least 1.5x as tall as its clip) gets the same treatment as a horizontal track: no `clipped-text` for slides cut off by its viewport, no `offscreen-interactive` for links on slides moved out of view, and no `overlap` where neighbouring slides meet at the edge (up to 20% of the smaller element's height). A column with nothing moving it, a transformed column whose items differ in height, and a column in a vertical scroller are reported as before. In a carousel inside another carousel's slide, slides are compared on the nearest track both elements share, and a control on a hidden slide of any moved carousel above it is not reported. A one-sided peek (first slide flush left, the next peeking right, or the reverse at the last slide) is covered by tests and behaves as before.
- Carousels are no longer reported as broken layout. On a moving Swiper, Splide, scroll-snap or marquee track, three findings are skipped: `element-overflow` for slides running past the track's box, `overlap` where neighbouring slides meet at the edge (up to 20% of the narrower element's width), and `offscreen-interactive` for links and buttons on slides moved out of view. Slides that overlap more deeply are still reported as `overlap`, at needs-confirmation. A carousel-shaped row that nothing moves, or that has only a transform and does not look like a slider (fewer than three slides and a track under 1.5x its clip's width), keeps its `element-overflow` and `overlap` findings at needs-confirmation instead of high. An overlap inside one slide, or a row spilling out of an unclipped wrapper, is still reported as before.
- A scan the site rate-limited or challenged is flagged up front: when most same-origin requests got 429 (or 403 on a page that collapsed to about one viewport), or the page is a short 403/429 or "Press & Hold"-style challenge page, the scan summary, `vqa summarize`, the review header, the contact sheet, and handoffs lead with "This capture is not representative: the site rate-limited or challenged the scan." and the evidence (such as "43 of 51 same-origin requests got 429"; at most 5 lines, then "and N more"). Findings are still listed. Reports add optional `captureWarning` and per-capture `network`/`captureWarning`; the manifest and AI handoff add `capture_warning`, and the audit verdict becomes `INCOMPLETE` (`CAPTURE_NOT_REPRESENTATIVE`) (#8).

- Browser behaviour no longer buries the visual findings: storage writes, console warnings, and failed requests to other origins (or that never got a response) review as one collapsible summary per screenshot, such as "3 console messages · 1 failed request · 125 storage writes", that expands to the full list. Console errors and 4xx/5xx responses from the page's own origin keep their own rows; the browser's "Failed to load resource" console error for a load from another origin joins the summary with the request it echoes. An entry added to the export from inside a summary is listed in the export drawer but not counted again in the progress line, filters, or Settings. Every handoff carries the summary by count; **Add to export** on the summary adds its full list. Review manifests and AI bundles gain the optional `captures[].behaviour_summary` and `behaviour_summaries` fields; `issues.json` and every existing field are unchanged (#7).

## 0.5.0 — 2026-09-20

First public release, published to npm as `viewport-qa`.

- Review one issue at a time: numbered highlights and a per-screenshot issue list open a panel with that issue's close-up, the detector's exact finding, the sizes it appears at, a suggested fix, and an optional note. **Add to export** and **Dismiss** replace the per-screenshot "Looks good" / change-request flow. `Export (N)` lists what will be handed off. Human TXT/PDF and AI JSON handoffs are built from that list; `review-state.json` is schema 2 and the AI bundle is schema 2.
- Detector false positives found on a real site: fonts checked against the whole stack (every element on a Next.js page), overlaps measured on unclipped boxes, skip links reported as unreachable controls, zero-margin text stacks reported as cramped, and lines estimated from box height.
- `vqa scan example.com` and the launch page accept a bare address; `https://` is inferred (`http://` for loopback).
- Scans ordinary live sites: a page loads from any public origin as it would in a browser, redirects are followed, unsupported schemes are dropped quietly, and a request the page itself cancelled no longer fails the scan. `--strict` keeps the allowlist behaviour. The launch page no longer stops to approve origins.
- Before capture, the page is scrolled once to trigger lazy loads and scroll-reveal animations, with reduced motion and instant transitions so captures show the settled page.
- Captures are chosen by device: mobile, tablet, and desktop, each with its common sizes (ten in all, replacing the flat list of eight, which included a `390x844@3` DPR variant). `vqa scan --devices mobile,desktop` picks classes; the launch page picks devices first, then the sizes within each. Every capture is labelled with its class, in the review, the contact sheet, and handoffs ("Mobile 390×844"), and reports record it as `viewport.device`.
- Screen size is a toggle in the review, not a filter: the review opens on the narrowest size with each page shown once, another size swaps the view, and *All sizes* shows the variants side by side. "Showing N of M" counts pages, not size variants; issue counts cover every size.
- Layered-for-effect compositions are not defects: text or a control over a photo (no overlap, no contrast check), a modal's scroll lock, and controls parked far off-canvas.
- More detector noise removed on real pages: elements under an opacity-0 ancestor are not visible, a fixed overlay never "overlaps" the page beneath it, overflow only counts when it is painted outside the box, and requests the browser aborted are not failed requests.

- Renamed from the private "Visual QA Review" project. Reports now record `tool: "viewport-qa"`; the per-user cache moved to `~/.cache/viewport-qa` (Linux), `~/Library/Caches/Viewport QA` (macOS), and `%LOCALAPPDATA%\Viewport QA` (Windows). The `vqa` command and every `VQA_*` environment variable are unchanged.
- The origin named in the target URL is admitted automatically; `--allow-origin` is needed only for redirect and third-party resource origins. Every other restricted-mode guard is unchanged.
- Removed the private desktop packaging (RPM, DEB, DMG, Inno Setup), portable-bundle builders, and private-release workflows. Distribution is the npm package.
- MIT license.

## Before 0.5.0

Developed privately between July and September 2026 as "Visual QA Review" (versions 0.2 to 0.4.0-rc.1). In rough order:

- Rule-based detectors over painted layout: overflow, clipped text, wrapping, overlap, offscreen controls, spacing; then contrast, colour, and font rendering.
- Manifest-backed reports with hash-bound review state, the loopback review GUI, and human TXT/PDF and AI JSON handoffs.
- Baselines and diffs; same-origin crawl; optional `--model-cli` fix suggestions through a local Claude or Codex CLI.
- Managed Chromium cache with atomic install, repair, and remove; `vqa doctor`.
- Restricted target policy: loopback and local files by default, exact-origin admission, private-address rejection, download and redirect guards.
- `vqa launch` start page for scanning without a terminal.
- Paint-visibility filter so unpainted DOM never produces findings; cross-viewport grouping with a plain-language viewport range.
- `agent-summary.json`, `vqa summarize`, and `contact-sheet.html`.
- Named scenario recipes (`--scenarios`) with click, fill, waitFor, and route steps.
- Behaviour capture: console errors and warnings, failed requests, cookie and storage key names (never values).
