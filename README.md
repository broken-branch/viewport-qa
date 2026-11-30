# Viewport QA

Scan a web page at several viewport sizes, flag possible layout defects, review the screenshots locally, and hand the change requests to a person or an AI agent.

![The Viewport QA screenshot-review interface](docs/assets/review-gui.png)

Viewport QA is a local-first CLI. It renders your page in Playwright Chromium at each viewport, runs rule-based detectors over the painted layout (overflow, clipped text, bad wrapping, low contrast, overlapping elements, unreachable controls, missing fonts…), records console errors, failed requests, and storage writes alongside the visual findings, and writes everything to a report directory. `vqa open` then serves a dark review GUI on loopback where you go through the issues one at a time — close-up, exact finding, suggested fix — add the real ones to an export list, dismiss the rest, and hand the list off as readable TXT/PDF for people or an integrity-bound JSON bundle for agents.

No accounts, no telemetry, no AI by default.

## How a scan becomes a change request

Chromium capture → layout metrics → heuristic checks → grouping across viewports → transactional report → human triage.

Detectors inspect the captured layout. Matching findings are grouped across viewport sizes, and report files are written in a staging directory before being committed together. The review GUI lets you add findings to an export or dismiss them. AI fix suggestions are optional and still need review; behaviour findings are never sent to the model.

Confidence labels come from rules, not calibrated probabilities. A scan covers only the captured page states and sizes: it can miss defects or flag intentional layouts. The contrast detector is not a complete accessibility audit. See [report formats](docs/report-formats.md) and [review and handoff](docs/review-and-handoff.md).

## Install

Requires Node.js 22 or newer.

```sh
npm install -g viewport-qa
vqa browser install
```

The second command downloads the exact Chromium build that Viewport QA is tested against into its own per-user cache (about 185 MB). Nothing is downloaded during `npm install` itself, and your global Playwright cache is left alone. `npx viewport-qa …` also works if you prefer not to install globally.

## Quick start

```sh
vqa scan https://example.com --viewports 390x844,1280x800 --out ./report
vqa open ./report
```

Your system browser opens the review. Each issue is numbered on its screenshot; click one to see the close-up and exactly what was found, then **Add to export** or **Dismiss**. **Export** turns the list into a human or AI handoff.

Don't want a terminal at all? `vqa launch` opens a start page where you type a URL, pick the devices and sizes to capture, and scan from the browser.

For a walkthrough of the whole loop see the [quick start](docs/quickstart.md).

## What it finds

**Visual** (rule-based, deterministic, no model needed):

| Detector | Catches |
| --- | --- |
| `page-overflow` | The page scrolls horizontally |
| `element-overflow` | Content spills out of its container |
| `clipped-text` | Text cut off by `overflow: hidden` or a fixed-height box |
| `wrapping` | One-word-per-line columns and forced mid-word breaks |
| `overlap` | Unrelated elements colliding |
| `offscreen-interactive` | Buttons and links positioned outside the reachable viewport |
| `contrast` | Text below WCAG AA contrast |
| `color` | Text nearly indistinguishable from its background |
| `font-rendering` | Requested font failed to load; zero-size text boxes |
| `cramped-spacing` / `excessive-gap` | Blocks touching, or gaps far outside the page's rhythm |

Only painted elements are inspected, so hidden DOM (closed `<select>` options, `display: none`) never produces findings. Inside a `scale()` transform (an emphasised slide, a hover-zoomed card), a box that clips its content is measured at its painted size, so content it clips is not reported as spilling out and content it lets spill is. Carousels (Swiper, Splide, scroll-snap strips, CSS marquees) are recognised by their track: a row of slides clipped by the track or its parent, with at least one slide out of view. When the track moves (its clip is a scroll container, or it has a transform and at least three slides or is at least 1.5x as wide as its clip), slides running past the track, neighbouring slides meeting at the edge (up to 20% of the narrower element's width) and links on hidden slides are not reported; slides overlapping more deeply are reported as *needs confirmation*. The same shape with nothing moving it is reported as *needs confirmation*. A vertical track (a column of equally tall slides, such as a vertical Swiper or a ticker) counts only when a transform moves it and it has at least three slides or is at least 1.5x as tall as its clip; then text on slides cut off by its viewport is not reported as clipped, and edge overlaps are measured along its height. A plain column cut off by its parent, or a column in a vertical scroller, is reported as before. In nested carousels, slides are compared on the nearest track both elements share, and a control on any moved carousel's hidden slide is not reported. The same defect at several viewports is presented once with a plain-language range like *fails at 390px, clean at 1280px and above*.

**Behaviour** (captured during the same render):

- Console `error` and `warning` messages
- Requests that failed or returned 4xx/5xx
- Cookie names and attributes, `localStorage`/`sessionStorage` key names — never values

## More than the first paint

- **Named scenarios** — `--scenarios recipe.json` drives the page into labelled states (open a modal, fill a form, stub an API response with `route`) and captures each at every viewport. See the [CLI reference](docs/cli-reference.md#scan) and the [example recipe](docs/examples/scenarios.json).
- **Crawl** — `--crawl` follows same-origin links breadth-first (default 10 pages, depth 2).
- **Baselines** — `vqa baseline ./report` marks a report; a later `scan --baseline ./report` diffs matching captures against it.
- **AI fix suggestions** — `--model-cli claude` or `--model-cli codex` opts in to asking an already-authenticated local CLI for a fix per finding. Off by default; behaviour findings are never sent.

## Commands

| Command | Does |
| --- | --- |
| `vqa scan <url-or-file>` | Render, detect, and write a report directory |
| `vqa open <report>` | Serve the review GUI on loopback and open the browser |
| `vqa serve <report>` | Same, without launching the browser |
| `vqa launch` | Start page for scanning without a terminal |
| `vqa summarize <report>` | Print the compact defect list (`--json` for agents) |
| `vqa baseline <report>` | Mark a report as a comparison baseline |
| `vqa browser status\|install\|repair\|remove` | Manage the pinned Chromium |
| `vqa doctor` | Check Node, platform, cache, and browser health |

Captures are chosen by device class. `--devices mobile,tablet,desktop` takes any of the three; each contributes its common sizes, and every capture is labelled with its class (**Mobile 390×844**, **Desktop 1920×1080**). With neither flag a scan covers all three classes:

| Device | Sizes |
| --- | --- |
| Mobile | 360×800, 390×844, 430×932 |
| Tablet | 768×1024, 820×1180, 1024×1366 |
| Desktop | 1366×768, 1536×864, 1920×1080, 2560×1440 |

`--viewports 390x844@3,1280x800` names explicit sizes instead (`@DPR` for a device pixel ratio other than 1). Full options and exit codes are in the [CLI reference](docs/cli-reference.md).

## Security model

Viewport QA treats every scanned page as untrusted:

- A page loads what a browser would load: its own origin plus any public CDN, font, or script host. What it can never do is reach *inward*: a public page's requests to loopback, private, or reserved addresses are blocked before they leave the browser, as are downloads, popups, and service workers. Local files and `localhost` targets may talk to other local services, since that is your own environment.
- `--strict` limits a scan to the target origin plus each `--allow-origin` you list, for when you need to know exactly what was contacted.
- The review service binds to `127.0.0.1` only, on a random free port, with a per-launch capability token that is never printed or logged. It is not designed to sit behind a proxy.
- Report writes are transactional; a non-empty `--out` directory is refused rather than overwritten.
- Report assets are hash-bound; review state and exports are bound to the manifest they came from.

Details in [security](docs/security.md) and [privacy and data](docs/privacy-and-data.md).

## For agents

`agent-summary.json` is written beside every report and `vqa summarize --json` prints it: one record per grouped defect with severity, confidence, viewport range, screenshot and crop paths, and reproduction coordinates. The [AI consumption contract](docs/AI-CONSUMPTION.md) defines the artifacts, validation order, and trust boundaries. Handoff JSON is data to validate, not instructions to follow.

## Documentation

- [Quick start](docs/quickstart.md) — the full scan → review → handoff loop
- [CLI reference](docs/cli-reference.md)
- [Report formats](docs/report-formats.md) — every file a scan writes
- [Review and handoff](docs/review-and-handoff.md)
- [Browser management](docs/browser-management.md) — cache, proxies, mirrors, offline
- [Troubleshooting](docs/troubleshooting.md)
- [Security](docs/security.md) · [Privacy and data](docs/privacy-and-data.md) · [Reporting a vulnerability](SECURITY.md)
- [AI consumption contract](docs/AI-CONSUMPTION.md)
- [Contributing](CONTRIBUTING.md) — building from source and running the checks

## Status

Version **0.5.0**. Report format 3; format-2 reports from earlier versions still open.

The [CI workflow](.github/workflows/ci.yml) is configured for pushes to `main` and pull requests on Ubuntu with Node 22 and 24. It builds, lints, checks package boundaries, runs the test suite, and checks the npm package. macOS and Windows have passed the same test suite in earlier private builds but are outside that public matrix.

The [package-consumer checks](scripts/test-npm-package.mjs) install the tarball in a clean project, exercise CLI help, version and missing-browser diagnostics, and check that installation downloads no browser. [Package security checks](scripts/test-npm-package-security.mjs) cover rejected install scripts and mismatched tarball hashes. See [Contributing](CONTRIBUTING.md#checks) for the commands.

The [release workflow](.github/workflows/release.yml) is configured for `v*` tags: it checks the version, builds and tests the tarball, then publishes to npm and creates a GitHub release.

## License

[MIT](LICENSE).
