// The single read boundary: staged JSON and renderer-owned assets only.
import { readFileSync, realpathSync } from 'node:fs';
import { resolve, relative, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { PublicWork, SiteInputIndex } from './public-types.ts';
import { validateSiteSettings } from './site-settings.ts';
import type { SiteSettings } from './site-settings.ts';
export const sourceRoot = fileURLToPath(new URL('./', import.meta.url));
export const inputRoot = resolve(sourceRoot, '../.input');
function inside(root: string, target: string): boolean {
  const rel = relative(root, target); return rel !== '..' && !rel.startsWith('..' + '/') && !rel.startsWith('..\\') && !isAbsolute(rel);
}
export function readInput(rel: string): string {
  const target = resolve(inputRoot, rel);
  if (!inside(inputRoot, target) || !inside(realpathSync(inputRoot), realpathSync(target))) throw new Error('Input path outside staged input');
  return readFileSync(target, 'utf8');
}
/** Binary read of a staged input file (the generated reading audio, staged by the harness). */
export function readInputBytes(rel: string): Buffer {
  const target = resolve(inputRoot, rel);
  if (!inside(inputRoot, target) || !inside(realpathSync(inputRoot), realpathSync(target))) throw new Error('Input path outside staged input');
  return readFileSync(target);
}
export function readSource(rel: string, optional = false): string {
  const target = resolve(sourceRoot, rel);
  if (!inside(sourceRoot, target)) throw new Error('Source path outside renderer');
  try { return readFileSync(target, 'utf8'); } catch (e) { if (optional && (e as NodeJS.ErrnoException).code === 'ENOENT') return ''; throw e; }
}
/** Binary read of a renderer-owned asset (AMENDMENT 19: the pixel-art PNG / ICO under design/pixel/). */
export function readSourceBytes(rel: string): Buffer {
  const target = resolve(sourceRoot, rel);
  if (!inside(sourceRoot, target)) throw new Error('Source path outside renderer');
  return readFileSync(target);
}
export function loadInput(): { index: SiteInputIndex; works: PublicWork[]; site: SiteSettings } {
  // Deliberately bypass L1 only for the L2 regression test; the OS must deny this read.
  if (process.env.SFSH_TEST_FORBIDDEN === '1') readFileSync(resolve(inputRoot, '../fixtures/forbidden.json'), 'utf8');
  const index = JSON.parse(readInput('index.public.json')) as SiteInputIndex;
  // Site settings (WP-5.4) are re-validated here: the renderer never trusts the staged file blindly.
  const site = validateSiteSettings(JSON.parse(readInput('site.public.json')));
  return { index, works: index.works.map(w => JSON.parse(readInput(`works/${w.work_id}/public.json`)) as PublicWork), site };
}

/** Fixed dependency assets only; no authored path may select files from node_modules. */
export function readMathAssets(): { css: string; fonts: { name: string; bytes: Buffer }[]; license: string } {
  const root = resolve(sourceRoot, '../../node_modules/katex');
  const css = readFileSync(resolve(root, 'dist/katex.min.css'), 'utf8')
    .replace(/src:[^;}]+/g, src => {
      const woff2 = src.match(/url\([^)]*\.woff2\)[^,;}]*/)?.[0];
      if (!woff2) throw new Error('KaTeX font has no woff2 source');
      return 'src:' + woff2;
    });
  const names = [...new Set([...css.matchAll(/url\(fonts\/([A-Za-z0-9_-]+\.woff2)\)/g)].map(m => m[1]!))];
  return { css, fonts: names.map(name => ({ name, bytes: readFileSync(resolve(root, 'dist/fonts', name)) })), license: readFileSync(resolve(root, 'LICENSE'), 'utf8') };
}
