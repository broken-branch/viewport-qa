import { createServer, type Server } from "node:http";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { AgentSummary, Report, ReviewManifest } from "@vqa/contract";
import { scan } from "../src/scan.js";

const temporaryRoots: string[] = [];
const servers: Server[] = [];
/** Paths the fixture server answered, so a test can compare the scan's count with the wire. */
const receivedPaths: string[] = [];

afterEach(async () => {
  receivedPaths.splice(0);
  await Promise.all(
    temporaryRoots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
  await Promise.all(
    servers.splice(0).map((server) =>
      new Promise<void>((resolvePromise) => server.close(() => resolvePromise())),
    ),
  );
});

const PIXEL = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  "base64",
);

function images(prefix: string, count: number): string {
  return Array.from({ length: count }, (_, index) =>
    `<img src="${prefix}/asset-${index + 1}.png" width="40" height="40" alt="">`).join("");
}

function tallArticle(): string {
  return Array.from({ length: 30 }, (_, index) =>
    `<section style="min-height:120px"><h2>Section ${index + 1}</h2><p>Ordinary page copy that a visitor reads while scrolling.</p></section>`).join("");
}

const page = (body: string): string =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Fixture</title>` +
  `<style>body{margin:0;font:16px/1.5 sans-serif}img{display:inline-block}</style></head><body>${body}</body></html>`;

/**
 * One local origin standing in for the sites in issue #8: a rate-limited
 * storefront, a "Press & Hold" bot challenge, a normal page with one missing
 * asset, and a legitimately short page.
 */
async function fixtureServer(): Promise<string> {
  const server = createServer((request, response) => {
    const path = new URL(request.url ?? "/", "http://fixture.test").pathname;
    receivedPaths.push(path);
    const html = (status: number, body: string): void => {
      response.writeHead(status, { "content-type": "text/html; charset=utf-8" });
      response.end(page(body));
    };
    const png = (): void => {
      response.writeHead(200, { "content-type": "image/png" });
      response.end(PIXEL);
    };
    if (path === "/rate-limited/") {
      return html(200, `<main><h1>Storefront</h1>${images("/rate-limited", 10)}</main>`);
    }
    const limited = /^\/rate-limited\/asset-(\d+)\.png$/u.exec(path);
    if (limited) {
      if (Number(limited[1]) <= 8) {
        response.writeHead(429, { "content-type": "text/plain", "retry-after": "60" });
        response.end("Too Many Requests");
        return;
      }
      return png();
    }
    if (path === "/challenge/") {
      return html(403, `<main style="text-align:center;padding:40px"><h1>Before we continue...</h1>` +
        `<p>Press &amp; Hold to confirm you are a human (and not a bot).</p>` +
        `<button type="button">Press &amp; Hold</button></main>`);
    }
    if (path === "/normal/") {
      return html(200, `<header><h1>Normal site</h1>${images("/normal", 6)}</header>${tallArticle()}`);
    }
    if (/^\/normal\/asset-[1-5]\.png$/u.test(path)) return png();
    if (path === "/short/") {
      return html(200, `<main><h1>Thanks for subscribing</h1><p>We will be in touch soon.</p>${images("/short", 2)}</main>`);
    }
    if (/^\/short\/asset-[12]\.png$/u.test(path)) return png();
    if (path === "/logged-out-app/") {
      return html(200, `<main id="app"><h1>Dashboard</h1>${tallArticle()}</main><script src="/logged-out-app/app.js"></script>`);
    }
    if (path === "/logged-out-app/app.js") {
      response.writeHead(200, { "content-type": "text/javascript" });
      response.end(`for (const name of ["me", "projects", "notifications", "settings"]) {
        fetch("/logged-out-app/api/" + name).catch(() => undefined);
      }`);
      return;
    }
    if (path.startsWith("/logged-out-app/api/")) {
      response.writeHead(403, { "content-type": "application/json" });
      response.end('{"error":"login required"}');
      return;
    }
    if (path === "/truncated/") {
      return html(200, `<main><h1>Gallery</h1>${images("/truncated", 3)}</main>${tallArticle()}`);
    }
    if (path === "/truncated/asset-1.png") {
      // Headers and part of the body, then the connection drops: the browser
      // sees a response and then a failed request for the same asset.
      response.writeHead(200, { "content-type": "image/png", "content-length": String(PIXEL.length + 4096) });
      response.write(PIXEL.subarray(0, 16));
      setTimeout(() => response.socket?.destroy(), 50);
      return;
    }
    if (/^\/truncated\/asset-[23]\.png$/u.test(path)) return png();
    response.writeHead(404, { "content-type": "text/plain" });
    response.end("Not Found");
  });
  servers.push(server);
  await new Promise<void>((resolvePromise) => server.listen(0, "127.0.0.1", resolvePromise));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("fixture server did not bind TCP");
  return `http://127.0.0.1:${address.port}`;
}

async function scanFixture(url: string): Promise<{ report: Report; outDir: string }> {
  const root = await mkdtemp(join(tmpdir(), "vqa-capture-quality-"));
  temporaryRoots.push(root);
  const outDir = join(root, "report");
  const report = await scan({
    url,
    outDir,
    viewports: [{ width: 390, height: 844, deviceScaleFactor: 1, label: "390x844", device: "mobile" }],
    maxCropsPerViewport: 0,
  });
  return { report, outDir };
}

async function readJson<T>(path: string): Promise<T> {
  return JSON.parse(await readFile(path, "utf8")) as T;
}

describe("not-representative capture detection", () => {
  it("flags a capture whose same-origin assets were mostly answered 429, and still lists its findings", async () => {
    const origin = await fixtureServer();
    const { report, outDir } = await scanFixture(`${origin}/rate-limited/`);

    const capture = report.viewports[0]!;
    expect(capture.network).toMatchObject({ rateLimited: 8, forbidden: 0, documentStatus: 200 });
    const total = capture.network!.sameOriginRequests;
    expect(total).toBeGreaterThanOrEqual(11);
    expect(capture.captureWarning?.signals).toEqual(["rate-limited"]);
    expect(capture.captureWarning?.evidence).toContain(`8 of ${total} same-origin requests got 429`);

    expect(report.captureWarning).toMatchObject({
      kind: "not-representative",
      signals: ["rate-limited"],
      message: "This capture is not representative: the site rate-limited or challenged the scan.",
      affectedCaptures: 1,
      totalCaptures: 1,
    });
    expect(report.captureWarning!.evidence[0]).toMatch(/^Mobile 390×844: 8 of \d+ same-origin requests got 429/u);
    // Findings stay listed: the 429s themselves are still reported.
    expect(report.issues.filter((issue) => issue.type === "failed-request" && issue.behaviour?.kind === "failed-request" && issue.behaviour.status === 429))
      .toHaveLength(8);

    const written = await readJson<Report>(join(outDir, "issues.json"));
    expect(written.captureWarning).toEqual(report.captureWarning);
    const summary = await readJson<AgentSummary>(join(outDir, "agent-summary.json"));
    expect(summary.captureWarning).toEqual(report.captureWarning);
    expect(summary.defects.length).toBeGreaterThan(0);
    const manifest = await readJson<ReviewManifest>(join(outDir, "review-manifest.json"));
    expect(manifest.capture_warning).toEqual(report.captureWarning);
    expect(manifest.audit_verdict.value).toBe("INCOMPLETE");
    expect(manifest.audit_verdict.reason_codes[0]).toBe("CAPTURE_NOT_REPRESENTATIVE");
    expect(manifest.captures[0]!.expected_verdict).toBe("INCOMPLETE");

    const html = await readFile(join(outDir, "report.html"), "utf8");
    const banner = html.indexOf('class="capture-warning"');
    expect(banner).toBeGreaterThan(0);
    expect(banner).toBeLessThan(html.indexOf('id="captureList"'));
    expect(html).toContain("This capture is not representative: the site rate-limited or challenged the scan.");
    expect(await readFile(join(outDir, "contact-sheet.html"), "utf8")).toContain("This capture is not representative");
  });

  it("flags a 403 \"Press & Hold\" challenge page", async () => {
    const origin = await fixtureServer();
    const { report, outDir } = await scanFixture(`${origin}/challenge/`);

    const capture = report.viewports[0]!;
    expect(capture.network?.documentStatus).toBe(403);
    expect(capture.captureWarning?.signals).toEqual(["access-denied", "challenge-page"]);
    expect(capture.captureWarning?.evidence).toContain("the page itself answered 403");
    expect(capture.captureWarning?.evidence).toContain('the page shows a bot challenge ("Press & Hold")');
    expect(report.captureWarning?.signals).toEqual(["access-denied", "challenge-page"]);
    const manifest = await readJson<ReviewManifest>(join(outDir, "review-manifest.json"));
    expect(manifest.audit_verdict.value).toBe("INCOMPLETE");
  });

  it("does not flag a normal page with one missing asset", async () => {
    const origin = await fixtureServer();
    const { report, outDir } = await scanFixture(`${origin}/normal/`);

    const capture = report.viewports[0]!;
    expect(capture.network).toMatchObject({ rateLimited: 0, forbidden: 0, documentStatus: 200 });
    expect(capture.network!.sameOriginRequests).toBeGreaterThanOrEqual(7);
    expect(capture.captureWarning).toBeUndefined();
    expect(report.captureWarning).toBeUndefined();
    expect(report.issues.some((issue) => issue.behaviour?.kind === "failed-request" && issue.behaviour.status === 404)).toBe(true);
    const summary = await readJson<AgentSummary>(join(outDir, "agent-summary.json"));
    expect(summary).not.toHaveProperty("captureWarning");
    const manifest = await readJson<ReviewManifest>(join(outDir, "review-manifest.json"));
    expect(manifest).not.toHaveProperty("capture_warning");
    expect(manifest.audit_verdict.reason_codes).not.toContain("CAPTURE_NOT_REPRESENTATIVE");
    expect(await readFile(join(outDir, "report.html"), "utf8")).not.toContain('class="capture-warning"');
  });

  it("does not flag a legitimately short page that loads fine", async () => {
    const origin = await fixtureServer();
    const { report } = await scanFixture(`${origin}/short/`);

    const capture = report.viewports[0]!;
    expect(capture.page.scrollHeight).toBeLessThanOrEqual(capture.page.viewportHeight);
    expect(capture.network).toMatchObject({ rateLimited: 0, forbidden: 0, documentStatus: 200 });
    expect(capture.captureWarning).toBeUndefined();
    expect(report.captureWarning).toBeUndefined();
  });

  it("does not flag a tall logged-out app whose same-origin API answers 403", async () => {
    const origin = await fixtureServer();
    const { report } = await scanFixture(`${origin}/logged-out-app/`);

    const capture = report.viewports[0]!;
    // Document + app.js + 4 API calls: 4 of 6 same-origin requests are 403.
    expect(capture.network).toMatchObject({ rateLimited: 0, forbidden: 4, documentStatus: 200 });
    expect(capture.page.scrollHeight).toBeGreaterThan(capture.page.viewportHeight * 2);
    expect(capture.captureWarning).toBeUndefined();
    expect(report.captureWarning).toBeUndefined();
    // The 403s are still reported as findings.
    expect(report.issues.filter((issue) => issue.behaviour?.kind === "failed-request" && issue.behaviour.status === 403))
      .toHaveLength(4);
  });

  it("counts a response whose body then fails as one request", async () => {
    const origin = await fixtureServer();
    const { report } = await scanFixture(`${origin}/truncated/`);

    const capture = report.viewports[0]!;
    expect(receivedPaths.filter((path) => path === "/truncated/asset-1.png")).toHaveLength(1);
    // Every request the server answered is counted exactly once.
    expect(capture.network?.sameOriginRequests).toBe(receivedPaths.length);
  });
});
