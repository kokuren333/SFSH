/**
 * Per-host fetch parallelism (2026-12-03): candidates on different hosts are fetched concurrently,
 * candidates on one host stay serial with the politeness interval. The batch result (cards /
 * decisions / gaps, in candidate order) must be identical to the old fully-serial run — including
 * which candidates win a tight fetch budget and a content-hash dedupe. Local fixture servers only.
 */
import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createServer, type ServerResponse, type IncomingMessage } from "node:http";
import { mkdtemp, readdir, rm, mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join, resolve, sep } from "node:path";
import { createFetcher } from "../src/research/fetch/index.ts";
import type { Candidate, FetchContext } from "../src/research/types.ts";

const fixtures = fileURLToPath(new URL("./fixtures/fetch/", import.meta.url));
const candidate = (url: string): Candidate => ({ url, origin: { kind: "instruction", note: "local fixture" } });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function context(t: TestContext, fetches = 30): Promise<FetchContext> {
  await mkdir(fixtures, { recursive: true });
  const workDir = await mkdtemp(join(fixtures, ".run-"));
  t.after(async () => {
    assert.ok(resolve(workDir).startsWith(resolve(fixtures) + sep));
    await rm(workDir, { recursive: true, force: true });
  });
  return { workDir, existing: [], allowPrivateAddresses: true,
    budget: { limits: { searches: 0, fetches, wallMs: 120_000 }, searchesUsed: 0, fetchesUsed: 0, startedAt: new Date().toISOString() } };
}

type Handler = (req: IncomingMessage, res: ServerResponse) => void | Promise<void>;
async function hostServer(t: TestContext, host: string, handler: Handler) {
  const server = createServer((req, res) => { void Promise.resolve(handler(req, res)).catch(() => res.destroy()); });
  await new Promise<void>((done) => server.listen(0, host, done));
  t.after(async () => { server.closeAllConnections(); await new Promise<void>((done) => server.close(() => done())); });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return { base: `http://${host}:${address.port}` };
}

function page(res: ServerResponse, text: string, type = "text/html") {
  res.writeHead(200, { "Content-Type": type });
  res.end(type === "text/html" ? `<title>T</title><main>${text}</main>` : text);
}
const robotsOk = (req: IncomingMessage, res: ServerResponse): boolean => {
  if (req.url === "/robots.txt") { res.writeHead(200, { "Content-Type": "text/plain" }); res.end("User-agent: *\n"); return true; }
  return false;
};

test("different hosts fetch concurrently; result order matches candidate order", async (t) => {
  const hosts = ["127.0.0.1", "127.0.0.2", "127.0.0.3"];
  const bases: string[] = [];
  for (const host of hosts) {
    const { base } = await hostServer(t, host, async (req, res) => {
      if (robotsOk(req, res)) return;
      await sleep(1500);
      page(res, `Evidence from ${host} for ${req.url}`);
    });
    bases.push(base);
  }
  const ctx = await context(t);
  const started = Date.now();
  const result = await createFetcher().fetchAll(bases.map((b) => candidate(`${b}/page`)), ctx);
  const elapsed = Date.now() - started;
  assert.deepEqual(result.decisions.map((d) => d.decision), ["fetched", "fetched", "fetched"]);
  assert.deepEqual(result.decisions.map((d) => d.url), bases.map((b) => `${b}/page`));
  assert.deepEqual(result.cards.map((c) => c.final_url), bases.map((b) => `${b}/page`));
  assert.equal(ctx.budget.fetchesUsed, 3);
  // Serial would take ~3 × (1 s politeness after robots + 1.5 s page) ≈ 7.5 s; concurrent ≈ 2.5 s.
  assert.ok(elapsed < 5000, `cross-host batch should overlap (took ${elapsed} ms)`);
});

test("budget winners are the earliest candidates, across hosts", async (t) => {
  const mk = async (host: string) => (await hostServer(t, host, (req, res) => {
    if (robotsOk(req, res)) return;
    page(res, `Evidence from ${host} for ${req.url}`);
  })).base;
  const a = await mk("127.0.0.1");
  const b = await mk("127.0.0.2");
  const ctx = await context(t, 2);
  const result = await createFetcher().fetchAll([`${a}/1`, `${b}/1`, `${a}/2`, `${b}/2`].map(candidate), ctx);
  assert.deepEqual(result.decisions.map((d) => d.decision), ["fetched", "fetched", "budget_exceeded", "budget_exceeded"]);
  assert.deepEqual(result.cards.map((c) => c.final_url), [`${a}/1`, `${b}/1`]);
  assert.equal(result.gaps.length, 2);
  assert.ok(result.gaps.every((g) => g.kind === "budget_exhausted"));
  assert.equal(ctx.budget.fetchesUsed, 2);
});

test("content-hash dedupe across hosts: the earliest candidate wins, the later writes no files", async (t) => {
  const body = "Identical plain text body served by two different hosts for dedupe.";
  const mk = async (host: string) => (await hostServer(t, host, (req, res) => {
    if (robotsOk(req, res)) return;
    page(res, body, "text/plain");
  })).base;
  const a = await mk("127.0.0.1");
  const b = await mk("127.0.0.2");
  const ctx = await context(t);
  const result = await createFetcher().fetchAll([candidate(`${a}/x`), candidate(`${b}/y`)], ctx);
  assert.deepEqual(result.decisions.map((d) => d.decision), ["fetched", "duplicate"]);
  assert.equal(result.cards.length, 1);
  assert.equal(result.cards[0]!.final_url, `${a}/x`);
  assert.equal(ctx.budget.fetchesUsed, 2); // both GETs were issued; the dedupe is on content
  assert.equal((await readdir(join(ctx.workDir, "research", "raw"))).length, 2); // winner's .html + .txt only
});

test("same host stays serial with politeness while another host proceeds in parallel", async (t) => {
  const a = (await hostServer(t, "127.0.0.1", async (req, res) => {
    if (robotsOk(req, res)) return;
    if (req.url === "/slow") await sleep(1200);
    page(res, `Evidence A ${req.url}`);
  })).base;
  const b = (await hostServer(t, "127.0.0.2", (req, res) => {
    if (robotsOk(req, res)) return;
    page(res, `Evidence B ${req.url}`);
  })).base;
  const sent: { url: string; at: number }[] = [];
  const fetcher = createFetcher({ onRequest: (url, at) => sent.push({ url, at }) });
  const ctx = await context(t);
  const started = Date.now();
  const result = await fetcher.fetchAll([candidate(`${a}/slow`), candidate(`${b}/fast`), candidate(`${a}/fast2`)], ctx);
  const elapsed = Date.now() - started;
  assert.deepEqual(result.decisions.map((d) => d.decision), ["fetched", "fetched", "fetched"]);
  const aSends = sent.filter((s) => s.url.startsWith(a) && !s.url.endsWith("/robots.txt")).map((s) => s.at);
  assert.equal(aSends.length, 2);
  assert.ok(aSends[1]! - aSends[0]! >= 1000, `same-host sends stay >= 1000 ms apart (got ${aSends[1]! - aSends[0]!} ms)`);
  // B's page is sent while A's slow page is still in flight (serial would send it only after A's
  // slow response + B's own politeness wait, i.e. > 1000 ms after A's slow send).
  const aSlowSend = sent.find((s) => s.url === `${a}/slow`)!.at;
  const bSend = sent.find((s) => s.url === `${b}/fast`)!.at;
  assert.ok(bSend - aSlowSend < 1000, `B should be sent during A's slow fetch (delta ${bSend - aSlowSend} ms)`);
  assert.ok(elapsed < 3500, `the batch should overlap (took ${elapsed} ms)`);
});
