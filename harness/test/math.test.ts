import test from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { extractMathSpans, mapOutsideMath, maskMath, sameMath } from '../../site/src/math-spans.ts';
import { mathText } from '../../site/src/math.ts';
import { build, listFiles } from '../src/site/build.ts';
import { fixtures } from '../../site/fixtures/data.ts';
import { buildA1Index, flaggedSpans, makeReducer } from '../src/check/a1.ts';
import { autoCheck } from '../src/check/stage.ts';
import { processFile } from '../src/check/dist.ts';
import { longQuotes } from '../src/check/advisory.ts';
import { removeSpans, sentenceSpans } from '../src/check/leaves.ts';
import { genContext, makeGenWork } from '../src/gen/testFixtures.ts';
import { fakePort } from '../src/nkg/testFixtures.ts';
import { applyVerbatimGuard, splitSentences } from '../src/gen/write.ts';
import { hasVerbatimRun, normKey, windows } from '../src/research/textMatch.ts';
import { composePublicWork } from '../src/gen/compose.ts';
import { DEFAULT_CONFORMANCE, evaluateConformance } from '../src/check/conformance.ts';
import { composeWritingPrompt, MATH_WRITING_RULES } from '../src/gen/writingFragments.ts';
import { numbersIn } from '../src/check/writing.ts';
import { scanDist } from '../src/check/dist.ts';

test('math boundaries: escaped dollars, currency, whitespace, unmatched delimiters and Markdown code', () => {
  const input = String.raw`日本語 $x_1$、$2+2$、$$
\\frac{a}{b}
$$、\$literal\$、$5 and $10、$ 5 $、$5$、$x $、$unclosed`;
  const spans = extractMathSpans(input);
  assert.deepEqual(spans.map(s => [s.tex, s.display]), [['x_1', false], ['2+2', false], [String.raw`\n\\frac{a}{b}\n`.replaceAll('\\n', '\n'), true]]);
  for (const s of spans) {
    assert.equal(input.slice(s.contentStart, s.contentEnd), s.tex);
    assert.equal(input.slice(s.start, s.end), (s.display ? '$$' : '$') + s.tex + (s.display ? '$$' : '$'));
  }
  assert.deepEqual(extractMathSpans('`$x$`\n```tex\n$y$\n```\n~~~\n$z$\n~~~\n$$$no$$$'), []);
  assert.equal(extractMathSpans(String.raw`\\$x$`).length, 1);
  assert.equal(extractMathSpans('$a\nb$').length, 0);
  assert.equal(extractMathSpans('\u{1f4da} $x$')[0]?.start, 3);
  assert.equal(sameMath('$x$', '$y$'), false);
  assert.equal(sameMath('前 $x$', '後 $x$'), true);
  assert.equal(extractMathSpans('`` $x$ `` $y$')[0]?.tex, 'y');
});

test('math is opaque to formatting, sentence splitting, copy/quotation checks and conformance', () => {
  const formula = '$\\text{「' + '公開情報から必要な式だけを説明するための表示試験用文字列です'.repeat(2) + '」！？} + 123 + 456$';
  const text = '前です。' + formula + '後です。';
  assert.equal(mapOutsideMath(text, s => s.replaceAll('。', '.')), '前です.' + formula + '後です.');
  assert.equal(maskMath(text).length, text.length);
  assert.equal(splitSentences(text).join(''), text);
  assert.equal(sentenceSpans(text).map(s => s.text).join(''), text);
  assert.ok(sentenceSpans(text).some(s => s.text.includes(formula)));
  const idx = buildA1Index({ texts: [formula], checked: 1, missing: [] }, makeReducer([]));
  assert.deepEqual(flaggedSpans(text, idx), []);
  assert.equal(hasVerbatimRun(maskMath(text, "\0"), windows(normKey(formula), 30), 30), false);
  assert.deepEqual(numbersIn(formula), []);
  assert.equal(removeSpans(text, [{ start: 0, end: text.length }]), formula);
  const pw = structuredClone(fixtures[0]!);
  pw.pages.overview[0]!.paragraphs = [text];
  assert.deepEqual(longQuotes(pw), []);
  pw.pages.overview[0]!.paragraphs = ['「' + 'あ'.repeat(40) + '」'];
  assert.equal(longQuotes(pw).length, 1);
  pw.pages.overview[0]!.paragraphs = [text];
  const before = JSON.stringify(pw);
  evaluateConformance({ workDir: tmpdir(), candidate: pw, candidateKind: 'public', baseline: null, cfg: DEFAULT_CONFORMANCE, rightsFromReport: false });
  assert.equal(JSON.stringify(pw), before);
  // Outside prose remains checked even adjacent to a formula.
  const copy = 'これは出典から写された長い文章という想定の検査用文字列です。';
  const hits = flaggedSpans(copy + formula, buildA1Index({ texts: [copy], checked: 1, missing: [] }, makeReducer([])));
  assert.ok(hits.length);
  assert.ok(removeSpans(copy + formula, hits).includes(formula));
});

test('KaTeX escapes surrounding text, fails softly and never trusts LaTeX HTML/URLs', () => {
  assert.equal(mathText('式なし <script> &').__raw, '式なし &lt;script&gt; &amp;');
  assert.equal(mathText(String.raw`価格 \$5`).__raw, '価格 $5');
  assert.match(mathText('$x < y$').__raw, /class="katex"/);
  assert.doesNotMatch(mathText('$x < y$').__raw, /\$/);
  assert.match(mathText(String.raw`$\frac{$`).__raw, /katex-error/);
  assert.match(mathText(String.raw`$\frac{$`).__raw, /\\frac\{/);
  assert.doesNotMatch(mathText(String.raw`$\href{javascript:alert(1)}{x}$`).__raw, /href=/);
  assert.doesNotMatch(mathText(String.raw`$\text{<script>alert(1)</script>}$`).__raw, /<script>/);
});

test('writing prompt carries LaTeX conventions and public-information/no-reproduction rule', () => {
  const prompt = composeWritingPrompt('facts', null, { sentenceEnding: 'です・ます', language: '日本語' }, 'task');
  assert.ok(prompt.includes(MATH_WRITING_RULES));
  assert.match(prompt, /\$\.\.\.\$/);
  assert.match(prompt, /原典の式を転載しない/);
});

test('Markdown math fixture survives compose and the actual permissioned site build with local assets', async () => {
  const root = process.env.SFSH_MATH_TEST_ROOT || await mkdtemp(join(tmpdir(), 'sfsh-math-'));
  const works = join(root, 'works'), out = join(root, 'dist');
  await mkdir(root, { recursive: true });
  await cp(resolve('site/fixtures/works'), works, { recursive: true });
  const markdown = await readFile(new URL('./fixtures/math-sample.md', import.meta.url), 'utf8');
  const paragraphs = markdown.replace(/^# .*\n\n/, '').trim().split(/\n\n/);
  const projection = structuredClone(fixtures[0]!);
  projection.pages.overview[0]!.paragraphs = paragraphs;
  // compose keeps authored LaTeX byte-for-byte (including display newlines).
  const pw = composePublicWork(projection, { overview: { page: 'overview', generated_at: '2026-12-03T00:00:00Z', blocks: projection.pages.overview.map(b => ({ ...b, slot: 'overview', authored_by: 'haiku', reviewed_by: 'luna', review: 'agreed' })) } }, { tags: null, first_published_at: null, updated_at: null });
  assert.deepEqual(pw.pages.overview[0]!.paragraphs, paragraphs);
  await writeFile(join(works, pw.work.work_id, 'gen/public.json'), JSON.stringify(pw));
  const summary = await build({ worksDir: works, out, a2ReportPath: join(root, 'a2.json') });
  assert.equal(summary.a2.detected, 0);
  const page = await readFile(join(out, 'works', pw.work.work_id, 'index.html'), 'utf8');
  assert.match(page, /class="katex"/);
  assert.match(page, /class="katex-display"/);
  assert.match(page, /href="\.\.\/\.\.\/assets\/katex\/katex.min.css"/);
  assert.doesNotMatch(page.replace(/ data-tts-source="[^"]*"/g, ''), /\$|katex\.js|katex\.mjs/);
  const plain = await readFile(join(out, 'index.html'), 'utf8');
  assert.doesNotMatch(plain, /assets\/katex/);
  const css = await readFile(join(out, 'assets/katex/katex.min.css'), 'utf8');
  assert.doesNotMatch(css, /\.woff\)|\.ttf\)|https?:|--color-/);
  const fontNames = [...css.matchAll(/url\(fonts\/([^)]*)\)/g)].map(m => m[1]!);
  assert.ok(fontNames.length > 0);
  for (const name of fontNames) assert.equal((await readFile(join(out, 'assets/katex/fonts', name))).toString('ascii', 0, 4), 'wOF2');
  assert.ok((await listFiles(out)).includes('assets/katex/LICENSE'));
  assert.equal(scanDist(out).length, 0);
});


test('S3 copy guard preserves formulas on a prose rewrite and on the sentence-removal fallback', async () => {
  const root = await mkdtemp(join(tmpdir(), 'sfsh-math-guard-'));
  const dir = makeGenWork(root);
  const copy = 'これは出典から写された長い文章という想定の検査用文字列であり、この内容をそのまま写すことは避けます';
  assert.ok(copy.length >= 30);
  const formula = String.raw`$\text{句読点。！？} + x_1$`;
  await writeFile(join(dir, 'research/raw/s000000001.txt'), copy);
  const original = copy + formula + '。';
  for (const rewrite of [original, '式を壊した修正文 $y$。', '修正文です。' + formula]) {
    const haiku = fakePort('haiku', () => ({ units: [{ id: 'math', paragraphs: [rewrite] }] }));
    const ctx = genContext(dir, fakePort('luna', () => undefined), haiku);
    const result = await applyVerbatimGuard(ctx, '数式試験', [{ id: 'math', page: 'overview', slot: 'overview', heading: null, paragraphs: [original], based_on: ['ch01'], spoiler: 'none', epistemic: 'canon', quiz: null }], []);
    assert.equal(result.units.length, 1);
    assert.ok(result.units[0]!.paragraphs.join('').includes(formula));
    assert.ok(!result.units[0]!.paragraphs.join('').includes(copy));
  }
});


test('S4 autocheck leaves math alone and rejects rewrites that alter it', async () => {
  const root = await mkdtemp(join(tmpdir(), 'sfsh-math-autocheck-'));
  const dir = makeGenWork(root);
  const copy = 'これは出典から写された長い文章という想定の検査用文字列であり、この内容をそのまま写すことは避けます';
  const formula = String.raw`$\text{句読点。！？} + x_1$`;
  const pw = structuredClone(fixtures[0]!);
  pw.pages.overview[0]!.paragraphs = [copy + formula + '。'];
  await mkdir(join(dir, 'gen'), { recursive: true });
  await writeFile(join(dir, 'gen/public.json'), JSON.stringify(pw));
  await writeFile(join(dir, 'research/raw/s000000001.txt'), copy);
  const haiku = fakePort('haiku', req => ({ items: [...req.prompt.matchAll(/^## (i\d+)（/gm)].map(m => ({ id: m[1], text: '式を壊した修正文 $y$。' })) }));
  await autoCheck(genContext(dir, fakePort('luna', () => ({ items: [] })), haiku));
  const after = JSON.parse(await readFile(join(dir, 'gen/public.json'), 'utf8'));
  assert.equal(after.pages.overview[0].paragraphs[0], formula);
});

test('A2 permits only local KaTeX font references in its dedicated stylesheet', () => {
  const font = 'a{src:url(fonts/KaTeX_Size1-Regular.woff2)}';
  assert.deepEqual(processFile('assets/katex/katex.min.css', Buffer.from(font)).hits, []);
  assert.equal(processFile('assets/site.css', Buffer.from(font)).hits.length, 1);
  for (const target of ['https://example.invalid/font.woff2', '../other.woff2', 'fonts/KaTeX_Main-Regular.woff', 'fonts/KaTeX_x.png']) {
    assert.equal(processFile('assets/katex/katex.min.css', Buffer.from(`a{src:url(${target})}`)).hits.length, 1);
  }
});
