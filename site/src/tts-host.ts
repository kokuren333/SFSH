/**
 * Read-aloud host for the work top page only (client/tts.ts auto-mounts every [data-tts-root] host).
 * The host is an empty element: without JS nothing is shown. Display layer only — no page text is added.
 *
 * What is read (both page kinds share one host; selectors that do not exist on a page match nothing):
 *  - .book-reading  nonfiction / mixed: 「要旨（全編）」 heading, 全体の見取り図, every chapter heading and paragraph
 *  - .synopsis      fiction / mixed: 「あらすじ（全編・ネタバレ）」 heading, the spoiler notice, intro, chapters
 *  - .overview      fiction / mixed: the prose sections after the synopsis (folded ending spoilers only when opened)
 * Epistemic category (S-7 / S-4-3, fact and interpretation layers): the generator puts a non-visual
 * `data-tts-say="<category names>"` on each section's label line (.evidence-grade in templates.ts, .element-meta in
 * book.ts). The module speaks only that name (e.g. 「ハーネスの解釈」, 「確定設定、独自分析」) as a short utterance before
 * the section's first sentence; the grade / score part of the line is never read.
 * What is not read: the grade text of those lines (.evidence-grade, .element-meta), spoiler labels, the chapter
 * table of contents, the skip link inside the spoiler notice, the stance explanation under 「要旨（全編）」
 * (.book-reading > p), and everything the module always skips (nav, figures, tables, <summary>, buttons…).
 */
import { extractMathSpans } from './math-spans.ts';
import type { PublicWork } from './public-types.ts';
import { html, type Raw } from './html.ts';

export const TTS_ROOT = '.book-reading, .synopsis, .overview';
export const TTS_BLOCKS = 'h2, h3, h4, p';
export const TTS_EXCLUDE = '.synopsis-warning a, .synopsis-toc, .evidence-grade, .element-meta, .spoiler-label, .book-reading > p';

export function ttsHost(work?: PublicWork): Raw {
  return html`<div class="tts-host" data-tts-root="${TTS_ROOT}" data-tts-blocks="${TTS_BLOCKS}" data-tts-exclude="${TTS_EXCLUDE}"${work?.tts_kana ? html` data-tts-kana="${JSON.stringify(work.tts_kana.paragraphs.filter(p => !p.fallback).map(p => ({ index: p.index, key: p.key, source: p.source, kana: p.kana })))}"` : null}></div>`;
}

/** Keep the original formula-bearing source available when a math renderer changes DOM text. */
export function ttsSource(source: string): Raw | null {
  return extractMathSpans(source).length > 0 ? html` data-tts-source="${source}"` : null;
}
