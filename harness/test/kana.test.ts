import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { PublicWork } from '../../site/src/public-types.ts';
import { topParagraphs } from '../../site/src/kana.ts';
import { currentKana, fixedReadings, generateKana, generateWorkKana, hasKanji, kanaPrompt } from '../src/kana/generate.ts';
import { loadKanaConfig } from '../src/kana/config.ts';
import { regenKanaCommand } from '../src/commands/regenKana.ts';
import type { ModelPort, ModelRequest } from '../src/model/types.ts';
import { parseKana, paragraphSpeech } from '../../site/src/client/tts.ts';
import { ttsHost, ttsSource } from '../../site/src/tts-host.ts';
const block = (id: string, paragraphs: string[], heading: string | null = null) => ({ id, paragraphs, heading, spoiler: 0, based_on: [], epistemic: 'confirmed' });
const work = () => ({ schema: 'sfsh-public/1', work: { work_id: 'sample', kind: 'fiction' }, pages: { overview: [block('o', ['石神は数学を学びます。', '湯川は話します。'])], synopsis: { intro: [block('i', ['導入です。'])], chapters: [{ id: 'c', heading: '再会', blocks: [block('b', ['本文です。'])] }] } } } as unknown as PublicWork);
const config = { enabled: true, concurrency: 2, retries: 1, review: false };
function port(fn: (r: ModelRequest) => unknown | Promise<unknown>, id = 'haiku'): ModelPort {
  return { port: id === 'haiku' ? 'haiku' : 'luna', modelId: id, call: async r => ({ output: await fn(r), modelId: id, reportedModelId: id, durationMs: 0, tokens: {} }) };
}
test('kana: deterministic paragraph inventory covers fiction, mixed and book top only', () => {
  const w = work();
  assert.deepEqual(topParagraphs(w).map(p => p.source), ['導入です。', '第1章再会', '本文です。', '石神は数学を学びます。', '湯川は話します。']);
  assert.deepEqual(topParagraphs(w).map(p => p.index), [0, 1, 2, 3, 4]);
  w.book = { nodes: [], edges: [], pages: [{ module: 'B01', slug: 'summary', label: '概要', blocks: [block('s', ['要旨です。']) as any] }, { module: 'B02', slug: 'concepts', label: '概念', blocks: [block('p', ['概念です。']) as any] }] };
  w.work.kind = 'mixed'; assert.equal(topParagraphs(w)[0]!.source, '要旨です。');
  w.work.kind = 'nonfiction'; assert.deepEqual(topParagraphs(w).map(p => p.source), ['要旨です。', '第1章概念', '概念です。']);
});
test('kana: Han includes supplementary characters; only failed paragraphs retry and exhausted ones fall back', async () => {
  assert.ok(hasKanji('𠮷')); assert.ok(hasKanji('々')); assert.ok(!hasKanji('いしがみ、スウガク'));
  const w = work(); const calls = new Map<string, number>(); let active = 0, peak = 0;
  const m = await generateKana(w, {}, { config, haiku: port(async r => {
    const source = JSON.parse(r.prompt.split('原文: ')[1]!); const n = (calls.get(source) ?? 0) + 1; calls.set(source, n);
    active++; peak = Math.max(peak, active); await new Promise(resolve => setTimeout(resolve, 3)); active--;
    return { kana: source.includes('石神') ? '漢字が残る' : source.includes('湯川') && n === 1 ? '話す' : 'かなです。' };
  }) });
  assert.equal(peak, 2); assert.equal(calls.get('導入です。'), 1); assert.equal(calls.get('湯川は話します。'), 2); assert.equal(calls.get('石神は数学を学びます。'), 2);
  assert.equal(m.paragraphs[3]!.fallback, true); assert.equal(m.paragraphs[3]!.kana, m.paragraphs[3]!.source);
  assert.ok(m.warnings.some(s => s.includes('retry limit')));
  assert.ok(currentKana(w, m)); w.pages.overview[0]!.paragraphs[0] = '変更'; assert.equal(currentKana(w, m), null);
});
test('kana: NKG explicit readings and math/number rules enter prompt; conflicts are not confirmed', () => {
  const fixed = fixedReadings({ nodes: [{ name: '石神', kana: 'いしがみ' }, { label: '位相', reading: 'いそう' }, { term: '同名', ruby: 'どうめい' }, { term: '同名', yomi: 'おなじな' }] });
  assert.deepEqual(fixed, [{ text: '石神', kana: 'いしがみ' }, { text: '位相', kana: 'いそう' }]);
  const prompt = kanaPrompt('石神と位相 $x^2$ $$E=mc^2$$ 3.14 AI', fixed, false);
  for (const s of ['いしがみ', 'いそう', '$x^2$', '$$E=mc^2$$', '読み下し', '丸めない', '略語']) assert.ok(prompt.includes(s));
});
test('kana: review defaults off, distinct reviewer only handles names; creator repairs, fixed readings win', async () => {
  const tasks: string[] = [];
  const haiku = port(r => { tasks.push(r.task); return { kana: 'かなです。' }; });
  const luna = port(r => { assert.ok(r.prompt.includes('固有名詞')); return { issues: [{ index: 3, term: '石神', reading: 'いしがみ', reason: '人名' }] }; }, 'luna');
  const m = await generateKana(work(), {}, { config: { ...config, review: true }, haiku, luna });
  assert.equal(m.reviewed_by, 'luna'); assert.equal(tasks.filter(t => t === 'kana.repair-name').length, 1);
  const same = await generateKana(work(), {}, { config: { ...config, review: true }, haiku, luna: haiku });
  assert.equal(same.reviewed_by, null); assert.ok(same.warnings.some(s => s.includes('different reviewer')));
});
test('kana: player uses kana with paragraph display offsets and preserves fallback sentence splitting', () => {
  const source = '石神です。数学です。'; const kana = parseKana(JSON.stringify([{ index: 3, key: 'overview/0/0', source, kana: 'いしがみです。すうがくです。' }]));
  assert.deepEqual(paragraphSpeech(source, kana[0]), [{ start: 0, end: source.length, text: 'いしがみです。すうがくです。', paragraphIndex: 3 }]);
  assert.equal(paragraphSpeech(source).length, 2); assert.equal(paragraphSpeech('変更です。', kana[0])[0]!.text, '変更です。');
  const formula = { index: 4, key: 'overview/0/1', source: '$E=mc^2$', kana: 'イー イコール エム シー にじょう' };
  assert.equal(paragraphSpeech('rendered math', formula, formula.source)[0]!.text, formula.kana);
  assert.ok(ttsSource('$x<2$')!.__raw.includes('$x&lt;2$')); assert.equal(ttsSource('数式なし'), null);
  assert.deepEqual(parseKana('invalid'), []); assert.deepEqual(parseKana('[{"index":0,"key":"a","source":"a","kana":"漢字"}]'), []);
  const w = work(); w.tts_kana = { paragraphs: [{ ...kana[0]!, fallback: false }] } as any;
  assert.ok(ttsHost(w).__raw.includes('data-tts-kana="[{&quot;index&quot;:3')); assert.ok(!ttsHost().__raw.includes('data-tts-kana'));
});
test('kana: backfill writes only sidecar, dry-run no calls/writes and external output leaves works unchanged', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kana-test-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const worksDir = path.join(root, 'works'), dir = path.join(worksDir, 'sample'); fs.mkdirSync(path.join(dir, 'gen'), { recursive: true }); fs.mkdirSync(path.join(dir, 'nkg'));
  const files = { 'work.json': '{"publish_mode":"Public"}', 'gen/public.json': JSON.stringify(work()), 'nkg/nkg.json': '{"nodes":[]}' };
  for (const [f, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, f), text);
  let calls = 0; const haiku = port(() => { calls++; return { kana: 'かなです。' }; });
  const deps = { haiku, config, worksDir, jobsDir: path.join(root, 'jobs'), logDir: path.join(root, 'logs') };
  assert.equal(await regenKanaCommand(['--all', '--dry-run'], deps), 0); assert.equal(calls, 0); assert.ok(!fs.existsSync(deps.logDir));
  assert.equal(await regenKanaCommand(['--work', 'sample', '--output-dir', path.join(root, 'out')], deps), 0);
  assert.ok(fs.existsSync(path.join(root, 'out/sample.kana.json'))); assert.ok(!fs.existsSync(path.join(dir, 'gen/kana.json')));
  await generateWorkKana(dir, deps);
  assert.ok(fs.existsSync(path.join(dir, 'gen/kana.json')));
  for (const [f, text] of Object.entries(files)) assert.equal(fs.readFileSync(path.join(dir, f), 'utf8'), text);
  assert.equal(await regenKanaCommand(['--work', '../bad'], deps), 2);
});
test('kana: optional config ignores unknown values and keys', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kana-config-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const f = path.join(root, 'config.json'); fs.writeFileSync(f, '{"review":"auto","enabled":"auto","concurrency":"auto","retries":-1,"future":true}');
  assert.deepEqual(loadKanaConfig(f), { enabled: true, concurrency: 4, retries: 2, review: false });
});
test('kana: background starts immediately without blocking caller; model failure records warnings and settles', async t => {
  const { startKana, settleKana } = await import('../src/kana/background.ts');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kana-bg-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'gen')); fs.mkdirSync(path.join(root, 'nkg'));
  fs.writeFileSync(path.join(root, 'gen/public.json'), JSON.stringify(work())); fs.writeFileSync(path.join(root, 'nkg/nkg.json'), '{}');
  let release!: () => void; const gate = new Promise<void>(r => { release = r; }); let started = 0;
  const haiku = port(async () => { started++; await gate; throw new Error('model unavailable'); });
  const logs: string[] = [];
  startKana({ workDir: root, haiku, luna: haiku, jobId: 'bg', log: (s: string) => logs.push(s), now: () => new Date() } as any);
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(started > 0); assert.ok(!fs.existsSync(path.join(root, 'gen/kana.json')), 'caller proceeds while generation is waiting');
  release(); await settleKana();
  const m = JSON.parse(fs.readFileSync(path.join(root, 'gen/kana.json'), 'utf8'));
  assert.ok(m.paragraphs.every((p: any) => p.fallback)); assert.ok(logs.some(s => s.includes('warning')));
  fs.writeFileSync(path.join(root, 'gen/public.json'), 'bad json'); startKana({ workDir: root, haiku, jobId: 'bad', log: (s: string) => logs.push(s), now: () => new Date() } as any);
  await settleKana(); assert.ok(fs.existsSync(path.join(root, 'gen/kana-warning.json')));
});
test('kana: site staging embeds current sidecar without private authorship; stale sidecar is ignored', async t => {
  const { stageWorks, repoRoot } = await import('../src/site/stage.ts');
  const { acquireBuildLock } = await import('../src/site/build.ts');
  const { forbiddenContent } = await import('../src/gen/check.ts');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kana-stage-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.cpSync(path.join(repoRoot, 'site/fixtures/works'), root, { recursive: true });
  const index = JSON.parse(fs.readFileSync(path.join(root, 'INDEX.json'), 'utf8'));
  const id = index.works.find((w: any) => w.publish_mode === 'Public').work_id;
  const dir = path.join(root, id); const f = path.join(dir, 'gen/public.json');
  const w = JSON.parse(fs.readFileSync(f, 'utf8'));
  const m = await generateKana(w, {}, { config, haiku: port(() => ({ kana: 'かなです。' })) });
  fs.writeFileSync(path.join(dir, 'gen/kana.json'), JSON.stringify(m));
  const unlock = await acquireBuildLock();
  try {
    await stageWorks(root);
    const staged = path.join(repoRoot, `site/.input/works/${id}/public.json`);
    const data = JSON.parse(fs.readFileSync(staged, 'utf8'));
    assert.equal(data.tts_kana.paragraphs.length, m.paragraphs.length); assert.deepEqual(forbiddenContent(data.tts_kana), []);
    assert.ok(ttsHost(data).__raw.includes('かなです。'));
    w.pages.overview[0].paragraphs[0] += '変更'; fs.writeFileSync(f, JSON.stringify(w));
    await stageWorks(root); assert.equal(JSON.parse(fs.readFileSync(staged, 'utf8')).tts_kana, undefined);
    fs.writeFileSync(path.join(dir, 'gen/kana.json'), 'bad'); await stageWorks(root);
    assert.equal(JSON.parse(fs.readFileSync(staged, 'utf8')).tts_kana, undefined);
  } finally { await unlock(); }
});

test('kana: prompt and source attributes share math currency, escape and code boundaries', () => {
  const source = String.raw`通貨 $5$ と \$x$、コード ` + '`$z$`' + '、数式 $x^2$ と $$y=2$$';
  const prompt = kanaPrompt(source, [], false);
  assert.deepEqual(JSON.parse(prompt.split('入力に含まれる数式: ')[1]!.split('\n')[0]!), ['$x^2$', '$$y=2$$']);
  for (const literal of [String.raw`価格 \$5`, '$5$', '`$x$`']) assert.equal(ttsSource(literal), null);
});
