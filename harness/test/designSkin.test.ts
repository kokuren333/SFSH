/**
 * AMENDMENT 19 (2026-11-30): the owner-approved "Circuit White" pixel-art skin (harness_contracts/DESIGN_SPEC.md).
 * - the renderer's tokens equal the skin's source of truth (design_skin/tokens/tokens.json), names and values;
 * - the pixel manifest matches the shipped files;
 * - A-2 lets through ONLY the listed assets (exact path + sha256), url("pixel/<name>.png") in assets/site.css and
 *   <link rel="icon"> to the listed favicon.ico; every other image / url() / icon link is still removed;
 * - push verification (a) allows png only at the listed paths.
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { loadSkinAllow, processFile, sanitizeCss, sanitizeMarkup, scanDist, skinCssUrlAllowed } from "../src/check/dist.ts";
import { verifyDist } from "../src/publish/verify.ts";
import type { DesignTokens } from "../../site/src/design/tokens-types.ts";

const site = JSON.parse(fs.readFileSync("site/src/design/tokens.json", "utf8")) as DesignTokens;
const pixelDir = "site/src/design/pixel";
const manifest = JSON.parse(fs.readFileSync(path.join(pixelDir, "manifest.json"), "utf8")) as { schema: string; files: { name: string; source: string; out: string; sha256: string; bytes: number }[]; total_bytes: number; budget_bytes: number };
const allow = loadSkinAllow();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sfsh-skin-"));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");

test("renderer tokens equal the skin source (design_skin/tokens/tokens.json): UI colors, core and warning tokens", () => {
  const src = JSON.parse(fs.readFileSync("design_skin/tokens/tokens.json", "utf8")) as { tokens: Record<string, { value: string; group: string }> };
  assert.ok(site.skin, "tokens.json has the skin block");
  const ui: Record<string, string> = { "--color-bg": site.color.bg, "--color-surface": site.color.surface, "--color-border": site.color.border, "--color-text": site.color.text, "--color-sub": site.color.sub, "--color-accent": site.color.accent };
  const emitted = { ...ui, ...site.skin!.colors, ...site.skin!.warning };
  const expected = Object.fromEntries(Object.entries(src.tokens).filter(([, t]) => t.group === "core" || t.group === "warning").map(([k, t]) => [k, t.value.toUpperCase()]));
  assert.deepEqual(Object.fromEntries(Object.entries(emitted).map(([k, v]) => [k, v.toUpperCase()])), expected);
  assert.equal(Object.keys(expected).length, 29, "core 26 + warning 3 (DESIGN_SPEC §2.2)");
});

test("pixel manifest: every listed file exists with its sha256 and byte size; within the 300 KB budget; output paths are pixel/ or favicon.ico", () => {
  assert.equal(manifest.schema, "sfsh-pixel/1");
  let total = 0;
  for (const f of manifest.files) {
    const b = fs.readFileSync(path.join(pixelDir, f.source));
    assert.equal(sha(b), f.sha256, f.source);
    assert.equal(b.length, f.bytes, f.source);
    assert.match(f.out, /^assets\/pixel\/[a-z0-9-]+\.png$|^favicon\.ico$/);
    total += b.length;
  }
  assert.equal(total, manifest.total_bytes);
  assert.ok(total <= 300_000);
  assert.ok(allow.files.has("favicon.ico") && allow.files.has("assets/pixel/logo-header.png"));
  // pixel.css refers only to listed files
  const css = fs.readFileSync("site/src/design/pixel.css", "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  for (const m of css.matchAll(/url\(([^)]*)\)/g)) assert.ok(skinCssUrlAllowed(m[1]!.replace(/^"|"$/g, ""), allow), m[0]);
});

test("A-2 exception is exact: listed bytes at the listed path pass; other paths, other bytes, other urls and other icon links are removed", () => {
  const logo = fs.readFileSync(path.join(pixelDir, "logo-header.png"));
  const ico = fs.readFileSync(path.join(pixelDir, "favicon.ico"));
  assert.deepEqual(processFile("assets/pixel/logo-header.png", logo, allow).hits, []);
  assert.deepEqual(processFile("favicon.ico", ico, allow).hits, []);
  // same bytes elsewhere, tampered bytes at the listed path, an unlisted name: all still media
  assert.equal(processFile("assets/pixel/other.png", logo, allow).next, "delete");
  assert.equal(processFile("assets/logo-header.png", logo, allow).next, "delete");
  const tampered = Buffer.concat([logo, Buffer.from([0])]);
  assert.equal(processFile("assets/pixel/logo-header.png", tampered, allow).next, "delete");
  assert.equal(processFile("works/x/favicon.ico", ico, allow).next, "delete");
  // without the allow-list nothing passes (the default before AMENDMENT 19)
  assert.equal(processFile("assets/pixel/logo-header.png", logo, { files: new Map(), audio: new Map() }).next, "delete");

  // CSS: only url("pixel/<listed>.png") and only in assets/site.css
  const css = '.a{background:url("pixel/icon-home.png") no-repeat}.b{background-image:url("pixel/not-listed.png")}.c{background:url(https://x.example/y.png)}.d{background:url("../pixel/icon-home.png")}';
  const site = processFile("assets/site.css", Buffer.from(css), allow);
  assert.equal(site.hits.length, 3);
  assert.ok(String(site.next).includes('url("pixel/icon-home.png")'));
  assert.ok(!String(site.next).includes("not-listed") && !String(site.next).includes("x.example") && !String(site.next).includes("../pixel"));
  assert.equal(processFile("assets/client/tts.css", Buffer.from('.a{background:url("pixel/icon-home.png")}'), allow).hits.length, 1);
  assert.equal(sanitizeCss('.a{background:url("pixel/icon-home.png")}').hits.length, 1, "no allow function → removed as before");

  // <link rel=icon>: only the listed favicon.ico, plain attributes
  const ok = ['<link rel="icon" href="./favicon.ico" sizes="16x16 32x32 48x48">', '<link rel="icon" href="../../favicon.ico">', '<link rel="icon" href="/sfsh-site/favicon.ico">', '<link rel="icon" href="favicon.ico" type="image/x-icon">'];
  for (const h of ok) assert.deepEqual(sanitizeMarkup(h, allow).hits, [], h);
  const bad = ['<link rel="icon" href="./other.ico">', '<link rel="icon" href="https://x.example/favicon.ico">', '<link rel="apple-touch-icon" href="./favicon.ico">', '<link rel="icon" href="./favicon.ico" onload="x()">', '<link rel="icon" href="./favicon.ico" type="image/png">', '<link rel="shortcut icon" href="./favicon.ico">', '<link rel="icon" href="//x.example/favicon.ico">'];
  for (const h of bad) assert.equal(sanitizeMarkup(h, allow).out, "", h);
  assert.equal(sanitizeMarkup(ok[0]!).out, "", "no allow-list → icon link removed as before");
});

test("scanDist / verifyDist (a)(e): listed PNGs pass, an extra PNG is blocked by (a) and found by A-2 (e)", () => {
  const dist = path.join(tmp, "dist");
  fs.mkdirSync(path.join(dist, "assets", "pixel"), { recursive: true });
  for (const f of manifest.files) fs.copyFileSync(path.join(pixelDir, f.source), path.join(dist, f.out));
  fs.writeFileSync(path.join(dist, "assets", "site.css"), '.a{background:url("pixel/icon-home.png")}\n');
  fs.writeFileSync(path.join(dist, "index.html"), '<!doctype html><html><head><link rel="icon" href="./favicon.ico"><link rel="stylesheet" href="./assets/site.css"></head><body></body></html>\n');
  assert.deepEqual(scanDist(dist, allow), []);
  const v1 = verifyDist({ distDir: dist, worksDir: path.join(tmp, "no-works") });
  assert.deepEqual(v1.blocking.filter((f) => f.check === "a" || f.check === "e"), []);
  fs.copyFileSync(path.join(pixelDir, "icon-home.png"), path.join(dist, "assets", "pixel", "extra.png"));
  const v2 = verifyDist({ distDir: dist, worksDir: path.join(tmp, "no-works") });
  assert.deepEqual(v2.blocking.filter((f) => f.check === "a").map((f) => [f.file, f.kind]), [["assets/pixel/extra.png", "extension_not_allowed"]]);
  assert.deepEqual(v2.blocking.filter((f) => f.check === "e").map((f) => [f.file, f.kind]), [["assets/pixel/extra.png", "a2_media_file"]]);
});
