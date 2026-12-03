import katex from 'katex';
import { esc, type Raw } from './html.ts';
import { extractMathSpans } from './math-spans.ts';

/** The only trusted math markup is produced by KaTeX (trust:false, HTML escaped on errors).
 * Surrounding prose always goes through the existing HTML escape boundary.
 * No Markdown/HTML interpretation and no browser-side renderer.
 */
export function mathText(text: string): Raw {
  let out = '', pos = 0;
  const prose = (s: string) => esc(s.replace(/\\\$/g, '$'));
  for (const m of extractMathSpans(text)) {
    out += prose(text.slice(pos, m.start));
    out += katex.renderToString(m.tex, { displayMode: m.display, throwOnError: false, trust: false, strict: 'ignore', maxExpand: 1000, output: 'htmlAndMathml' });
    pos = m.end;
  }
  return { __raw: out + prose(text.slice(pos)) };
}
