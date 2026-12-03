/** Shared paragraph inventory for top-page speech; detail pages are intentionally excluded. */
import type { PublicWork, TextBlock } from './public-types.ts';
export interface KanaSource { index: number; key: string; source: string }
export interface KanaParagraph extends KanaSource { source_hash: string; kana: string; fallback: boolean }
export interface KanaMetadata {
  schema: 'sfsh-kana/1'; work_id: string; source_hash: string; created_at: string;
  authored_by: string; reviewed_by: string | null; paragraphs: KanaParagraph[]; warnings: string[];
}
export type KanaPlayback = Pick<KanaMetadata, 'schema' | 'work_id' | 'source_hash' | 'paragraphs'>;
export function topParagraphs(w: PublicWork): KanaSource[] {
  const out: KanaSource[] = [];
  const add = (key: string, source: string) => { if (source.trim()) out.push({ index: out.length, key, source }); };
  const blocks = (prefix: string, bs: TextBlock[]) => bs.forEach((b, i) => {
    if (b.heading) add(`${prefix}/${i}/heading`, b.heading);
    b.paragraphs.forEach((p, j) => add(`${prefix}/${i}/${j}`, p));
  });
  if (w.book && (w.work.kind === 'mixed' || w.work.kind === 'nonfiction')) {
    const pages = w.book.pages;
    blocks('book/summary', pages.find(p => p.slug === 'summary')?.blocks ?? []);
    pages.filter(p => p.slug !== 'summary' && p.blocks.length).forEach((p, i) => {
      add(`book/${p.slug}/heading`, w.paper?p.label:`第${i + 1}章${p.label}`);
      blocks(`book/${p.slug}`, p.blocks);
    });
  }
  if (w.work.kind !== 'nonfiction') {
    const s = w.pages.synopsis;
    if (s) {
      blocks('synopsis/intro', s.intro);
      s.chapters.forEach((c, i) => {
        add(`synopsis/${i}/heading`, `第${i + 1}章${c.heading}`);
        blocks(`synopsis/${i}`, c.blocks);
      });
    }
    blocks('overview', w.pages.overview);
  }
  return out;
}
