import { createServer, type Server } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { main } from "../src/index.js";

const temporaryRoots: string[] = [];
const servers: Server[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(temporaryRoots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
  await Promise.all(servers.splice(0).map((server) =>
    new Promise<void>((resolvePromise) => server.close(() => resolvePromise()))));
});

/** `/` loads ten same-origin assets; with `limited`, eight of them answer 429. */
async function storefront(limited: boolean): Promise<string> {
  const server = createServer((request, response) => {
    const path = new URL(request.url ?? "/", "http://fixture.test").pathname;
    if (path === "/") {
      const assets = Array.from({ length: 10 }, (_, index) =>
        `<link rel="stylesheet" href="/style-${index + 1}.css">`).join("");
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Shop</title>${assets}</head>` +
        `<body><main><h1>Storefront</h1>${"<p>Products and prices.</p>".repeat(limited ? 1 : 80)}</main></body></html>`);
      return;
    }
    const asset = /^\/style-(\d+)\.css$/u.exec(path);
    if (asset && limited && Number(asset[1]) <= 8) {
      response.writeHead(429, { "content-type": "text/plain" });
      response.end("Too Many Requests");
      return;
    }
    response.writeHead(200, { "content-type": "text/css" });
    response.end("p{margin:0 0 8px}");
  });
  servers.push(server);
  await new Promise<void>((resolvePromise) => server.listen(0, "127.0.0.1", resolvePromise));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("fixture server did not bind TCP");
  return `http://127.0.0.1:${address.port}/`;
}

async function run(argv: string[]): Promise<{ code: number; lines: string[] }> {
  const lines: string[] = [];
  const log = vi.spyOn(console, "log").mockImplementation((...values: unknown[]) => {
    lines.push(values.map(String).join(" "));
  });
  try {
    return { code: await main(argv), lines };
  } finally {
    log.mockRestore();
  }
}

async function outDir(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "vqa-cli-capture-warning-"));
  temporaryRoots.push(root);
  return join(root, "report");
}

describe("vqa scan / summarize capture warning", () => {
  it("leads the scan summary and the summarize output with the not-representative warning", async () => {
    const url = await storefront(true);
    const out = await outDir();
    const scanned = await run(["scan", url, "--viewports", "390x844", "--out", out]);
    expect(scanned.code).toBe(0);
    const warning = scanned.lines.findIndex((line) =>
      line.startsWith("[vqa] WARNING: This capture is not representative: the site rate-limited or challenged the scan."));
    const done = scanned.lines.findIndex((line) => line.startsWith("[vqa] done:"));
    expect(warning).toBeGreaterThan(-1);
    // The warning comes before the done: line and is printed once.
    expect(done).toBeGreaterThan(warning);
    expect(scanned.lines[warning + 1]).toMatch(/^\[vqa\] {3}- Mobile 390×844: 8 of \d+ same-origin requests got 429/u);
    // Findings stay listed after the summary line.
    expect(scanned.lines.slice(done + 1).some((line) => line.includes("answered 429"))).toBe(true);
    expect(scanned.lines.filter((line) => line.includes("WARNING:"))).toHaveLength(1);

    const summarized = await run(["summarize", out]);
    expect(summarized.code).toBe(0);
    expect(summarized.lines[0]).toMatch(/^WARNING: This capture is not representative/u);
    expect(summarized.lines[1]).toMatch(/^ {2}- Mobile 390×844: 8 of \d+ same-origin requests got 429/u);
    expect(summarized.lines.slice(2).some((line) => line.includes("answered 429"))).toBe(true);

    const json = await run(["summarize", out, "--json"]);
    expect(JSON.parse(json.lines[0]!).captureWarning).toMatchObject({ kind: "not-representative", signals: ["rate-limited"] });
  }, 60_000);

  it("prints no warning for a page that loads normally", async () => {
    const url = await storefront(false);
    const out = await outDir();
    const scanned = await run(["scan", url, "--viewports", "390x844", "--out", out]);
    expect(scanned.code).toBe(0);
    expect(scanned.lines.some((line) => line.includes("not representative"))).toBe(false);
  }, 60_000);
});
