// WP-5.4: common site pages and the site settings contract (harness/config/site.json → site/.input/site.public.json).
// Builds go to OS temp dirs only (never works/, site/dist/ or the ledger) and serialize on the build lock.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, posix, resolve } from 'node:path';
import { build, listFiles } from '../src/site/build.ts';
import { loadSiteSettings, repoRoot, siteSettingsPath } from '../src/site/stage.ts';
import { DEFAULT_SITE_SETTINGS, FALLBACK_SITE_NAME, validateSiteSettings } from '../../site/src/site-settings.ts';
import type { SiteSettings } from '../../site/src/site-settings.ts';

const worksDir = resolve(repoRoot, 'site/fixtures/works');
const COMMON = ['about', 'policy', 'spoilers'];
// TAKEDOWN-MIN (2026-12-01): the dedicated takedown page is gone; the about page keeps one contact line.
const CONTACT_LINE = 'お問い合わせ・取り下げ依頼は公開リポジトリの Issues へ';
const PUBLIC_INFO = 'このサイトは、公開情報から分かることだけを集めて作っています。原作そのもの（全文・映像・音声）は取得せず、公開されている書誌情報・あらすじ・解説・批評などの資料から分かる範囲で、独自の言葉で整理しています。';
const ISSUES = 'https://github.com/example/example/issues';
const custom: SiteSettings = { site_name: 'テスト名', contact: { kind: 'issues', url: ISSUES } };
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/;
// After the opening (CP-048, U-10): the committed contact window is the Issues of the public site repository.
const OPENED_ISSUES = 'https://github.com/kokuren333/sfsh-site/issues';
let tmp: string, defOut: string, customOut: string, preOut: string, defFiles: string[], customFiles: string[], preFiles: string[], customA2 = -1;
const read = (root: string, rel: string) => readFile(join(root, rel), 'utf8');

before(async () => {
  tmp = await mkdtemp(join(tmpdir(), 'sfsh-site-pages-'));
  defOut = join(tmp, 'default'); customOut = join(tmp, 'custom'); preOut = join(tmp, 'pre-opening');
  // Default = harness/config/site.json (checked below to be the committed post-opening settings).
  await build({ worksDir, out: defOut, a2ReportPath: join(tmp, 'a2-default.json') });
  // The pre-opening code default (CP-041: no link yet) stays supported as an injected setting.
  await build({ worksDir, out: preOut, a2ReportPath: join(tmp, 'a2-pre.json'), site: DEFAULT_SITE_SETTINGS });
  preFiles = await listFiles(preOut);
  customA2 = (await build({ worksDir, out: customOut, a2ReportPath: join(tmp, 'a2-custom.json'), site: custom, baseUrl: 'https://example.invalid/project/' })).a2.detected;
  defFiles = await listFiles(defOut); customFiles = await listFiles(customOut);
});
after(async () => { if (tmp?.startsWith(tmpdir())) await rm(tmp, { recursive: true, force: true }); });

test('committed harness/config/site.json is the post-opening setting (CP-048): name SFSH (AMENDMENT 10), window = sfsh-site Issues (U-10)', async () => {
  const opened = { site_name: 'SFSH', contact: { kind: 'issues', url: OPENED_ISSUES } };
  assert.deepEqual(await loadSiteSettings(), opened);
  assert.deepEqual(JSON.parse(await readFile(siteSettingsPath, 'utf8')), opened);
  assert.deepEqual(DEFAULT_SITE_SETTINGS, { site_name: null, contact: { kind: 'issues', url: null } }, 'code default = pre-opening (no link)');
});

test('the three common pages exist, are static (no script), listed in the HTML sitemap, and sitemap.xml goes through the same list', async () => {
  for (const out of [defOut, customOut]) {
    const files = out === defOut ? defFiles : customFiles;
    const map = await read(out, 'sitemap/index.html');
    for (const dir of COMMON) {
      assert.ok(files.includes(`${dir}/index.html`), dir);
      const page = await read(out, `${dir}/index.html`);
      assert.doesNotMatch(page, /<script\b/, `${dir} must be readable without JS`);
      assert.ok(map.includes(`href="../${dir}/"`), `sitemap lists ${dir}`);
    }
  }
  const xml = await read(customOut, 'sitemap.xml');
  for (const dir of COMMON) assert.ok(xml.includes(`<loc>https://example.invalid/project/${dir}/</loc>`), `sitemap.xml lists ${dir}`);
  const about = await read(defOut, 'about/index.html');
  for (const label of ['確定設定', '一般的解釈', '考察', '独自分析', '情報不足', '出典']) assert.ok(about.includes(label), label);
  assert.doesNotMatch(about, /開設時に案内します/);
  const policy = await read(defOut, 'policy/index.html');
  for (const phrase of ['非公式', '引用もしません', '自作', 'アクセス解析']) assert.ok(policy.includes(phrase), phrase);
  // TAKEDOWN-MIN: the public-information note opens about and policy; no take-down-first policy, no 15-minute target.
  for (const [name, page] of [['about', about], ['policy', policy]] as const) {
    assert.ok(/<h1>[^<]*<\/h1><p>([^<]*)<\/p>/.exec(page)?.[1] === PUBLIC_INFO, `${name} opens with the public-information note`);
  }
  assert.ok(about.includes(CONTACT_LINE), 'about keeps the contact line');
  const spoilers = await read(defOut, 'spoilers/index.html');
  for (const phrase of ['ネタバレなし', '中盤のネタバレ', '結末のネタバレ', '結末に触れる内容（クリックで表示）', '対象範囲']) assert.ok(spoilers.includes(phrase), phrase);
  assert.ok(!spoilers.includes('公開を遅らせる期間'));
  for (const out of [defOut, customOut]) {
    const files = out === defOut ? defFiles : customFiles;
    assert.ok(!files.some(f => f.startsWith('takedown/')), 'no takedown page');
    for (const path of files.filter(p => p.endsWith('.html'))) {
      const page = await read(out, path);
      assert.ok(!page.includes('takedown/'), `${path} links no takedown page`);
      for (const banned of ['15分', 'まず該当するページを取り下げます', '履歴にも残りません']) assert.ok(!page.includes(banned), `${banned} in ${path}`);
    }
  }
});

test('committed settings: official name SFSH (AMENDMENT 10) in header and titles, no 仮称; about links the sfsh-site Issues; no other GitHub link', async () => {
  for (const path of defFiles.filter(p => p.endsWith('.html'))) {
    const page = await read(defOut, path);
    assert.ok(page.includes(`<a class="site-name" href="`) && page.includes(`">${FALLBACK_SITE_NAME}</a>`), path);
    assert.match(page, new RegExp(`<title>[^<]* \\| ${FALLBACK_SITE_NAME}</title>`), path);
    assert.ok(!page.includes('仮称'), `仮称 left in ${path}`);
    const gh = page.match(/<a href="https:\/\/github\.com[^"]*"/g) ?? [];
    assert.deepEqual(gh, path === 'about/index.html' ? [`<a href="${OPENED_ISSUES}"`] : [], path);
  }
  const about = await read(defOut, 'about/index.html');
  assert.ok(about.includes(`<a href="${OPENED_ISSUES}" rel="noopener">${OPENED_ISSUES}</a>`));
});

test('pre-opening defaults (injected DEFAULT_SITE_SETTINGS): about names the Issues without a link; no dead or GitHub link', async () => {
  for (const path of preFiles.filter(p => p.endsWith('.html'))) assert.ok(!(await read(preOut, path)).includes('<a href="https://github.com'), path);
  const about = await read(preOut, 'about/index.html');
  assert.ok(about.includes(`${CONTACT_LINE}。`));
  assert.doesNotMatch(about.replace(/<footer[\s\S]*$/, ''), /<a href="https?:/);
  assert.deepEqual(preFiles, defFiles, 'same file set as the committed-settings build');
});

test('injected settings: site name replaces the fallback everywhere, about links the Issues URL, nothing else changes structure', async () => {
  assert.equal(customA2, 0, 'the contact link is not an A-2 finding');
  for (const path of customFiles) assert.ok(!(await read(customOut, path)).includes(FALLBACK_SITE_NAME), `fallback name leaked into ${path}`);
  for (const path of customFiles.filter(p => p.endsWith('.html'))) {
    const page = await read(customOut, path);
    assert.ok(page.includes('">テスト名</a>'), path);
    assert.match(page, /<title>[^<]* \| テスト名<\/title>/, path);
  }
  assert.match(await read(customOut, 'about/index.html'), /<p>テスト名は、物語の構造を分析する非公式のサイトです。/);
  assert.match(await read(customOut, 'policy/index.html'), /<p>テスト名は非公式のサイトです。/);
  assert.ok((await read(customOut, 'about/index.html')).includes(`<a href="${ISSUES}" rel="noopener">${ISSUES}</a>`));
  assert.deepEqual(customFiles.filter(p => p !== 'sitemap.xml'), defFiles, 'same file set as the default build (plus sitemap.xml from the base URL)');
});

test('no page in either build contains an email address', async () => {
  for (const [out, files] of [[defOut, defFiles], [customOut, customFiles]] as const) {
    for (const path of files) assert.doesNotMatch(await read(out, path), EMAIL, path);
  }
});

test('footer links (3 common pages + sitemap) resolve to existing files from every page depth; global nav keeps <= 5 items', async () => {
  for (const path of defFiles.filter(p => p.endsWith('.html'))) {
    const page = await read(defOut, path);
    const footer = /<footer class="site-footer">([\s\S]*?)<\/footer>/.exec(page)?.[1] ?? '';
    const hrefs = [...footer.matchAll(/<a href="([^"]+)"/g)].map(m => m[1]!);
    assert.equal(hrefs.length, COMMON.length + 1, path);
    const targets = hrefs.map(h => posix.normalize(posix.join(posix.dirname(path), h)).replace(/\/?$/, '/index.html').replace(/^\.\//, '').replace(/^\/index\.html$/, 'index.html'));
    assert.deepEqual(targets, [...COMMON, 'sitemap'].map(d => `${d}/index.html`), path);
    for (const t of targets) assert.ok(existsSync(join(defOut, t)), `${path} → ${t}`);
    for (const nav of page.matchAll(/<nav aria-label="グローバル">([\s\S]*?)<\/nav>/g)) assert.ok((nav[1]!.match(/<a /g) || []).length <= 5, path);
  }
});

test('invalid settings are rejected by validation and by the build (http URL, email-like text, markup, multi-line, long names, extra keys)', async () => {
  const bad: unknown[] = [
    { site_name: null, contact: { kind: 'issues', url: 'http://github.com/example/example/issues' } },
    { site_name: null, contact: { kind: 'issues', url: 'https://user:pw@github.com/example/example/issues' } },
    { site_name: null, contact: { kind: 'issues', url: 'https://github.com/example/example/issues?q=1' } },
    { site_name: null, contact: { kind: 'issues', url: 'https://github.com/example/example/issues#top' } },
    { site_name: null, contact: { kind: 'issues', url: 'javascript:alert(1)' } },
    { site_name: null, contact: { kind: 'mail', url: null } },
    { site_name: 'contact' + '@' + 'example.com', contact: { kind: 'issues', url: null } },
    { site_name: '<script>alert(1)</script>', contact: { kind: 'issues', url: null } },
    { site_name: '一行目\n二行目', contact: { kind: 'issues', url: null } },
    { site_name: 'あ'.repeat(41), contact: { kind: 'issues', url: null } },
    { site_name: '', contact: { kind: 'issues', url: null } },
    { site_name: null, contact: { kind: 'issues', url: null }, analytics: true },
    { site_name: null },
    null,
  ];
  for (const b of bad) assert.throws(() => validateSiteSettings(b), /Invalid site settings/, JSON.stringify(b));
  assert.deepEqual(validateSiteSettings(custom), custom);
  assert.equal(validateSiteSettings({ site_name: 'あ'.repeat(40), contact: { kind: 'issues', url: null } }).site_name, 'あ'.repeat(40));
  // The build stages (and validates) before deleting or writing the output: the rejected build leaves no output.
  for (const b of bad.slice(0, 1).concat(bad.slice(6, 8))) {
    const out = join(tmp, 'rejected');
    await assert.rejects(build({ worksDir, out, a2ReportPath: join(tmp, 'a2-rejected.json'), site: b as SiteSettings }), /Invalid site settings/);
    assert.ok(!existsSync(out));
  }
  // An invalid config file is a build error too (loadSiteSettings is the default source).
  const file = join(tmp, 'site.json');
  await writeFile(file, JSON.stringify({ site_name: null, contact: { kind: 'issues', url: 'http://example.invalid/issues' } }));
  await assert.rejects(loadSiteSettings(file), /must use https/);
});

test('read-aloud (TTS): work top pages load the module; without generated audio no host is rendered; assets emitted', async () => {
  const htmlFiles = defFiles.filter(p => p.endsWith('.html'));
  const top = htmlFiles.filter(p => /^works\/[^/]+\/index\.html$/.test(p));
  assert.ok(top.length >= 2, 'fixture work top pages');
  for (const path of htmlFiles) {
    const page = await read(defOut, path);
    const isTop = top.includes(path);
    // The fixture works carry no generated audio, so no page renders a player host (audio is opt-in per work).
    assert.ok(!page.includes('tts-host'), `${path}: no host without generated audio`);
    assert.equal(page.includes('assets/client/tts.js'), isTop, `${path}: module only on work top pages`);
    if (!isTop) continue;
    assert.match(page, /<script type="module" src="\.\.\/\.\.\/assets\/client\/tts\.js"><\/script>/);
    // Progressive enhancement: the controls are created by JS; the static page has no TTS button or text.
    assert.doesNotMatch(page, /tts-bar|tts-btn|読み上げ/);
  }
  for (const f of ['assets/client/tts.js', 'assets/client/tts.css']) assert.ok(defFiles.includes(f), f);
  const js = await read(defOut, 'assets/client/tts.js');
  assert.doesNotMatch(js, /^import |\bimport\(/m, 'portable: the module has no imports');
  assert.match(js, /export function parseAudioData/);
  assert.doesNotMatch(js, /speechSynthesis/, 'the Web Speech route is removed');
  const css = await read(defOut, 'assets/site.css');
  assert.ok(css.includes(await read(defOut, 'assets/client/tts.css')), 'site.css carries the same TTS styles (one stylesheet per page)');
});

test('read-aloud (TTS): with generated audio, nonfiction and mixed top pages get the host before the reading; book detail pages do not', async () => {
  const { fixtures } = await import('../../site/fixtures/data.ts');
  const { bookWorkBody, bookPageBody } = await import('../../site/src/book.ts');
  const { workBody } = await import('../../site/src/templates.ts');
  const tokens = JSON.parse(await readFile(resolve(repoRoot, 'site/src/design/tokens.json'), 'utf8'));
  const w = structuredClone(fixtures[0]!);
  w.work.kind = 'nonfiction';
  w.book = { nodes: [], edges: [], pages: [
    { slug: 'summary', label: '要旨（全編）', module: 'B00', blocks: [{ id: 'i1', heading: '問い', paragraphs: ['要旨です。'], based_on: [], stance: 'author_claim', epistemic: 'canon', spoiler: 'none' }] },
    { slug: 'thesis', label: '中心命題', module: 'B01', blocks: [{ id: 't1', heading: '命題', paragraphs: ['命題です。'], based_on: [], stance: 'author_claim', epistemic: 'canon', spoiler: 'none' }] },
  ] };
  const plain = bookWorkBody(w).__raw;
  // Read-aloud category hook: a non-visual attribute with the category name only (no grade); the visible line is unchanged.
  assert.ok(plain.includes('<p class="element-meta" data-tts-say="著者の主張">著者の主張 · 根拠の信頼度 '), 'nonfiction label hook');
  assert.doesNotMatch(plain, /data-tts-say="[^"]*信頼度/);
  // No generated audio → no player host anywhere.
  assert.doesNotMatch(plain, /tts-host/);
  assert.doesNotMatch(bookPageBody(w, 'thesis').__raw, /tts-host/);
  // With generated audio → the host (cue data + the two renderer-placed <audio> elements) precedes the reading.
  w.tts_audio = { src: 'audio/voice.mp3', duration: 12.3, voice: 'kokuren_3rd', cues: [{ index: 0, key: 'book/summary/0/0', source: '要旨です。', start: 0, end: 12.3 }] };
  const nonfiction = bookWorkBody(w).__raw;
  assert.ok(nonfiction.indexOf('class="tts-host"') >= 0 && nonfiction.indexOf('class="tts-host"') < nonfiction.indexOf('class="book-reading"'));
  assert.ok(nonfiction.includes('data-tts-audio=') && nonfiction.includes('data-tts-voice') && nonfiction.includes('data-tts-bed'), 'host carries cue data and both audio elements');
  assert.doesNotMatch(bookPageBody(w, 'thesis').__raw, /tts-host/);
  w.work.kind = 'mixed';
  const index = { works: [], vocab: { media: [], genres: [], tags: [] } } as never;
  const mixed = workBody(w, index, tokens).__raw;
  assert.equal((mixed.match(/class="tts-host"/g) ?? []).length, 1);
  assert.ok(mixed.indexOf('class="tts-host"') < mixed.indexOf('class="book-reading"'));
  for (const m of mixed.matchAll(/<div class="evidence-grade" data-tts-say="([^"]*)">(.*?)<\/div>/g)) {
    const shown = [...m[2]!.matchAll(/<span class="epistemic ep-[a-z_]+">\S+ ([^<]+)<\/span>/g)].map(x => x[1]).join('、');
    assert.equal(m[1], shown, 'evidence-grade hook = the shown category names, nothing else');
  }
  assert.match(mixed, /<div class="evidence-grade" data-tts-say="[^"]+">/, 'fiction label hook');
});
