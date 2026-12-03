import { bookPageBody, bookSources } from "./book.ts";
import { paperPageBody } from "./paper.ts";
import { loadInput, readInputBytes, readSource, readSourceBytes, readMathAssets } from './input.ts';
import { createHash } from 'node:crypto';
import { createOutput } from './output.ts';
import { html } from './html.ts';
import { tokensToCss } from './design/tokensCss.ts';
import type { DesignTokens } from './design/tokens-types.ts';
import { loadFigures } from './figure-adapter.ts';
import { compareReading } from './search-core.ts';
import { commonPages, creatorId, entrances, hasSubpage, indexBody, layout, prefixFor, rows, searchBody, subpages, subpageBody, topBody, workBody } from './templates.ts';
import type { Subpage } from './templates.ts';
import { aboutBody, policyBody, spoilersBody } from './pages.ts';

export async function buildSite(out: string, baseUrl?: string): Promise<number> {
  const { index, works, site } = loadInput();
  index.works.sort(compareReading);
  const tokens = JSON.parse(readSource('design/tokens.json')) as DesignTokens;
  const figures = await loadFigures();
  const write = createOutput(out), pages: { path: string; title: string }[] = [];
  let hasMath = false;
  const phase = !!readSource('client/phase.ts', true);
  const page = (path: string, title: string, body: ReturnType<typeof html>, script?: string, usePhase = false) => {
    pages.push({ path, title });
    let rendered = layout(site, path, title, body, script, usePhase && phase, undefined, favicon);
    if (/class="katex(?: |"|-)/.test(body.__raw)) {
      hasMath = true;
      rendered = rendered.replace('</head>', html`<link rel="stylesheet" href="${prefixFor(path)}assets/katex/katex.min.css"></head>`.__raw);
    }
    write(path, rendered);
  };
  // client/tts.css (read-aloud, work top pages) rides in site.css (one stylesheet per page) and is also emitted next to
  // assets/client/tts.js so the portable pair can be copied as is.
  const ttsCss = readSource('client/tts.css', true);
  // AMENDMENT 19 (Circuit White skin): design/skin.css (colors) and design/pixel.css (pixel-art wiring) come after the
  // theme and before the read-aloud CSS. The PNG / ICO files listed in design/pixel/manifest.json are copied as is
  // (sha256 re-checked); the same manifest is the A-2 allow-list (harness/src/check/dist.ts).
  write('assets/site.css', tokensToCss(tokens) + readSource('styles/base.css') + readSource('styles/figures.css', true) + readSource('styles/cards.css', true) + readSource('design/theme.css', true) + readSource('design/skin.css', true) + readSource('design/pixel.css', true) + ttsCss);
  const pixel = readSource('design/pixel/manifest.json', true);
  const favicon = !!pixel && copyPixelAssets(JSON.parse(pixel) as PixelManifest, write);
  if (ttsCss) write('assets/client/tts.css', ttsCss);
  // The site-wide BGM bed for the read-aloud player (a renderer-owned generated asset, sha256-pinned
  // by design/audio/manifest.json and allow-listed for A-2 by the harness build).
  try { write('assets/audio/bed.mp3', readSourceBytes('design/audio/bed.mp3')); } catch { /* bed not built yet */ }
  write('catalog.json', JSON.stringify(index.works, null, 2));
  write('robots.txt', 'User-agent: *\nAllow: /\n');
  write('.nojekyll', '');
  page('index.html', 'トップ', topBody(index));
  page('works/index.html', '作品索引', indexBody(index), 'sort');
  page('genres/index.html', 'ジャンル', entrances(index, 'genres', '../'));
  page('search/index.html', '作品検索', searchBody(index), 'search');
  // Common pages (WP-5.4): the same list feeds the footer links in every page.
  const common = { about: aboutBody(site, tokens), policy: policyBody(site), spoilers: spoilersBody() };
  for (const c of commonPages) page(`${c.dir}/index.html`, c.title, common[c.dir]);
  // GitHub Pages serves 404.html for a missing path at ANY depth: with a base URL its links are root-absolute
  // (the base URL's path, e.g. /REPOSITORY/), otherwise relative (local preview).
  const root404 = baseUrl ? new URL(baseUrl).pathname.replace(/\/?$/, '/') : './';
  pages.push({ path: '404.html', title: 'ページが見つかりません' });
  write('404.html', layout(site, '404.html', 'ページが見つかりません', html`<p>指定されたページはありません。</p><a href="${root404}works/">作品索引から探す</a>`, undefined, false, root404, favicon));
  for (const axis of ['genres', 'media'] as const) for (const v of index.vocab[axis]) {
    const items = index.works.filter(w => axis === 'media' ? w.medium === v.slug : w.genres.includes(v.slug));
    if (items.length) page(`${axis}/${v.slug}/index.html`, v.label, rows(items, '../../', index));
  }
  for (const name of [...new Set(index.works.flatMap(w => w.creators))].sort()) {
    page(`creators/${creatorId(name)}/index.html`, name, rows(index.works.filter(w => w.creators.includes(name)), '../../', index));
  }
  for (const work of [...works].sort((a, b) => compareReading(a.work, b.work))) {
    // Read-aloud (client/tts.js) on the work top page only; detail pages stay as they are.
    page(`works/${work.work.work_id}/index.html`, work.work.title, workBody(work, index, tokens), 'tts');
    // The work's pre-generated reading audio, staged next to its public.json by the harness.
    if (work.tts_audio) write(`works/${work.work.work_id}/${work.tts_audio.src}`, readInputBytes(`works/${work.work.work_id}/${work.tts_audio.src}`));
    for (const bp of work.book?.pages ?? []) {
      if (bp.slug === 'summary') continue;
      if (!/^[a-z][a-z-]{1,40}$/.test(bp.slug) || Object.hasOwn(subpages,bp.slug)) throw new Error('Unsafe or duplicate book page route');
      page(`works/${work.work.work_id}/${bp.slug}/index.html`, `${work.work.title} — ${bp.label}`, work.paper ? paperPageBody(work, bp.slug) : bookPageBody(work,bp.slug));
    }
    if (work.work.kind === 'nonfiction') page(`works/${work.work.work_id}/sources/index.html`, `${work.work.title} — 出典`, bookSources(work));
    for (const sub of Object.keys(subpages) as Subpage[]) if (hasSubpage(work, sub)) {
      page(`works/${work.work.work_id}/${sub}/index.html`, `${work.work.title} — ${subpages[sub]}`, subpageBody(work, sub, tokens, figures), undefined, true);
    }
  }
  pages.push({ path: 'sitemap/index.html', title: 'サイトマップ' });
  pages.sort((a, b) => a.path.localeCompare(b.path, 'en'));
  write('sitemap/index.html', layout(site, 'sitemap/index.html', 'サイトマップ', html`<ul>${pages.map(p => html`<li><a href="../${p.path === 'index.html' ? '' : p.path.replace(/index\.html$/, '')}">${p.title}</a></li>`)}</ul>`, undefined, false, undefined, favicon));
  if (baseUrl) {
    const base = new URL(baseUrl);
    if (!['http:', 'https:'].includes(base.protocol) || base.search || base.hash || base.username || base.password) throw new Error('Invalid base URL');
    const root = base.href.replace(/\/$/, '') + '/';
    // XML tags use the same escaping boundary as HTML. The standard namespace is omitted.
    write('sitemap.xml', '<?xml version="1.0" encoding="UTF-8"?>\n' + html`<urlset>${pages.map(p => html`<url><loc>${root + p.path.replace(/index\.html$/, '')}</loc></url>`)}</urlset>`.__raw);
  }
  if (hasMath) {
    const assets = readMathAssets();
    write('assets/katex/katex.min.css', assets.css + '\n.katex-display { max-width: 100%; overflow-x: auto; overflow-y: hidden; padding-block: .25em; }\n');
    write('assets/katex/LICENSE', assets.license);
    for (const font of assets.fonts) write(`assets/katex/fonts/${font.name}`, font.bytes);
  }
  return pages.length;
}
interface PixelManifest { schema: 'sfsh-pixel/1'; files: { name: string; source: string; out: string; sha256: string }[] }
/** Copies the skin's pixel assets into the build. Returns whether favicon.ico was written (then every page links it). */
function copyPixelAssets(m: PixelManifest, write: (rel: string, content: string | Buffer) => void): boolean {
  if (m.schema !== 'sfsh-pixel/1') throw new Error('Unknown pixel manifest');
  let favicon = false;
  for (const f of m.files) {
    if (!/^[a-z0-9-]+\.(png|ico)$/.test(f.source) || !(f.out === 'favicon.ico' || f.out === `assets/pixel/${f.source}`)) throw new Error('Unsafe pixel asset path');
    const bytes = readSourceBytes(`design/pixel/${f.source}`);
    if (createHash('sha256').update(bytes).digest('hex') !== f.sha256) throw new Error(`Pixel asset ${f.source} does not match its manifest sha256`);
    write(f.out, bytes);
    if (f.out === 'favicon.ico') favicon = true;
  }
  return favicon;
}
if (process.argv[1]?.replace(/\\/g, '/').endsWith('/site/src/build.ts')) {
  buildSite(process.argv[2]!, process.argv[3]).then(n => console.log(`pages=${n}`));
}
