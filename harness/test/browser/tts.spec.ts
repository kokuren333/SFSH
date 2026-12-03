/**
 * Read-aloud (site/src/client/tts.ts) mechanical checks in headless Chromium. Headless Chrome has no usable voices,
 * so a fake speechSynthesis (installed before any page script) fires start/end on timers and offers one ja-JP voice.
 * Real voice output is checked by the owner on real devices (harness_contracts/TTS_STATE.md).
 *
 * Needs a site with a fiction top page (.synopsis) and, for the nonfiction case, a book top page (.book-reading
 * without .synopsis); cases whose page kind is absent are skipped (the fixture works have no synopsis).
 */
import { mathFixture, MATH_KANA } from './math-fixture.ts';
import type { Page } from '@playwright/test';
import { test, expect, manifest, url, pagesOfKind } from './lib.ts';

const ROOTS = '.book-reading, .synopsis, .overview';
const DETAIL_KINDS = ['relations', 'reverse-plot', 'matrix', 'themes', 'context', 'interpretations', 'quiz', 'sources', 'people', 'events'];

/**
 * Fake engine: one utterance at a time, start after 10 ms, end after window.__ttsDur ms; cancel → error events.
 * Faults by utterance text (window.__ttsFault = { [text]: { mode, times } }, each applied `times` times):
 *   hang    — starts, never ends; the engine stays speaking (Chrome network voices after ~15 s);
 *   nostart — taken from the queue but never starts or ends; the engine stays speaking;
 *   pending — stays at the head of the queue, nothing is spoken, `pending` stays true (iOS) until cancel().
 * window.__ttsSilent = true: the engine speaks (time passes, `speaking` is true) but fires no event at all, not even the
 * errors of cancel() (iOS Safari as seen on a real iPhone).
 * window.__ttsMuteAfter = n: events stop in the middle; utterance n still sends `start`, nothing comes after that.
 */
const FAKE = `(() => {
  const log = window.__tts = { spoken: [], maxOutstanding: 0, cancels: 0, history: [], historyAt: [], faults: [] };
  const fire = (u, name, ev) => {
    if (window.__ttsSilent || !u[name]) return;
    const m = window.__ttsMuteAfter; // utterance m still sends 'start'; from then on nothing (not even cancel errors)
    if (m && (u.__n === undefined || (name === 'onstart' ? u.__n > m : u.__n >= m))) return;
    u[name](ev);
  };
  const voices = ${'${VOICES}'};
  class U { constructor(t) { this.text = t; this.lang = ''; this.voice = null; this.rate = 1; this.pitch = 1; this.volume = 1; this.onstart = null; this.onend = null; this.onerror = null; } addEventListener() {} removeEventListener() {} }
  const synth = {
    q: [], cur: null, timer: 0, onvoiceschanged: null, ls: [],
    get speaking() { return !!this.cur; }, get pending() { return this.q.length > 0; }, paused: false,
    getVoices() { return voices.slice(); },
    addEventListener(t, f) { if (t === 'voiceschanged') this.ls.push(f); },
    removeEventListener(t, f) { this.ls = this.ls.filter(x => x !== f); },
    speak(u) { this.q.push(u); log.maxOutstanding = Math.max(log.maxOutstanding, this.q.length + (this.cur ? 1 : 0)); this.kick(); },
    fault(u) {
      if (u.__fault !== undefined) return u.__fault;
      const f = (window.__ttsFault || {})[u.text];
      u.__fault = f && f.times > 0 ? (f.times--, f.mode) : null;
      if (u.__fault) log.faults.push({ text: u.text, mode: u.__fault, at: Date.now() });
      return u.__fault;
    },
    kick() {
      if (this.cur || !this.q.length) return;
      if (this.fault(this.q[0]) === 'pending') return;
      const u = this.cur = this.q.shift();
      log.spoken.push({ text: u.text, rate: u.rate, lang: u.lang, voice: u.voice && u.voice.name, at: Date.now() });
      const n = u.__n = log.spoken.length;
      if (u.__fault === 'nostart') return;
      setTimeout(() => {
        if (this.cur !== u) return;
        fire(u, 'onstart', { type: 'start', utterance: u });
        if (u.__fault === 'hang') return;
        this.timer = setTimeout(() => {
          if (this.cur !== u) return;
          this.cur = null;
          // window.__ttsDropEnd = n: the first n utterances end without an 'end' event (Safari / Chrome lose some).
          if (n > (window.__ttsDropEnd || 0)) fire(u, 'onend', { type: 'end', utterance: u });
          this.kick();
        }, window.__ttsDur || 200);
      }, 10);
    },
    cancel() {
      log.cancels++;
      const all = (this.cur ? [this.cur] : []).concat(this.q);
      this.cur = null; this.q = []; clearTimeout(this.timer);
      all.forEach((u, i) => setTimeout(() => fire(u, 'onerror', { type: 'error', error: i === 0 ? 'interrupted' : 'canceled', utterance: u }), 0));
    },
    pause() {}, resume() {},
  };
  // Voices that arrive late (Chrome / Android load them asynchronously): replace the list and fire voiceschanged.
  window.__ttsSetVoices = (list) => { voices.splice(0, voices.length, ...list); synth.ls.forEach(f => f({ type: 'voiceschanged' })); synth.onvoiceschanged && synth.onvoiceschanged({ type: 'voiceschanged' }); };
  Object.defineProperty(window, 'speechSynthesis', { value: synth, configurable: true });
  Object.defineProperty(window, 'SpeechSynthesisUtterance', { value: U, configurable: true, writable: true });
  // Highlight history: the joined text of the .tts-current spans after every DOM change.
  new MutationObserver(() => {
    const t = [...document.querySelectorAll('.tts-current')].map(s => s.textContent).join('').replace(/\\s+/g, ' ').trim();
    if (t && log.history[log.history.length - 1] !== t) { log.history.push(t); log.historyAt.push(Date.now()); }
  }).observe(document, { subtree: true, childList: true });
})();`;
const fake = (voices = `[{ name: 'Fake 日本語', lang: 'ja-JP', localService: true, default: true, voiceURI: 'fake-ja' }]`) => FAKE.replace('${VOICES}', voices);

interface Log { spoken: { text: string; rate: number; lang: string; voice: string | null; at: number }[]; maxOutstanding: number; cancels: number; history: string[]; historyAt: number[]; faults: { text: string; mode: string; at: number }[] }
const log = (page: Page) => page.evaluate(() => (window as unknown as { __tts: Log }).__tts);
const spokenCount = (page: Page) => page.evaluate(() => (window as unknown as { __tts: Log }).__tts.spoken.length);
const setDur = (page: Page, ms: number) => page.evaluate(ms => { (window as unknown as { __ttsDur: number }).__ttsDur = ms; }, ms);
const rootsHtml = (page: Page) => page.evaluate(sel => [...document.querySelectorAll(sel)].map(r => r.innerHTML), ROOTS);
const collapse = (s: string) => s.replace(/\s+/g, ' ').trim();
/** Grade / score / mark text of the epistemic lines: never part of any utterance (only the category name is read). */
const GRADE_TEXT = /根拠の信頼度|根拠要素の信頼度|信頼度: |· 信頼度|[■●▲◆·]/;

/**
 * Every visible section label in the read roots, from the page DOM: the category name (data-tts-say through the
 * module's own labelUtterance) and the first sentence of the section it labels (its parent element).
 */
const labelPairs = (page: Page) => page.evaluate(async (sel) => {
  const m = await import(new URL('assets/client/tts.js', new URL(document.querySelector('meta[name="sfsh-root"]')!.getAttribute('content')!, location.href)).href);
  const out: { label: string; first: string }[] = [];
  for (const a of document.querySelectorAll(`:is(${sel}) [data-tts-say]`)) {
    const scope = a.parentElement!;
    if (scope.closest('details:not([open])')) continue;
    const first = scope.querySelector('h2, h3, h4, p:not([data-tts-say]):not(.spoiler-label):not(.synopsis-warning)')!;
    out.push({ label: m.labelUtterance(a.getAttribute('data-tts-say')!), first: m.splitSentences(first.textContent!)[0] });
  }
  return out;
}, ROOTS);
/** Each label is spoken as its own utterance immediately before its section's first sentence, in page order. */
function expectLabelsBeforeSections(spoken: string[], pairs: { label: string; first: string }[]): void {
  let at = 0;
  for (const p of pairs) {
    let i = at;
    while (i < spoken.length - 1 && !(spoken[i] === p.label && spoken[i + 1] === collapse(p.first))) i++;
    expect(i < spoken.length - 1, `label 「${p.label}」 not spoken right before 「${p.first.slice(0, 30)}」 (after utterance ${at})`).toBe(true);
    at = i + 2;
  }
}

/** First work top page whose DOM matches `has` and not `not`. */
async function findTop(page: Page, has: string, not?: string): Promise<string | null> {
  for (const p of pagesOfKind('work')) {
    await page.goto(url(p.path));
    if (await page.locator(has).count() && !(not && await page.locator(not).count())) return p.path;
  }
  return null;
}

test('TTS: controls on every work top page, none on detail pages; progressive enhancement without JS', async ({ page, browser }) => {
  await page.addInitScript(fake());
  const tops = manifest().pages.filter(p => p.kind === 'work');
  expect(tops.length).toBeGreaterThan(0);
  for (const p of tops) {
    await page.goto(url(p.path));
    const bar = page.locator('.tts-host .tts-bar');
    await expect(bar, p.path).toHaveCount(1);
    await expect(bar.locator('button.tts-play'), p.path).toBeEnabled();
    await expect(bar.locator('button.tts-pause'), p.path).toBeDisabled();
    await expect(bar.locator('button.tts-stop'), p.path).toBeDisabled();
    await expect(bar.locator('select.tts-rate__select option'), p.path).toHaveText(['1.0倍', '1.25倍', '1.5倍', '2.0倍']);
    await expect(bar, p.path).toHaveAttribute('role', 'group');
    await expect(bar.locator('.tts-status'), p.path).toHaveAttribute('aria-live', 'polite');
  }
  for (const kind of DETAIL_KINDS) for (const p of pagesOfKind(kind).slice(0, 2)) {
    await page.goto(url(p.path));
    await expect(page.locator('.tts-host, .tts-bar'), p.path).toHaveCount(0);
  }
  for (const kind of ['top', 'index', 'search', 'about']) for (const p of pagesOfKind(kind).slice(0, 1)) {
    await page.goto(url(p.path));
    await expect(page.locator('.tts-host, .tts-bar'), p.path).toHaveCount(0);
  }
  const ctx = await browser.newContext({ javaScriptEnabled: false });
  const nojs = await ctx.newPage();
  await nojs.goto(url(tops[0]!.path));
  await expect(nojs.locator('.tts-host')).toHaveCount(1);
  await expect(nojs.locator('.tts-bar')).toHaveCount(0);
  expect((await nojs.locator('.tts-host').boundingBox())?.height ?? 0).toBe(0);
  await ctx.close();
});

test('TTS fiction: sentences come from the DOM, highlight moves 1→2→3, queue <= 5, stop restores the DOM', async ({ page }) => {
  await page.addInitScript(fake());
  const path = await findTop(page, '.synopsis');
  test.skip(!path, 'no fiction top page with a synopsis in this build');
  await page.goto(url(path!));
  await setDur(page, 250);
  const before = await rootsHtml(page);
  // Expected first sentences, from the page DOM and the module's own splitter (same file the page runs).
  const expected = await page.evaluate(async () => {
    const m = await import(new URL('assets/client/tts.js', new URL(document.querySelector('meta[name="sfsh-root"]')!.getAttribute('content')!, location.href)).href);
    const syn = document.querySelector('.synopsis')!;
    const warn = syn.querySelector('.synopsis-warning')!.cloneNode(true) as Element;
    warn.querySelectorAll('a').forEach(a => a.remove());
    const firstPara = syn.querySelector('.synopsis-intro p, .synopsis-chapter p')!;
    // The synopsis' epistemic line (at its end on the page) is announced first, by category name only.
    const label = m.labelUtterance(syn.querySelector(':scope > [data-tts-say]')!.getAttribute('data-tts-say')!);
    return [label, syn.querySelector('h2')!.textContent!, ...m.splitSentences(warn.textContent!), ...m.splitSentences(firstPara.textContent!)] as string[];
  });
  expect(expected.length).toBeGreaterThanOrEqual(4);
  expect(expected[0]).toMatch(/^(?:確定設定|一般的解釈|考察|独自分析)(?:、(?:確定設定|一般的解釈|考察|独自分析))*$/);
  await page.locator('.tts-play').click();
  await expect(page.locator('.tts-pause')).toBeEnabled();
  await expect(page.locator('.tts-host')).toHaveAttribute('data-tts-state', 'playing');
  await expect.poll(() => spokenCount(page), { timeout: 15_000 }).toBeGreaterThanOrEqual(expected.length + 1);
  const l1 = await log(page);
  expect(l1.spoken.slice(0, expected.length).map(s => s.text)).toEqual(expected.map(collapse));
  expect(l1.spoken[0]!.lang).toBe('ja-JP');
  expect(l1.spoken[0]!.voice).toBe('Fake 日本語');
  expect(l1.history.slice(0, 3)).toEqual(expected.slice(1, 4).map(collapse)); // the label utterance is not highlighted
  // Speed up and let the rolling queue run for a while.
  await setDur(page, 20);
  await expect.poll(() => spokenCount(page), { timeout: 15_000 }).toBeGreaterThanOrEqual(40);
  const l2 = await log(page);
  expect(l2.maxOutstanding).toBeLessThanOrEqual(5);
  expect(l2.maxOutstanding).toBeGreaterThanOrEqual(2);
  for (const s of l2.spoken) expect(s.text).not.toMatch(/根拠要素の信頼度|あらすじを飛ばす|目次（全|結末に触れる内容|中盤のネタバレ/);
  for (const s of l2.spoken) expect(s.text).not.toMatch(GRADE_TEXT);
  await expect(page.locator('.tts-current').first()).toBeVisible();
  await page.locator('.tts-stop').click();
  await expect(page.locator('.tts-current')).toHaveCount(0);
  expect(await rootsHtml(page)).toEqual(before);
  await expect(page.locator('.tts-host')).toHaveAttribute('data-tts-state', 'idle');
  await expect(page.locator('.tts-status')).toHaveText('読み上げを停止しました。');
  await expect(page.locator('.tts-play')).toBeEnabled();
  await expect(page.locator('.tts-stop')).toBeDisabled();
  // A cancel never refills the queue: nothing more is spoken after stop.
  const n = await spokenCount(page);
  await page.waitForTimeout(400);
  expect(await spokenCount(page)).toBe(n);
});

test('TTS: pause keeps the sentence and resume restarts it; a speed change re-queues from the current sentence', async ({ page }) => {
  await page.addInitScript(fake());
  const path = await findTop(page, '.synopsis') ?? await findTop(page, '.book-reading');
  test.skip(!path, 'no readable top page in this build');
  await page.goto(url(path!));
  await setDur(page, 300);
  await page.locator('.tts-play').click();
  await expect.poll(() => spokenCount(page)).toBeGreaterThanOrEqual(3);
  await page.locator('.tts-pause').click();
  await setDur(page, 4000); // long utterances from here: no sentence ends while we look at the highlight
  await expect(page.locator('.tts-host')).toHaveAttribute('data-tts-state', 'paused');
  await expect(page.locator('.tts-play')).toHaveAccessibleName('読み上げを再開');
  await expect(page.locator('.tts-play')).toBeFocused(); // focus moved off the disabled pause button
  const current = collapse((await page.locator('.tts-current').allTextContents()).join(''));
  expect(current.length).toBeGreaterThan(0);
  const n = await spokenCount(page);
  await page.waitForTimeout(500);
  expect(await spokenCount(page)).toBe(n); // paused = cancelled, nothing refilled
  await page.locator('.tts-play').click();
  await expect.poll(() => spokenCount(page)).toBeGreaterThan(n);
  expect((await log(page)).spoken[n]!.text).toBe(current);
  // Speed: the current sentence is spoken again at the new rate, and the following ones keep it.
  const m = await spokenCount(page);
  const now = collapse((await page.locator('.tts-current').allTextContents()).join(''));
  await page.locator('.tts-rate__select').selectOption('1.5');
  await setDur(page, 100);
  await expect.poll(() => spokenCount(page), { timeout: 15_000 }).toBeGreaterThan(m + 1);
  const after = (await log(page)).spoken.slice(m);
  expect(after[0]!.text).toBe(now);
  for (const s of after) expect(s.rate).toBe(1.5);
  await page.locator('.tts-stop').click();
});

test('TTS: manual scrolling suspends following and shows the follow button', async ({ page }) => {
  await page.addInitScript(fake());
  const path = await findTop(page, '.synopsis') ?? await findTop(page, '.book-reading');
  test.skip(!path, 'no readable top page in this build');
  await page.goto(url(path!));
  await setDur(page, 400);
  await page.locator('.tts-play').click();
  await expect.poll(() => spokenCount(page)).toBeGreaterThanOrEqual(1);
  await expect(page.locator('.tts-follow')).toBeHidden();
  await page.mouse.move(400, 400);
  await page.mouse.wheel(0, 600);
  await expect(page.locator('.tts-follow')).toBeVisible();
  await page.locator('.tts-follow').click();
  await expect(page.locator('.tts-follow')).toBeHidden();
  await expect(page.locator('.tts-current').first()).toBeInViewport();
  await page.locator('.tts-stop').click();
});

test('TTS nonfiction: reads 要旨 and chapters, skips the stance/grade lines; reading to the end restores the DOM', async ({ page }) => {
  await page.addInitScript(fake());
  const path = await findTop(page, '.book-reading', '.synopsis');
  test.skip(!path, 'no nonfiction top page in this build');
  await page.goto(url(path!));
  await setDur(page, 1);
  const before = await rootsHtml(page);
  const heading = collapse(await page.locator('.book-reading > h2').innerText());
  const introHeading = collapse(await page.locator('.book-reading .book-intro > h3').innerText());
  await page.locator('.tts-play').click();
  await expect(page.locator('.tts-status')).toHaveText('最後まで読み上げました。', { timeout: 60_000 });
  const l = await log(page);
  expect(l.spoken[0]!.text).toBe(heading);
  expect(l.spoken[1]!.text).toBe(introHeading); // the stance explanation (.book-reading > p) is skipped
  for (const s of l.spoken) expect(s.text).not.toMatch(/根拠の信頼度|著者の主張 ·|出典で確認した事実 ·|ハーネスの解釈 ·|目次（全/);
  for (const s of l.spoken) expect(s.text).not.toMatch(GRADE_TEXT);
  // Every section announces its category (著者の主張 / 出典で確認した事実 / ハーネスの解釈) right before its heading.
  const pairs = await labelPairs(page);
  expect(pairs.length).toBe(await page.locator('.book-reading section.text-block').count());
  for (const p of pairs) expect(p.label).toMatch(/^(?:著者の主張|出典で確認した事実|ハーネスの解釈)$/);
  expect(l.spoken[2]!.text).toBe(pairs[0]!.label);
  expectLabelsBeforeSections(l.spoken.map(s => s.text), pairs);
  expect(new Set(pairs.map(p => p.label)).size).toBeGreaterThanOrEqual(2); // the category switch is audible
  expect(l.maxOutstanding).toBeLessThanOrEqual(5);
  await expect(page.locator('.tts-current')).toHaveCount(0);
  expect(await rootsHtml(page)).toEqual(before);
});

test('TTS fiction: folded spoilers are not read unless opened; visible prose after the synopsis is', async ({ page }) => {
  await page.addInitScript(fake());
  const path = await findTop(page, '.overview details.spoiler');
  test.skip(!path, 'no fiction top page with a folded spoiler in this build');
  await page.goto(url(path!));
  await setDur(page, 1);
  const foldedText = await page.evaluate(() => [...document.querySelectorAll('.overview details.spoiler:not([open]) section p')].map(p => p.textContent!.replace(/\s+/g, ' ').trim()));
  expect(foldedText.length).toBeGreaterThan(0);
  const visible = await page.evaluate(() => [...document.querySelectorAll('.overview > section p:not(.spoiler-label)')].map(p => p.textContent!.replace(/\s+/g, ' ').trim()));
  await page.locator('.tts-play').click();
  await expect(page.locator('.tts-status')).toHaveText('最後まで読み上げました。', { timeout: 60_000 });
  const spokenList = (await log(page)).spoken.map(s => s.text);
  const spoken = spokenList.join('');
  for (const s of spokenList) expect(s).not.toMatch(GRADE_TEXT);
  // Synopsis → overview: the overview's own category (独自分析) is announced at each visible section's start.
  const pairs = await labelPairs(page);
  const overviewPairs = await page.evaluate(() => document.querySelectorAll('.overview [data-tts-say]').length);
  expect(overviewPairs).toBeGreaterThan(0);
  expect(spokenList[0]).toBe(pairs[0]!.label); // the synopsis label comes first
  expectLabelsBeforeSections(spokenList, pairs);
  for (const t of foldedText) expect(spoken.includes(t.slice(0, 20)), `folded text was read: ${t.slice(0, 20)}`).toBe(false);
  for (const t of visible) expect(spoken.includes(t.slice(0, 20)), `visible text missing: ${t.slice(0, 20)}`).toBe(true);
  // Opened by the reader → read.
  await page.locator('.overview details.spoiler > summary').first().click();
  const opened = await page.evaluate(() => document.querySelector('.overview details.spoiler[open] section p')!.textContent!.replace(/\s+/g, ' ').trim());
  await page.locator('.tts-play').click();
  await expect(page.locator('.tts-status')).toHaveText('最後まで読み上げました。', { timeout: 60_000 });
  expect((await log(page)).spoken.map(s => s.text).join('').includes(opened.slice(0, 20))).toBe(true);
});

test('TTS: without speechSynthesis the buttons are disabled and the reason is shown', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'speechSynthesis', { value: undefined, configurable: true });
    Object.defineProperty(window, 'SpeechSynthesisUtterance', { value: undefined, configurable: true });
  });
  await page.goto(url(manifest().pages.find(p => p.kind === 'work')!.path));
  await expect(page.locator('.tts-host')).toHaveAttribute('data-tts-state', 'unavailable');
  for (const b of ['.tts-play', '.tts-pause', '.tts-stop', '.tts-rate__select']) await expect(page.locator(b)).toBeDisabled();
  await expect(page.locator('.tts-status')).toContainText('対応していない');
});

test('TTS: with no voice at all the buttons are disabled after the wait; voices without Japanese play with a note', async ({ page, context }) => {
  await page.addInitScript(fake('[]'));
  await page.goto(url(manifest().pages.find(p => p.kind === 'work')!.path));
  await expect(page.locator('.tts-status')).toHaveText('音声を準備しています。');
  await expect(page.locator('.tts-host')).toHaveAttribute('data-tts-state', 'unavailable', { timeout: 8_000 });
  await expect(page.locator('.tts-play')).toBeDisabled();
  await expect(page.locator('.tts-status')).toContainText('音声が見つからない');
  const p2 = await context.newPage();
  await p2.addInitScript(fake(`[{ name: 'Fake English', lang: 'en-US', localService: true, default: true, voiceURI: 'fake-en' }]`));
  await p2.goto(url(manifest().pages.find(p => p.kind === 'work')!.path));
  await expect(p2.locator('.tts-status')).toContainText('日本語の音声が見つからない');
  await expect(p2.locator('.tts-play')).toBeEnabled();
  await p2.locator('.tts-play').click();
  await expect.poll(() => spokenCount(p2)).toBeGreaterThanOrEqual(1);
  const first = (await log(p2)).spoken[0]!;
  expect(first.lang).toBe('ja-JP');
  expect(first.voice).toBeNull();
  await p2.locator('.tts-stop').click();
});

test('TTS: stop keeps the reader where they are (moving focus back to 読み上げる does not scroll the page)', async ({ page }) => {
  await page.addInitScript(fake());
  const path = await findTop(page, '.synopsis') ?? await findTop(page, '.book-reading');
  test.skip(!path, 'no readable top page in this build');
  await page.goto(url(path!));
  await setDur(page, 4000);
  await page.locator('.tts-play').click();
  await expect.poll(() => spokenCount(page)).toBeGreaterThanOrEqual(1);
  await page.waitForTimeout(1500); // let the initial follow scroll settle
  await page.mouse.move(400, 400);
  for (let k = 0; k < 5; k++) await page.mouse.wheel(0, 600); // the reader scrolls down; the bar sticks to the top
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(1500);
  let y = -1; // wait until the smooth wheel scroll has settled
  await expect.poll(async () => { const prev = y; await page.waitForTimeout(200); y = await page.evaluate(() => window.scrollY); return y === prev; }).toBe(true);
  await page.locator('.tts-stop').click(); // focus is on 停止, which becomes disabled → focus goes to 読み上げる (far above)
  await expect(page.locator('.tts-host')).toHaveAttribute('data-tts-state', 'idle');
  await expect(page.locator('.tts-play')).toBeFocused();
  await page.waitForTimeout(300);
  expect(Math.abs(await page.evaluate(() => window.scrollY) - y)).toBeLessThan(50);
});

test('TTS: voices that arrive after the wait re-enable the controls', async ({ page }) => {
  await page.addInitScript(fake('[]'));
  await page.goto(url(manifest().pages.find(p => p.kind === 'work')!.path));
  await expect(page.locator('.tts-host')).toHaveAttribute('data-tts-state', 'unavailable', { timeout: 8_000 });
  await page.evaluate(() => (window as unknown as { __ttsSetVoices: (l: unknown[]) => void }).__ttsSetVoices([{ name: 'Fake 日本語', lang: 'ja-JP', localService: true, default: true, voiceURI: 'fake-ja' }]));
  await expect(page.locator('.tts-host')).toHaveAttribute('data-tts-state', 'idle');
  await expect(page.locator('.tts-play')).toBeEnabled();
  await expect(page.locator('.tts-status')).toHaveText('');
  await page.locator('.tts-play').click();
  await expect.poll(() => spokenCount(page)).toBeGreaterThanOrEqual(1);
  expect((await log(page)).spoken[0]!.voice).toBe('Fake 日本語');
  await page.locator('.tts-stop').click();
});

test('TTS: utterances whose end event is lost do not clog the look-ahead queue (reading continues to the end)', async ({ page }) => {
  await page.addInitScript(fake());
  const path = await findTop(page, '.book-reading', '.synopsis') ?? await findTop(page, '.synopsis');
  test.skip(!path, 'no readable top page in this build');
  await page.goto(url(path!));
  await setDur(page, 1);
  await page.evaluate(() => { (window as unknown as { __ttsDropEnd: number }).__ttsDropEnd = 8; }); // more than the queue (5)
  const before = await rootsHtml(page);
  await page.locator('.tts-play').click();
  await expect(page.locator('.tts-status')).toHaveText('最後まで読み上げました。', { timeout: 60_000 });
  expect((await spokenCount(page))).toBeGreaterThan(12);
  expect(await rootsHtml(page)).toEqual(before);
});

// ---- Watchdogs and lost events, on a reader of our own: short sentences in a fresh container on a work top page
// (every build has one, the fixtures too), mounted with the module's own `mount`. Short sentences keep the
// per-utterance watchdog (expectedMs: max(4 s, chars / (6 × rate) × 2.5 + 3 s)) at about 6–7 s; no test-only knob.

const SENTS = ['一つ目の文です。', '二つ目の文です。', '三つ目の文です。', '四つ目の文です。', '五つ目の文です。', '六つ目の文です。'];
const INTERRUPTED = '読み上げが中断されました。「再開」を押すと続きから読み上げます。';
const STALLED = '音声が再生されませんでした。端末の音量や音声の設定を確かめてください。';
const FINISHED = '最後まで読み上げました。';

async function ownReader(page: Page, html = `<p>${SENTS.slice(0, 3).join('')}</p><p>${SENTS.slice(3).join('')}</p>`) {
  await page.goto(url(manifest().pages.find(p => p.kind === 'work')!.path));
  await page.evaluate(async (inner) => {
    const box = document.createElement('section');
    box.id = 'tts-t';
    box.innerHTML = `<div id="tts-t-host"></div><div id="tts-t-root">${inner}</div>`;
    (document.querySelector('main') ?? document.body).prepend(box);
    const m = await import((document.querySelector('script[src$="client/tts.js"]') as HTMLScriptElement).src);
    m.mount({ root: '#tts-t-root', controls: '#tts-t-host' });
  }, html);
  return page.locator('#tts-t-host');
}
const ownHtml = (page: Page) => page.locator('#tts-t-root').innerHTML();
const setFault = (page: Page, faults: Record<string, { mode: 'hang' | 'nostart' | 'pending'; times: number }>) =>
  page.evaluate(f => { (window as unknown as { __ttsFault: unknown }).__ttsFault = f; }, faults);
const expectedMsOf = (page: Page, text: string, rate = 1) => page.evaluate(async ([t, r]) => {
  const m = await import((document.querySelector('script[src$="client/tts.js"]') as HTMLScriptElement).src);
  return m.expectedMs(t, r) as number;
}, [text, rate] as const);

test('TTS watchdog: an utterance that starts but never ends is given up after expectedMs; reading continues with the next', async ({ page }) => {
  await page.addInitScript(fake());
  const host = await ownReader(page);
  await setDur(page, 200);
  await setFault(page, { [SENTS[1]!]: { mode: 'hang', times: 1 } });
  const before = await ownHtml(page);
  const limit = await expectedMsOf(page, SENTS[1]!);
  await host.locator('.tts-play').click();
  await expect.poll(() => spokenCount(page)).toBe(2);
  await page.waitForTimeout(limit / 2);
  await expect(host).toHaveAttribute('data-tts-state', 'playing'); // still waiting on the hung utterance, not paused
  await expect(page.locator('#tts-t-root .tts-current')).toHaveText(SENTS[1]!);
  await expect(host.locator('.tts-status')).toHaveText(FINISHED, { timeout: limit + 10_000 });
  const l = await log(page);
  expect(l.spoken.map(s => s.text)).toEqual(SENTS); // the hung one is not repeated, nothing is skipped or doubled
  const waited = l.spoken[2]!.at - l.spoken[1]!.at;
  expect(waited).toBeGreaterThanOrEqual(limit - 50);
  expect(waited).toBeLessThan(limit + 1500);
  expect(await ownHtml(page)).toBe(before);
});

test('TTS watchdog: when the end of the last utterance is lost, the player returns to idle and the DOM is restored', async ({ page }) => {
  await page.addInitScript(fake());
  const host = await ownReader(page);
  await setDur(page, 100);
  const last = SENTS[SENTS.length - 1]!;
  await setFault(page, { [last]: { mode: 'hang', times: 1 } });
  const before = await ownHtml(page);
  const limit = await expectedMsOf(page, last);
  await host.locator('.tts-play').click();
  await expect.poll(() => spokenCount(page)).toBe(SENTS.length);
  await expect(page.locator('#tts-t-root .tts-current')).toHaveText(last);
  await expect(host).toHaveAttribute('data-tts-state', 'playing');
  await expect(host.locator('.tts-status')).toHaveText(FINISHED, { timeout: limit + 10_000 });
  await expect(host).toHaveAttribute('data-tts-state', 'idle');
  await expect(host.locator('.tts-play')).toBeEnabled();
  await expect(page.locator('#tts-t-root .tts-current')).toHaveCount(0);
  expect(await ownHtml(page)).toBe(before);
  expect(await spokenCount(page)).toBe(SENTS.length);
});

test('TTS: an external speechSynthesis.cancel() mid-play pauses at the current sentence; 再開 continues there to the end', async ({ page }) => {
  await page.addInitScript(fake());
  const host = await ownReader(page);
  await setDur(page, 1500);
  const before = await ownHtml(page);
  await host.locator('.tts-play').click();
  await expect(page.locator('#tts-t-root .tts-current')).toHaveText(SENTS[0]!);
  await expect(page.locator('#tts-t-root .tts-current')).toHaveText(SENTS[1]!, { timeout: 5_000 });
  await page.evaluate(() => window.speechSynthesis.cancel()); // another script / the OS stops speech
  await expect(host).toHaveAttribute('data-tts-state', 'paused');
  await expect(host.locator('.tts-status')).toHaveText(INTERRUPTED);
  await expect(page.locator('#tts-t-root .tts-current')).toHaveText(SENTS[1]!); // the highlight stays on the interrupted sentence
  const n = await spokenCount(page);
  await page.waitForTimeout(800);
  expect(await spokenCount(page)).toBe(n); // no hang in "playing", no refill while paused
  await setDur(page, 50);
  await host.locator('.tts-play').click();
  await expect(host.locator('.tts-status')).toHaveText(FINISHED, { timeout: 10_000 });
  expect((await log(page)).spoken.slice(n).map(s => s.text)).toEqual(SENTS.slice(1));
  expect(await ownHtml(page)).toBe(before);
});

test('TTS watchdog: an utterance that never starts is spoken once more, and skipped when it fails again', async ({ page }) => {
  await page.addInitScript(fake());
  const host = await ownReader(page);
  await setDur(page, 100);
  const before = await ownHtml(page);
  const limit = await expectedMsOf(page, SENTS[2]!);
  // Once: retried, then heard.
  await setFault(page, { [SENTS[2]!]: { mode: 'nostart', times: 1 } });
  await host.locator('.tts-play').click();
  await expect(host.locator('.tts-status')).toHaveText(FINISHED, { timeout: limit + 10_000 });
  let l = await log(page);
  expect(l.spoken.map(s => s.text)).toEqual([SENTS[0], SENTS[1], SENTS[2], SENTS[2], ...SENTS.slice(3)]);
  expect(l.faults.length).toBe(1);
  expect(l.spoken[3]!.at - l.spoken[2]!.at).toBeGreaterThanOrEqual(limit - 50);
  expect(await ownHtml(page)).toBe(before);
  // Twice: retried once, then skipped; reading goes on to the end.
  const n = l.spoken.length;
  await setFault(page, { [SENTS[2]!]: { mode: 'nostart', times: 2 } });
  await host.locator('.tts-play').click();
  await expect(host).toHaveAttribute('data-tts-state', 'playing');
  await expect(host.locator('.tts-status')).toHaveText(FINISHED, { timeout: 2 * limit + 10_000 });
  l = await log(page);
  expect(l.spoken.slice(n).map(s => s.text)).toEqual([SENTS[0], SENTS[1], SENTS[2], SENTS[2], ...SENTS.slice(3)]);
  expect(l.faults.length).toBe(3);
  expect(l.spoken[n + 4]!.at - l.spoken[n + 3]!.at).toBeGreaterThanOrEqual(limit - 50);
  expect(await ownHtml(page)).toBe(before);
});

test('TTS: a first utterance stuck in pending (iOS) is retried after 2.5 s; stuck again, reading pauses with a hint', async ({ page }) => {
  await page.addInitScript(fake());
  const host = await ownReader(page);
  await setDur(page, 50);
  await setFault(page, { [SENTS[0]!]: { mode: 'pending', times: 1 } });
  const t0 = await page.evaluate(() => Date.now());
  await host.locator('.tts-play').click();
  await expect(host.locator('.tts-status')).toHaveText(FINISHED, { timeout: 10_000 });
  let l = await log(page);
  expect(l.spoken.map(s => s.text)).toEqual(SENTS);
  expect(l.spoken[0]!.at - t0).toBeGreaterThanOrEqual(2400); // nothing was spoken before the retry
  // Stuck twice: after the retry the engine still says nothing → paused at the first sentence with the hint.
  await setFault(page, { [SENTS[0]!]: { mode: 'pending', times: 2 } });
  await host.locator('.tts-play').click();
  await expect(host).toHaveAttribute('data-tts-state', 'paused', { timeout: 8_000 });
  await expect(host.locator('.tts-status')).toHaveText(STALLED);
  l = await log(page);
  expect(l.spoken.length).toBe(SENTS.length);
  expect(await page.evaluate(() => window.speechSynthesis.pending)).toBe(false); // the stuck queue was cancelled
  await host.locator('.tts-play').click(); // 再開: the engine works again
  await expect(host.locator('.tts-status')).toHaveText(FINISHED, { timeout: 10_000 });
  expect((await log(page)).spoken.slice(SENTS.length).map(s => s.text)).toEqual(SENTS);
});

test('TTS: blocks and pieces with nothing to pronounce (「」, ……, 。。。) are neither spoken nor highlighted', async ({ page }) => {
  await page.addInitScript(fake());
  const host = await ownReader(page, '<p>「」</p><p>一つ目の文です。……</p><p>……</p><p>。。。二つ目の<em>文</em>です。</p><p>！？</p><p>「」</p>');
  await setDur(page, 100);
  const before = await ownHtml(page);
  await host.locator('.tts-play').click();
  await expect(host.locator('.tts-status')).toHaveText(FINISHED, { timeout: 10_000 });
  const l = await log(page);
  expect(l.spoken.map(s => s.text)).toEqual(['一つ目の文です。……', '。。。二つ目の文です。']);
  expect(l.history).toEqual(['一つ目の文です。……', '。。。二つ目の文です。']);
  expect(await ownHtml(page)).toBe(before);
});

// ---- Engines without events (iOS Safari: speech is heard, but neither `start` nor `end` arrives) and the highlight
// clock (speakMs: chars / 7 s + 0.3 s at rate 1, so 586 ms for the 2-character sentences below; the first one + 0.7 s).

const SHORT = ['あ。', 'い。', 'う。', 'え。', 'お。', 'か。', 'き。', 'く。'];
const LABEL = '確定設定';
/** A section that starts with a label, like the synopsis and the prose sections of a work top page. */
const LABELLED = `<section><p>${SHORT.slice(0, 4).join('')}</p><p>${SHORT.slice(4).join('')}</p><p data-tts-say="${LABEL}">■ ${LABEL} · 根拠要素の信頼度: A</p></section>`;
const setSilent = (page: Page) => page.evaluate(() => { (window as unknown as { __ttsSilent: boolean }).__ttsSilent = true; });

test('TTS without engine events: the first body sentence is highlighted at once, the clock moves it on to the end without repeats', async ({ page }) => {
  await page.addInitScript(fake());
  const host = await ownReader(page, LABELLED);
  await setSilent(page);
  await setDur(page, 650); // the voice is a little slower than the clock
  const before = await ownHtml(page);
  const t0 = await page.evaluate(() => Date.now());
  await host.locator('.tts-play').click();
  // The label is being spoken; the sentence it introduces is highlighted right away, with a visible background.
  await expect(page.locator('#tts-t-root .tts-current')).toHaveText(SHORT[0]!);
  expect((await log(page)).historyAt[0]! - t0).toBeLessThan(400);
  expect((await log(page)).spoken[0]!.text).toBe(LABEL);
  const bg = await page.locator('#tts-t-root .tts-current').first().evaluate(e => getComputedStyle(e).backgroundColor);
  expect(bg).not.toMatch(/^(?:transparent|rgba\(0, 0, 0, 0\))$/);
  await expect(host.locator('.tts-status')).toHaveText(FINISHED, { timeout: 20_000 }); // never paused as stalled
  let l = await log(page);
  expect(l.history).toEqual(SHORT); // one step per sentence: no repeat, no skip, never backwards
  // The only repeat allowed is the single first-start retry at 2.5 s (Chrome safety: it cannot tell a silent engine
  // from one that speaks without events). Every sentence is spoken, in order.
  await expect.poll(async () => (await log(page)).spoken.at(-1)?.text, { timeout: 5_000 }).toBe(SHORT.at(-1)); // finish does not cut the engine off
  l = await log(page);
  expect(l.cancels).toBe(2); // play + that one retry; the clock never cancels
  const texts = l.spoken.map(s => s.text).filter((t, i, a) => t !== a[i - 1]);
  let k = 0; for (const t of texts) if (t === SHORT[k]) k++;
  expect(k).toBe(SHORT.length);
  expect(await ownHtml(page)).toBe(before);
  // The next session knows the engine is quiet: no retry, so nothing is spoken twice.
  const n = l.spoken.length, c = l.cancels, h = l.history.length;
  await host.locator('.tts-play').click();
  await expect(page.locator('#tts-t-root .tts-current')).toHaveText(SHORT[0]!);
  await expect(host.locator('.tts-status')).toHaveText(FINISHED, { timeout: 20_000 });
  await expect.poll(async () => (await log(page)).spoken.length, { timeout: 5_000 }).toBe(n + 1 + SHORT.length);
  await page.waitForTimeout(800);
  l = await log(page);
  expect(l.spoken.slice(n).map(s => s.text)).toEqual([LABEL, ...SHORT]);
  expect(l.cancels).toBe(c + 1); // only the cancel at play
  expect(l.history.slice(h)).toEqual(SHORT);
  expect(await ownHtml(page)).toBe(before);
});

test('TTS with engine events slower than the clock: events move the highlight, one step per sentence, never ahead of the voice', async ({ page }) => {
  await page.addInitScript(fake());
  const host = await ownReader(page, LABELLED);
  await setDur(page, 900); // each utterance takes longer than speakMs (586 ms)
  const before = await ownHtml(page);
  await host.locator('.tts-play').click();
  await expect(page.locator('#tts-t-root .tts-current')).toHaveText(SHORT[0]!); // during the label already
  await expect(host.locator('.tts-status')).toHaveText(FINISHED, { timeout: 20_000 });
  const l = await log(page);
  expect(l.spoken.map(s => s.text)).toEqual([LABEL, ...SHORT]);
  expect(l.history).toEqual(SHORT);
  // SHORT[k] is utterance k + 1: its highlight never comes before that utterance was taken up by the engine.
  for (let k = 1; k < SHORT.length; k++) expect(l.historyAt[k]!, SHORT[k]).toBeGreaterThanOrEqual(l.spoken[k + 1]!.at - 20);
  expect(l.cancels).toBe(2); // play and finish only: no watchdog retry
  expect(await ownHtml(page)).toBe(before);
});

test('TTS without engine events: pause keeps the highlight and freezes the clock; stop removes it and nothing moves afterwards', async ({ page }) => {
  await page.addInitScript(fake());
  const host = await ownReader(page, LABELLED);
  await setSilent(page);
  await setDur(page, 650);
  const before = await ownHtml(page);
  await host.locator('.tts-play').click();
  await expect.poll(async () => (await log(page)).history.length).toBeGreaterThanOrEqual(3);
  await host.locator('.tts-pause').click();
  await expect(host).toHaveAttribute('data-tts-state', 'paused');
  const current = collapse((await page.locator('#tts-t-root .tts-current').allTextContents()).join(''));
  const l1 = await log(page);
  expect(current).toBe(l1.history.at(-1));
  await page.waitForTimeout(2000); // more than three clock steps
  const l2 = await log(page);
  expect(l2.history).toEqual(l1.history);
  expect(l2.spoken.length).toBe(l1.spoken.length);
  await expect(page.locator('#tts-t-root .tts-current')).toHaveText(current);
  await host.locator('.tts-play').click(); // 再開: the paused sentence first
  await expect.poll(async () => (await log(page)).spoken.length).toBeGreaterThan(l2.spoken.length);
  expect((await log(page)).spoken[l2.spoken.length]!.text).toBe(current);
  await expect.poll(async () => (await log(page)).history.length).toBeGreaterThan(l2.history.length);
  await host.locator('.tts-stop').click();
  await expect(page.locator('#tts-t-root .tts-current')).toHaveCount(0);
  const l3 = await log(page);
  await page.waitForTimeout(2000);
  const l4 = await log(page);
  expect(l4.history).toEqual(l3.history);
  expect(l4.spoken.length).toBe(l3.spoken.length);
  await expect(page.locator('#tts-t-root .tts-current')).toHaveCount(0);
  await expect(host).toHaveAttribute('data-tts-state', 'idle');
  expect(await ownHtml(page)).toBe(before);
});

test('TTS when events stop in the middle (iOS drops them): the fallback keeps the highlight in order and reading reaches the end', async ({ page }) => {
  await page.addInitScript(fake());
  const host = await ownReader(page, LABELLED);
  await setDur(page, 650);
  // Label and あ send start / end; い sends only start; from then on the engine speaks without any event.
  await page.evaluate(() => { (window as unknown as { __ttsMuteAfter: number }).__ttsMuteAfter = 3; });
  const before = await ownHtml(page);
  await host.locator('.tts-play').click();
  await expect(host.locator('.tts-status')).toHaveText(FINISHED, { timeout: 30_000 }); // never paused as stalled
  let l = await log(page);
  expect(l.history).toEqual(SHORT); // one step per sentence: no repeat, no skip, never backwards
  await expect.poll(async () => (await log(page)).spoken.at(-1)?.text, { timeout: 5_000 }).toBe(SHORT.at(-1));
  l = await log(page);
  // い: `missedMs` moves the highlight on; the watchdog then gives up on い once (its only cancel) and hands the queue
  // to the highlight clock, which carries reading to the end without cancelling again.
  expect(l.cancels).toBe(2);
  const moved = l.historyAt[2]! - l.spoken[2]!.at; // う highlighted by the fallback (missedMs('い。') = 2965 ms after い)
  expect(moved).toBeGreaterThanOrEqual(2900);
  expect(moved).toBeLessThan(await expectedMsOf(page, SHORT[1]!)); // before the watchdog
  let k = 0; for (const t of l.spoken.map(s => s.text)) if (t === SHORT[k]) k++;
  expect(k).toBe(SHORT.length);
  expect(await ownHtml(page)).toBe(before);
});


test('TTS + KaTeX: rendered top page matches original source to kana and falls back without duplicate math', async ({ page }) => {
  const fixture = await mathFixture();
  try {
    await page.addInitScript(fake());
    // The fixture uses a separate loopback server; allow its same-origin requests.
    await page.context().route(fixture.url + '/**', route => route.continue());
    await page.goto(fixture.url + fixture.path);
    await setDur(page, 30);
    const first = page.locator('.overview p[data-tts-source]').first();
    await expect(first).toHaveAttribute('data-tts-source', fixture.source);
    expect(await first.textContent()).not.toBe(fixture.source);
    await expect(first.locator('.katex')).toHaveCount(2);
    const before = await rootsHtml(page);
    await page.locator('.tts-play').click();
    await expect(page.locator('.tts-status')).toHaveText(FINISHED, { timeout: 15_000 });
    const withKana = (await log(page)).spoken.map(s => s.text);
    expect(withKana).toContain(MATH_KANA);
    expect(withKana).toContain('前後の大小比較 と添字 も保持します。');
    expect(withKana).toContain('不正な式 も読み飛ばします。');
    expect(withKana.join('')).not.toMatch(/mc|sqrt|frac|x_{i|E =|∫/);
    expect(await rootsHtml(page)).toEqual(before);
    await page.locator('.tts-host').evaluate(host => host.removeAttribute('data-tts-kana'));
    const count = (await log(page)).spoken.length;
    await page.locator('.tts-play').click();
    await expect(page.locator('.tts-status')).toHaveText(FINISHED, { timeout: 15_000 });
    const fallback = (await log(page)).spoken.slice(count).map(s => s.text);
    expect(fallback).toContain('これは表示試験用の文章です。');
    expect(fallback).toContain('インライン数式 と を文中に置きます。');
    expect(fallback).not.toContain(MATH_KANA);
    expect(fallback.join('')).not.toMatch(/mc|sqrt|frac|E =|∫/);
    expect(await rootsHtml(page)).toEqual(before);
    // Stale paragraph metadata must also use the rendered prose fallback.
    await page.locator('.tts-host').evaluate(host => host.setAttribute('data-tts-kana', JSON.stringify([
      { index: 0, key: 'overview/0/0', source: '古い原文', kana: 'ふるいかな' },
    ])));
    const staleAt = (await log(page)).spoken.length;
    await page.locator('.tts-play').click();
    await expect(page.locator('.tts-status')).toHaveText(FINISHED, { timeout: 15_000 });
    expect((await log(page)).spoken.slice(staleAt).map(s => s.text)).toEqual(fallback);
  } finally { await fixture.close(); }
});
