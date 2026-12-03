/** Real permissioned top-page build, shared by math and TTS integration checks. No model calls. */
import { cp, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fixtures } from '../../../site/fixtures/data.ts';
import { topParagraphs } from '../../../site/src/kana.ts';
import { hash, inventoryHash } from '../../src/kana/generate.ts';
import { build } from '../../src/site/build.ts';
import { startPreviewServer } from '../../src/site/preview.ts';

export const MATH_KANA = 'しきは、イー イコール エム シー にじょうです。';
export async function mathFixture() {
  const root = await mkdtemp(join(tmpdir(), 'sfsh-p1-browser-'));
  const works = join(root, 'works'), dist = join(root, 'dist');
  await cp(resolve('site/fixtures/works'), works, { recursive: true });
  const w = structuredClone(fixtures[0]!);
  const markdown = await readFile(resolve('harness/test/fixtures/math-sample.md'), 'utf8');
  w.pages.synopsis = undefined;
  w.pages.overview = [{ ...w.pages.overview[0]!, heading: null, spoiler: 'none', paragraphs: [
    ...markdown.replace(/^# .*\n\n/, '').trim().split(/\n\n/),
    '不正な式 $\\frac{$ も読み飛ばします。',
  ] }];
  const dir = join(works, w.work.work_id, 'gen');
  await writeFile(join(dir, 'public.json'), JSON.stringify(w));
  const paragraphs = topParagraphs(w).map((p, i) => ({ ...p, source_hash: hash(p.source), kana: i === 0 ? MATH_KANA : p.source, fallback: i !== 0 }));
  await writeFile(join(dir, 'kana.json'), JSON.stringify({ schema: 'sfsh-kana/1', work_id: w.work.work_id, source_hash: inventoryHash(w), paragraphs }));
  await build({ worksDir: works, out: dist, a2ReportPath: join(root, 'a2.json') });
  const server = await startPreviewServer({ dir: dist, port: 0 });
  return { ...server, path: `/works/${w.work.work_id}/`, source: paragraphs[0]!.source };
}
