/** Shared Markdown/LaTeX boundary, also usable by the kana track (no KaTeX dependency).
 * Offsets are UTF-16, start inclusive/end exclusive, including delimiters.
 * Inline: no newline or edge whitespace; closing $ cannot precede a digit.
 * Pure currency amounts, escaped dollars (odd backslash count), code spans/fences,
 * and runs of 3+ dollars are literal. Display math may contain newlines.
 */
export interface MathSpan { start: number; end: number; contentStart: number; contentEnd: number; tex: string; display: boolean }
const escaped = (s: string, i: number): boolean => {
  let n = 0;
  while (i > 0 && s[--i] === '\\') n++;
  return n % 2 === 1;
};
export function extractMathSpans(s: string): MathSpan[] {
  const out: MathSpan[] = [];
  if (!s.includes('$')) return out;
  // CommonMark code fences (including unclosed fences) and backtick code spans.
  const code: { start: number; end: number }[] = [];
  const fences = /^( {0,3})(`{3,}|~{3,})[^\n]*(?:\n|$)/gm;
  let f: RegExpExecArray | null;
  while ((f = fences.exec(s))) {
    const marker = f[2]!;
    const close = new RegExp(`^ {0,3}${marker[0]}{${marker.length},}[ \\t]*(?:\\n|$)`, 'gm');
    close.lastIndex = fences.lastIndex;
    const c = close.exec(s);
    const end = c ? close.lastIndex : s.length;
    code.push({ start: f.index, end });
    fences.lastIndex = end;
  }
  for (let i = 0; i < s.length;) {
    const block = code.find(r => i >= r.start && i < r.end);
    if (block) { i = block.end; continue; }
    if (s[i] !== '`' || escaped(s, i)) { i++; continue; }
    let n = 1; while (s[i + n] === '`') n++;
    let end = i + n;
    for (;;) {
      end = s.indexOf('`'.repeat(n), end);
      if (end < 0) break;
      if (s[end - 1] !== '`' && s[end + n] !== '`') break;
      end += n;
    }
    if (end >= 0) { code.push({ start: i, end: end + n }); i = end + n; } else i += n;
  }
  code.sort((a, b) => a.start - b.start);
  let ci = 0;
  for (let i = 0; i < s.length;) {
    while (ci < code.length && code[ci]!.end <= i) ci++;
    if (code[ci] && code[ci]!.start <= i) { i = code[ci]!.end; continue; }
    if (s[i] !== '$' || escaped(s, i)) { i++; continue; }
    let n = 1; while (s[i + n] === '$') n++;
    if (n > 2) { i += n; continue; }
    const display = n === 2, start = i, contentStart = i + n;
    if (!display && (!s[contentStart] || /[\s、。！？,;:]/.test(s[contentStart]!))) { i += n; continue; }
    let j = contentStart;
    for (; j < s.length; j++) {
      if (code[ci] && j >= code[ci]!.start) break;
      if (!display && /[\r\n]/.test(s[j]!)) break;
      if (s[j] !== '$' || escaped(s, j)) continue;
      let count = 1; while (s[j + count] === '$') count++;
      if (count !== n) { j += count - 1; continue; }
      if (!display && (/\s/.test(s[j - 1]!) || /\d/.test(s[j + 1] ?? ''))) { i = j + n; break; }
      const tex = s.slice(contentStart, j);
      if (!tex.trim() || (!display && /^[\d,.]+$/.test(tex))) { i = j + n; break; }
      out.push({ start, end: j + n, contentStart, contentEnd: j, tex, display });
      i = j + n;
      break;
    }
    if (i === start) i += n;
  }
  return out;
}
/** Same-length mask: keeps original offsets; use a non-whitespace barrier for copy detection. */
export function maskMath(s: string, fill = ' '): string {
  let out = '', pos = 0;
  for (const m of extractMathSpans(s)) { out += s.slice(pos, m.start) + fill.repeat(m.end - m.start); pos = m.end; }
  return out + s.slice(pos);
}
/** Apply prose formatting without ever rewriting LaTeX, including punctuation and backslashes. */
export function mapOutsideMath(s: string, transform: (prose: string) => string): string {
  let out = '', pos = 0;
  for (const m of extractMathSpans(s)) { out += transform(s.slice(pos, m.start)) + s.slice(m.start, m.end); pos = m.end; }
  return out + transform(s.slice(pos));
}

/** Reject prose-only rewrites that change, remove or add authored formulas. */
export function sameMath(before: string, after: string): boolean {
  const signature = (s: string) => extractMathSpans(s).map(m => s.slice(m.start, m.end));
  return JSON.stringify(signature(before)) === JSON.stringify(signature(after));
}
