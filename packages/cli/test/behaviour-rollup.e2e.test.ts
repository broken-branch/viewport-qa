import { spawn, type ChildProcess } from "node:child_process";
import { createServer, type Server } from "node:http";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { chromium } from "playwright";
import type { PortableReviewBundle, ReviewManifest } from "@vqa/contract";
import { behaviourSummaryText, scan } from "@vqa/engine";
import {
  assertBuilt,
  assertPortClosed,
  BIN,
  captureBrowserLaunch,
  FIXTURES,
  waitForExit,
} from "./helpers.js";

/**
 * Issue #7: a tag-heavy page's storage writes, console warnings and
 * third-party request failures review as one summary per screenshot, while
 * console errors and same-origin 4xx/5xx responses keep their own rows. The
 * export carries the same summary, and the full list once the reviewer adds it.
 */

const servers: Server[] = [];
const roots: string[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) =>
    new Promise<void>((resolvePromise) => server.close(() => resolvePromise()))));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function listen(handler: Parameters<typeof createServer>[0]): Promise<string> {
  const server = createServer(handler);
  servers.push(server);
  await new Promise<void>((resolvePromise) => server.listen(0, "127.0.0.1", resolvePromise));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("fixture server did not bind TCP");
  return `http://127.0.0.1:${address.port}`;
}

describe("behaviour roll-up per screenshot", () => {
  it("reviews 100+ storage writes as one summary beside the error rows, and exports the same summary", async () => {
    assertBuilt();
    const html = await readFile(join(FIXTURES, "behaviour-rollup.html"));
    const thirdParty = await listen((_request, response) => {
      response.writeHead(503, { "content-type": "text/plain" });
      response.end("secret third-party body");
    });
    const origin = await listen((request, response) => {
      const path = new URL(request.url ?? "/", "http://fixture.test").pathname;
      if (path === "/") {
        response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        response.end(html);
        return;
      }
      response.writeHead(path === "/api/broken" ? 500 : 404, { "content-type": "text/plain" });
      response.end("secret same-origin body");
    });
    const root = await mkdtemp(join(tmpdir(), "vqa-behaviour-rollup-"));
    roots.push(root);
    const outDir = join(root, "report");
    await scan({
      url: `${origin}/?thirdParty=${encodeURIComponent(thirdParty)}`,
      outDir,
      allowedOrigins: [thirdParty],
      viewports: [{ width: 800, height: 600, deviceScaleFactor: 1, label: "800x600" }],
      maxCropsPerViewport: 0,
    });

    const manifest = JSON.parse(await readFile(join(outDir, "review-manifest.json"), "utf8")) as ReviewManifest;
    expect(manifest.captures).toHaveLength(1);
    const capture = manifest.captures[0]!;
    const summary = capture.behaviour_summary!;
    // 3 warnings plus the browser's echo of the third-party 503; console.log is not captured.
    expect(summary).toMatchObject({ console_messages: 4, failed_requests: 1, storage_writes: 110 });
    const summarised = new Set(summary.issue_ids);
    const rows = manifest.issues.filter((issue) => !summarised.has(issue.id));
    // Kept rows: console errors (including the same-origin load error's echo) and the same-origin 500.
    expect(rows.every((issue) =>
      issue.occurrences!.some((occurrence) =>
        (occurrence.behaviour?.kind === "console-message" && occurrence.behaviour.level === "error") ||
        (occurrence.behaviour?.kind === "failed-request" && occurrence.behaviour.url.startsWith(origin) &&
          (occurrence.behaviour.status ?? 0) >= 500)))).toBe(true);
    const echoes = manifest.issues.filter((issue) => issue.type === "console-message" &&
      issue.occurrences!.some((occurrence) => occurrence.behaviour?.kind === "console-message" &&
        occurrence.behaviour.text.startsWith("Failed to load resource")));
    const echoFrom = (base: string) => echoes.filter((issue) => issue.occurrences!.some((occurrence) =>
      occurrence.behaviour?.kind === "console-message" && occurrence.behaviour.sourceUrl.startsWith(base)));
    expect(echoFrom(thirdParty)).toHaveLength(1);
    expect(summarised.has(echoFrom(thirdParty)[0]!.id)).toBe(true);
    expect(echoFrom(origin)).toHaveLength(1);
    expect(rows).toContainEqual(echoFrom(origin)[0]);
    expect(rows.filter((issue) => issue.type === "failed-request").map((issue) => issue.occurrences![0]!.behaviour))
      .toEqual([{ kind: "failed-request", method: "GET", url: `${origin}/api/broken?fixture=same-origin`, status: 500 }]);
    expect(rows.some((issue) => issue.title.includes("Fixture rollup error"))).toBe(true);
    // Every finding is still in the manifest and the capture: the summary only regroups them.
    expect(manifest.issues.length).toBe(rows.length + summary.issue_ids.length);
    expect(capture.issue_ids).toEqual(expect.arrayContaining(summary.issue_ids));
    const reviewed = await readFile(join(outDir, "review-manifest.json"), "utf8");
    expect(reviewed).not.toContain("secret-cookie-");
    expect(reviewed).not.toContain("secret-local-");
    expect(reviewed).not.toContain("third-party-query");

    const browserLaunch = captureBrowserLaunch();
    let child: ChildProcess | undefined;
    const browser = await chromium.launch({ headless: true });
    try {
      child = spawn(process.platform === "win32" ? process.execPath : BIN,
        process.platform === "win32" ? [BIN, "serve", outDir, "--port", "0"] : ["serve", outDir, "--port", "0"],
        { env: browserLaunch.env, stdio: ["ignore", "pipe", "pipe"] });
      const launchUrl = await browserLaunch.waitForUrl(child);
      const launch = new URL(launchUrl);
      const capability = new URLSearchParams(launch.hash.slice(1)).get("cap")!;
      const call = (path: string, body?: unknown) => fetch(new URL(path, launch.origin), {
        method: body === undefined ? "GET" : "POST",
        headers: {
          authorization: `VQA ${capability}`,
          ...(body === undefined ? {} : { "content-type": "application/json", origin: launch.origin }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });

      const page = await browser.newPage();
      await page.goto(launchUrl);
      const card = page.locator("[data-capture]");
      await card.first().waitFor({ timeout: 20_000 });
      await expect.poll(() => page.locator("#progress").innerText()).toBe(`${rows.length + 1} to review · 0 in export · 0 dismissed`);
      expect(await card.count()).toBe(1);
      expect(await card.locator(".issue-row").count()).toBe(rows.length);
      const blocks = card.locator("[data-behaviour-summary]");
      expect(await blocks.count()).toBe(1);
      const headline = "4 console messages · 1 failed request · 110 storage writes";
      // The page's headline is the engine's wording, not a drifting copy.
      expect(behaviourSummaryText(summary)).toBe(headline);
      expect(await blocks.locator(".behaviour-summary-text").innerText()).toBe(headline);
      expect(await blocks.locator("details").evaluate((element) => (element as HTMLDetailsElement).open)).toBe(false);
      await blocks.locator("summary").click();
      const entries = blocks.locator("[data-behaviour-entry]");
      expect(await entries.count()).toBe(115);
      expect(await blocks.innerText()).toContain("localStorage key vqa.rollup.experiment.00");
      expect(await blocks.innerText()).toContain(`GET ${thirdParty}/collect answered 503`);

      // Exporting only a row still carries the summary, by count.
      const sameOrigin500 = rows.find((issue) => issue.type === "failed-request")!;
      expect((await call("api/review", { issueId: sameOrigin500.id, status: "export" })).status).toBe(200);
      const countOnly = JSON.parse(((await (await call("api/export", { mode: "generate", audience: "ai" })).json()) as { content: string }).content) as PortableReviewBundle;
      expect(countOnly.items.map((item) => item.issue_id)).toEqual([sameOrigin500.id]);
      expect(countOnly.behaviour_summaries).toEqual([expect.objectContaining({
        summary_id: summary.id, coordinate_id: capture.coordinate_id, text: headline,
        console_messages: 4, failed_requests: 1, storage_writes: 110, list_included: false,
      })]);
      expect(countOnly.behaviour_summaries![0]!.entries).toBeUndefined();

      // The reviewer adds the summary from the review: the export now lists every entry.
      await page.reload();
      await page.locator("[data-behaviour-summary] summary").waitFor();
      await page.locator("[data-behaviour-summary] .export-choice").click();
      await expect.poll(() => page.locator('[data-behaviour-summary] [data-issue-status]').innerText()).toMatch(/in export/iu);
      expect(await page.locator("#progress").innerText()).toBe(`${rows.length - 1} to review · 2 in export · 0 dismissed`);
      const state = JSON.parse(await readFile(join(outDir, "review-state.json"), "utf8")) as { issues: Record<string, { status: string }> };
      expect(state.issues[summary.id]?.status).toBe("export");

      const withList = JSON.parse(((await (await call("api/export", { mode: "generate", audience: "ai" })).json()) as { content: string }).content) as PortableReviewBundle;
      expect(withList.items.map((item) => item.issue_id)).toEqual([sameOrigin500.id]);
      const exported = withList.behaviour_summaries![0]!;
      expect(exported).toMatchObject({ text: headline, list_included: true });
      expect(exported.entries).toHaveLength(115);
      expect(new Set(exported.entries!.map((entry) => entry.issue_id))).toEqual(summarised);
      expect(withList.assets.map((asset) => asset.sha256)).toContain(exported.full_screenshot_asset_sha256);
      expect(JSON.stringify(withList)).not.toContain("secret-cookie-");

      const human = ((await (await call("api/export", { mode: "generate", audience: "human" })).json()) as { content: string }).content;
      expect(human).toContain("1 issue and 1 behaviour list selected by the reviewer.");
      expect(human).toContain(`BROWSER BEHAVIOUR (one summary per screenshot)\n- ${new URL(origin).host} at Tablet 800×600: ${headline}`);
      expect(human).toContain('Cookie "vqa_rollup_tracker_49" was written');
      expect(human.match(/^ {3}\S/gmu)?.length).toBeGreaterThanOrEqual(115);

      // One entry can still be exported on its own from its panel; it exports as a normal item and shows
      // in the export drawer, while the progress line, facets and Settings keep counting rows + summaries.
      const settled = `${rows.length - 1} to review · 2 in export · 0 dismissed`;
      await page.locator("[data-behaviour-summary] summary").click();
      await page.locator("[data-behaviour-entry] button", { hasText: "vqa.rollup.experiment.00" }).click();
      await page.locator("#addToExport").click();
      await expect.poll(() => page.locator("#exportCount").innerText()).toBe("(3)");
      expect(await page.locator("#progress").innerText()).toBe(settled);
      await page.reload();
      await page.locator("[data-behaviour-summary] summary").waitFor();
      await expect.poll(() => page.locator("#progress").innerText()).toBe(settled);
      expect(await page.locator("#exportCount").innerText()).toBe("(3)");
      const statusFacet = (value: string) => page.locator("#desktopFilters label.check", {
        has: page.locator(`input[data-facet="status"][value="${value}"]`),
      }).locator(".count").textContent();
      expect(await statusFacet("export")).toBe("2");
      expect(await statusFacet("unreviewed")).toBe(String(rows.length - 1));
      expect(await statusFacet("dismissed")).toBe("0");
      await page.locator("#exportButton").click();
      await expect.poll(() => page.locator("#drawerBody .export-item").count()).toBe(3);
      await page.keyboard.press("Escape");
      const single = JSON.parse(((await (await call("api/export", { mode: "generate", audience: "ai" })).json()) as { content: string }).content) as PortableReviewBundle;
      expect(single.items).toHaveLength(2);
      expect(single.items.some((item) => item.type === "storage-change")).toBe(true);

      const exit = waitForExit(child, 5_000);
      expect((await call("api/stop", {})).status).toBe(202);
      await expect(exit).resolves.toEqual({ code: 0, signal: null });
      await assertPortClosed(launchUrl);
    } finally {
      await browser.close();
      if (child && child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      browserLaunch.cleanup();
    }
  }, 90_000);
});
