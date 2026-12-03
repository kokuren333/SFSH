/**
 * Read-aloud (pre-generated audio) — a portable, dependency-free ES module.
 *
 * The harness synthesises the reading audio ahead of time (AivisSpeech, from the work's kana
 * metadata) and the renderer places, inside an otherwise empty host element, the cue data and
 * two audio elements — the work's voice track and the site-wide BGM bed. The host carries
 * data-tts-root / data-tts-blocks / data-tts-exclude (where the read paragraphs live) and
 * data-tts-audio (JSON: src, duration, voice, cues); the voice element is marked
 * data-tts-voice (src audio/voice.mp3, preload metadata) and the bed data-tts-bed
 * (the shared assets/audio/bed.mp3, looping). Then one module script tag loads tts.js.
 *
 * or from script: import { mount } from './tts.js'; mount({ root: …, controls: host });
 *
 * The module never creates media elements (the renderer's two audio elements are the only
 * ones, which is also what the site's A-2 media rules allow); it only controls them. Without
 * JavaScript, or on a page whose host carries no data-tts-audio, nothing is shown.
 *
 * Behaviour (the follow/highlight discipline is inherited from the previous Web Speech player):
 *  - the paragraph being read is highlighted (.tts-current on its block) and followed by
 *    scrolling; a manual scroll suspends the follow for `followPauseMs`, and the 「現在位置へ」
 *    button resumes it;
 *  - dragging the seek bar moves the highlight with it; on release the reading position
 *    and the scroll settle to that paragraph (during the drag the follow button and the
 *    scroll stay frozen, so the button cannot strobe);
 *  - tapping a paragraph that has a cue seeks there and plays;
 *  - the BGM bed plays in parallel with the voice (its level is baked into the bed file);
 *    the BGM toggle only starts/stops the bed, so the reading position never moves;
 *  - Media Session metadata and handlers (play / pause / seek / previous / next paragraph)
 *    drive background playback; the position state follows the voice track.
 */

// ------------------------------------------------------------------ cue data (pure, node-testable)
export interface TtsAudioCue { index: number; key: string; source: string; start: number; end: number }
export interface TtsAudioData { src: string; duration: number; voice: string; cues: TtsAudioCue[] }

export function parseAudioData(value: string | null): TtsAudioData | null {
  try {
    const d = JSON.parse(value ?? '') as TtsAudioData;
    if (!d || typeof d.src !== 'string' || !d.src || typeof d.duration !== 'number' || !(d.duration > 0) || typeof d.voice !== 'string' || !Array.isArray(d.cues) || !d.cues.length) return null;
    let prev = -1;
    for (const c of d.cues) {
      if (!c || !Number.isInteger(c.index) || c.index < 0 || typeof c.key !== 'string' || typeof c.source !== 'string'
        || typeof c.start !== 'number' || typeof c.end !== 'number' || c.start < prev || c.end < c.start) return null;
      prev = c.start;
    }
    return d;
  } catch { return null; }
}

/** Index of the cue being read at time t (the last cue that has started), or -1 before the first. */
export function cueAt(cues: TtsAudioCue[], t: number): number {
  let idx = -1;
  for (let i = 0; i < cues.length; i++) { if (t >= cues[i]!.start) idx = i; else break; }
  return idx;
}

/** Whitespace-collapsed text, the same normalisation the cue/block matcher applies to both sides. */
export function collapseText(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/**
 * Map cues to DOM blocks (cueIndex -> blockIndex), both sides in document order, matched by
 * collapsed source text. The cue list comes from the kana inventory and the blocks from the
 * rendered page; the two can diverge — a cue whose text is not rendered as a block (e.g. an
 * intro heading the renderer replaces with a fixed label) must NOT stall the whole map, so
 * unmatched cues are skipped and matching resumes at the next cue. Mappings stay monotonic:
 * a block never maps to a cue earlier than the previous block's cue.
 */
export function matchCueBlocks(blockTexts: string[], cues: TtsAudioCue[]): Map<number, number> {
  const byText = new Map<string, number[]>();
  cues.forEach((c, i) => {
    const t = collapseText(c.source);
    if (!t) return;
    const q = byText.get(t);
    if (q) q.push(i); else byText.set(t, [i]);
  });
  const map = new Map<number, number>();
  let next = 0; // cues before this index are no longer eligible
  blockTexts.forEach((raw, bi) => {
    const t = collapseText(raw);
    if (!t) return;
    const q = byText.get(t);
    if (!q) return;
    while (q.length && q[0]! < next) q.shift();
    if (!q.length) return;
    const ci = q.shift()!;
    map.set(ci, bi);
    next = ci + 1;
  });
  return map;
}

export function formatTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) sec = 0;
  const s = Math.floor(sec), m = Math.floor(s / 60);
  return `${m}:${String(s % 60).padStart(2, '0')}`;
}

// ------------------------------------------------------------------ options / controller
export interface TtsOptions {
  /** Selector(s) or element(s) holding the article body the cues were generated from. */
  root: string | Element | Element[];
  /** Block-level elements inside the roots that can carry a paragraph (default below). */
  blocks?: string;
  /** Elements never treated as paragraphs (in addition to the always-excluded set). */
  exclude?: string;
  /** Host element the controls are rendered into (carries data-tts-audio and the audio elements). */
  controls: string | Element;
  /** Speed choices (default 1, 1.25, 1.5, 2). */
  rates?: number[];
  /** How long manual scrolling suspends auto-follow (ms, default 6000). */
  followPauseMs?: number;
  /** Accessible name of the control group. */
  label?: string;
}

export interface TtsController {
  play(): void; pause(): void; stop(): void; setRate(rate: number): void;
  readonly state: TtsState;
  destroy(): void;
}
export type TtsState = 'idle' | 'playing' | 'paused' | 'unavailable';

const DEFAULT_BLOCKS = 'h1,h2,h3,h4,h5,h6,p,li,dt,dd,blockquote,figcaption';
const ALWAYS_EXCLUDED = 'nav,figure,table,svg,math,script,style,noscript,template,button,input,select,textarea,summary,rt,rp,.katex,.katex-error,[hidden],[aria-hidden="true"],[data-tts-skip],.tts-bar,.tts-host';
const TEXT = {
  group: '本文の読み上げ',
  play: '読み上げる', playAria: '本文の読み上げを開始',
  resume: '再開', resumeAria: '読み上げを再開',
  pause: '一時停止', pauseAria: '読み上げを一時停止',
  stop: '停止', stopAria: '読み上げを停止',
  rate: '速度', rateAria: '読み上げの速度',
  follow: '現在位置へ', followAria: '読み上げ中の段落へ移動して追従を再開',
  bgmOn: 'BGM あり', bgmOff: 'BGM なし', bgmAria: '背景音楽のオン・オフ',
  seekAria: '読み上げ位置',
  playing: '読み上げています。', paused: '一時停止中です。', stopped: '読み上げを停止しました。', finished: '最後まで読み上げました。',
  unsupported: 'このブラウザは音声の再生に対応していないため、読み上げは使えません。',
  failed: '音声を再生できませんでした。接続や端末の音量を確かめてください。',
};

function resolveEls(doc: Document, v: string | Element | Element[]): Element[] {
  if (typeof v === 'string') return [...doc.querySelectorAll(v)];
  return Array.isArray(v) ? v : [v];
}
const byDocOrder = (a: Node, b: Node) => (a === b ? 0 : a.compareDocumentPosition(b) & 4 ? -1 : 1);

/** True when the element is not rendered for the reader (closed <details>, display:none, hidden). */
function isHidden(el: Element): boolean {
  const closed = el.closest('details:not([open])');
  if (closed && !closed.querySelector(':scope > summary')?.contains(el)) return true;
  return typeof (el as HTMLElement).getClientRects === 'function' && el.getClientRects().length === 0;
}

export function mount(options: TtsOptions): TtsController | null {
  const doc = document, win = window;
  const host = resolveEls(doc, options.controls)[0];
  if (!host) return null;
  if ((host as HTMLElement).dataset.ttsMounted) return null;
  (host as HTMLElement).dataset.ttsMounted = '1';
  const data = parseAudioData(host.getAttribute('data-tts-audio'));
  const voice = host.querySelector<HTMLAudioElement>('[data-tts-voice]');
  const bed = host.querySelector<HTMLAudioElement>('[data-tts-bed]');
  if (!data || !voice) { delete (host as HTMLElement).dataset.ttsMounted; return null; }
  const rates = options.rates?.length ? options.rates : [1, 1.25, 1.5, 2];
  const followPauseMs = options.followPauseMs ?? 6000;
  const blocksSel = options.blocks || DEFAULT_BLOCKS;
  const exclude = [ALWAYS_EXCLUDED, options.exclude].filter(Boolean).join(',');
  const reduceMotion = () => !!win.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

  // ---- paragraph map: DOM blocks matched to cues in order, by collapsed source text
  const blockOfCue = new Map<number, Element>();
  const cueOfBlock = new Map<Element, number>();
  {
    const blocks = new Set<Element>();
    for (const root of resolveEls(doc, options.root)) {
      const found = root.matches(blocksSel) ? [root] : [...root.querySelectorAll(blocksSel)];
      for (const b of found) {
        if (b.closest(exclude)) continue;
        const outer = b.parentElement?.closest(blocksSel);
        if (outer && root.contains(outer) && outer !== b) continue;
        blocks.add(b);
      }
    }
    const ordered = [...blocks].sort(byDocOrder).filter((b) => !isHidden(b));
    const texts = ordered.map((b) => b.getAttribute('data-tts-source') ?? b.textContent ?? '');
    for (const [ci, bi] of matchCueBlocks(texts, data.cues)) {
      const b = ordered[bi]!;
      blockOfCue.set(ci, b); cueOfBlock.set(b, ci);
    }
  }

  // ---- controls (created by JS only: without JS the host shows nothing)
  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string): HTMLElementTagNameMap[K] => {
    const e = doc.createElement(tag); e.className = cls; if (text !== undefined) e.textContent = text; return e;
  };
  const bar = el('div', 'tts-bar');
  bar.setAttribute('role', 'group');
  bar.setAttribute('aria-label', options.label || TEXT.group);
  const button = (cls: string, text: string, aria: string) => {
    const b = el('button', `tts-btn ${cls}`); b.type = 'button';
    const i = el('span', 'tts-btn__icon'); i.setAttribute('aria-hidden', 'true');
    const t = el('span', 'tts-btn__text', text);
    b.append(i, t); b.setAttribute('aria-label', aria);
    return { b, t };
  };
  const play = button('tts-play', TEXT.play, TEXT.playAria);
  const pause = button('tts-pause', TEXT.pause, TEXT.pauseAria);
  const stop = button('tts-stop', TEXT.stop, TEXT.stopAria);
  const rateLabel = el('label', 'tts-rate');
  const rateText = el('span', 'tts-rate__text', TEXT.rate);
  const rateSel = el('select', 'tts-rate__select');
  rateSel.setAttribute('aria-label', TEXT.rateAria);
  for (const r of rates) { const o = doc.createElement('option'); o.value = String(r); o.textContent = `${r.toFixed(r * 100 % 10 ? 2 : 1)}倍`; rateSel.append(o); }
  rateLabel.append(rateText, rateSel);
  const bgm = button('tts-bgm', TEXT.bgmOn, TEXT.bgmAria);
  const follow = button('tts-follow', TEXT.follow, TEXT.followAria);
  follow.b.hidden = true;
  const seek = el('input', 'tts-seek');
  seek.type = 'range'; seek.min = '0'; seek.max = '1000'; seek.step = '1'; seek.value = '0';
  seek.setAttribute('aria-label', TEXT.seekAria);
  const time = el('span', 'tts-time', `0:00 / ${formatTime(data.duration)}`);
  const progress = el('span', 'tts-progress');
  const status = el('p', 'tts-status');
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');
  // Layout: transport buttons on their own row, the seek bar on a full-width row of its own (never
  // squeezed onto the rate/BGM row), then rate + BGM + progress, then the status line.
  const transportRow = el('div', 'tts-row tts-row--transport');
  transportRow.append(play.b, pause.b, stop.b, follow.b);
  const seekRow = el('div', 'tts-row tts-row--seek');
  seekRow.append(seek, time);
  const optionRow = el('div', 'tts-row tts-row--options');
  optionRow.append(rateLabel, bgm.b, progress);
  bar.append(transportRow, seekRow, optionRow, status);
  host.append(bar);

  // ---- state
  let state: TtsState = typeof voice.play === 'function' ? 'idle' : 'unavailable';
  let rate = rates[0]!;
  let bgmOn = true;
  let curCue = -1;
  let scrubbing = false;
  let followPausedUntil = 0, programmaticUntil = 0;
  const say = (text: string) => { status.textContent = text; };
  const render = () => {
    const active = doc.activeElement;
    host.setAttribute('data-tts-state', state);
    const off = state === 'unavailable';
    play.b.disabled = off || state === 'playing';
    pause.b.disabled = state !== 'playing';
    stop.b.disabled = state !== 'playing' && state !== 'paused';
    rateSel.disabled = off;
    bgm.b.disabled = off || !bed;
    bgm.t.textContent = bgmOn ? TEXT.bgmOn : TEXT.bgmOff;
    bgm.b.setAttribute('aria-pressed', String(bgmOn));
    play.t.textContent = state === 'paused' ? TEXT.resume : TEXT.play;
    play.b.setAttribute('aria-label', state === 'paused' ? TEXT.resumeAria : TEXT.playAria);
    if (state === 'idle' || off) { follow.b.hidden = true; progress.textContent = ''; }
    if (active instanceof HTMLButtonElement && bar.contains(active) && active.disabled) {
      (state === 'playing' ? pause.b : play.b).focus({ preventScroll: true });
    }
  };

  // ---- highlight + follow scrolling (discipline inherited from the speech player)
  const unhighlight = () => {
    if (curCue >= 0) blockOfCue.get(curCue)?.classList.remove('tts-current');
  };
  const stickyBottom = () => (state === 'playing' || state === 'paused' ? Math.max(0, host.getBoundingClientRect().bottom) : 0);
  const followCurrent = (force: boolean) => {
    if (scrubbing) return;
    if (!force && Date.now() < followPausedUntil) return;
    follow.b.hidden = true; followPausedUntil = 0;
    const target = blockOfCue.get(curCue);
    if (!target) return;
    const r = target.getBoundingClientRect(), vh = win.innerHeight || doc.documentElement.clientHeight;
    const top = stickyBottom() + 16, bottom = vh - Math.max(48, vh * 0.15);
    if (!force && r.top >= top && r.bottom <= bottom) return;
    const y = Math.max(0, win.scrollY + r.top - Math.max(top, vh * 0.3));
    if (Math.abs(y - win.scrollY) < 1) return;
    programmaticUntil = Date.now() + 1200;
    win.scrollTo({ top: y, behavior: reduceMotion() ? 'auto' : 'smooth' });
  };
  const highlight = (idx: number, follow = true) => {
    if (idx === curCue) { if (follow) followCurrent(false); return; }
    unhighlight();
    curCue = idx;
    if (idx >= 0) {
      blockOfCue.get(idx)?.classList.add('tts-current');
      progress.textContent = `${idx + 1} / ${data.cues.length}`;
      if (follow) followCurrent(false);
    }
  };
  const onManualScroll = () => {
    if (scrubbing) return;
    if (state !== 'playing' && state !== 'paused') return;
    followPausedUntil = Date.now() + followPauseMs;
    follow.b.hidden = false;
  };
  const onScroll = () => { if (Date.now() > programmaticUntil) onManualScroll(); };
  const SCROLL_KEYS = new Set(['PageUp', 'PageDown', 'ArrowUp', 'ArrowDown', 'Home', 'End', ' ']);
  const onKey = (e: KeyboardEvent) => {
    const t = e.target as Element | null;
    if (!SCROLL_KEYS.has(e.key) || t?.closest?.('input,select,textarea,button,[contenteditable],.tts-bar')) return;
    onManualScroll();
  };
  const onScrollEnd = () => { programmaticUntil = 0; };

  // ---- transport
  const syncBed = () => {
    if (!bed) return;
    bed.playbackRate = rate;
    if (Number.isFinite(bed.duration) && bed.duration > 0) {
      const t = voice.currentTime % bed.duration;
      if (Math.abs(bed.currentTime - t) > 1.5) bed.currentTime = t;
    }
  };
  const playBed = () => { if (bed && bgmOn) { syncBed(); bed.play().catch(() => { /* bed is optional */ }); } };
  const doPlay = () => {
    if (state === 'unavailable') return;
    voice.playbackRate = rate;
    const p = voice.play();
    playBed();
    if (p) p.catch(() => { say(TEXT.failed); });
  };
  const doPause = () => { voice.pause(); bed?.pause(); };
  const doStop = () => {
    voice.pause(); bed?.pause();
    voice.currentTime = 0; if (bed) bed.currentTime = 0;
    unhighlight(); curCue = -1;
    seek.value = '0'; time.textContent = `0:00 / ${formatTime(data.duration)}`;
    state = 'idle'; render(); say(TEXT.stopped);
  };
  const seekTo = (t: number, follow: boolean) => {
    voice.currentTime = Math.min(Math.max(0, t), data.duration);
    syncBed();
    highlight(cueAt(data.cues, voice.currentTime), false);
    if (follow) { followPausedUntil = 0; followCurrent(true); }
  };

  // ---- media session (background playback); every step guarded — a quirky engine must not kill the player
  const ms = (navigator as { mediaSession?: MediaSession }).mediaSession;
  const setupMediaSession = () => {
    if (!ms) return;
    try {
      const siteName = doc.querySelector('.site-name')?.textContent?.trim() ?? '';
      ms.metadata = new MediaMetadata({ title: doc.title.replace(/\s*\|.*$/, ''), artist: '読み上げ', ...(siteName ? { album: siteName } : {}) });
    } catch { /* metadata is decoration */ }
    const set = (action: MediaSessionAction, fn: MediaSessionActionHandler) => { try { ms.setActionHandler(action, fn); } catch { /* unsupported action */ } };
    set('play', () => doPlay());
    set('pause', () => doPause());
    set('seekto', d => { if (typeof d.seekTime === 'number') seekTo(d.seekTime, false); });
    set('previoustrack', () => {
      if (curCue < 0) { seekTo(0, false); return; }
      const back = voice.currentTime - data.cues[curCue]!.start >= 3 ? curCue : curCue - 1;
      seekTo(data.cues[Math.max(0, back)]!.start, false);
    });
    set('nexttrack', () => { const i = Math.min(data.cues.length - 1, curCue + 1); seekTo(data.cues[i]!.start, false); });
  };
  const updatePositionState = () => {
    if (!ms || typeof ms.setPositionState !== 'function') return;
    try {
      ms.setPositionState({ duration: data.duration, position: Math.min(voice.currentTime, data.duration), playbackRate: rate });
    } catch { /* position state is decoration */ }
  };

  // ---- events
  const onPlay = () => { state = 'playing'; render(); say(TEXT.playing); };
  const onPause = () => { if (state === 'playing') { state = 'paused'; render(); say(TEXT.paused); } bed?.pause(); };
  const onEnded = () => {
    bed?.pause();
    unhighlight(); curCue = -1;
    state = 'idle'; render(); say(TEXT.finished);
  };
  const onTime = () => {
    if (!scrubbing) {
      seek.value = String(data.duration > 0 ? Math.round((voice.currentTime / data.duration) * 1000) : 0);
      time.textContent = `${formatTime(voice.currentTime)} / ${formatTime(data.duration)}`;
    }
    if (!scrubbing) highlight(cueAt(data.cues, voice.currentTime));
    updatePositionState();
  };
  const onError = () => { state = 'unavailable'; render(); say(TEXT.failed); };
  const onSeekInput = () => {
    scrubbing = true;
    const t = (Number(seek.value) / 1000) * data.duration;
    time.textContent = `${formatTime(t)} / ${formatTime(data.duration)}`;
    // Ren (2026-12-03): while dragging, the highlight tracks the bar; the follow button and
    // the scroll stay frozen (followCurrent / onManualScroll are scrub-guarded) and settle
    // once on release in onSeekChange. Calling followCurrent here strobed the button: its
    // programmatic scroll re-entered onManualScroll, which showed the button again.
    highlight(cueAt(data.cues, t), false);
  };
  const onSeekChange = () => {
    scrubbing = false;
    seekTo((Number(seek.value) / 1000) * data.duration, true);
  };
  const onBlockClick = (e: Event) => {
    const block = (e.target as Element | null)?.closest?.(blocksSel);
    if (!block) return;
    const idx = cueOfBlock.get(block);
    if (idx === undefined) return;
    seekTo(data.cues[idx]!.start, true);
    if (state !== 'playing') doPlay();
  };
  play.b.addEventListener('click', doPlay);
  pause.b.addEventListener('click', doPause);
  stop.b.addEventListener('click', doStop);
  follow.b.addEventListener('click', () => { followPausedUntil = 0; followCurrent(true); });
  bgm.b.addEventListener('click', () => {
    bgmOn = !bgmOn;
    if (!bgmOn) bed?.pause(); else if (state === 'playing') playBed();
    render();
  });
  rateSel.addEventListener('change', () => {
    rate = Number(rateSel.value) || 1;
    voice.playbackRate = rate;
    if (bed) bed.playbackRate = rate;
    updatePositionState();
  });
  seek.addEventListener('input', onSeekInput);
  seek.addEventListener('change', onSeekChange);
  seek.addEventListener('pointerdown', () => { scrubbing = true; });
  win.addEventListener('pointerup', () => {
    if (scrubbing) setTimeout(() => { scrubbing = false; }, 0);
  });
  voice.addEventListener('play', onPlay);
  voice.addEventListener('pause', onPause);
  voice.addEventListener('ended', onEnded);
  voice.addEventListener('timeupdate', onTime);
  voice.addEventListener('error', onError);
  for (const root of resolveEls(doc, options.root)) root.addEventListener('click', onBlockClick);
  win.addEventListener('scroll', onScroll, { passive: true });
  win.addEventListener('keydown', onKey);
  win.addEventListener('scrollend', onScrollEnd);
  setupMediaSession();
  render();
  if (state === 'unavailable') say(TEXT.unsupported);

  return {
    play: doPlay, pause: doPause, stop: doStop,
    setRate(r: number) { rate = r; rateSel.value = String(r); voice.playbackRate = r; if (bed) bed.playbackRate = r; },
    get state() { return state; },
    destroy() {
      doPause();
      voice.removeEventListener('play', onPlay);
      voice.removeEventListener('pause', onPause);
      voice.removeEventListener('ended', onEnded);
      voice.removeEventListener('timeupdate', onTime);
      voice.removeEventListener('error', onError);
      for (const root of resolveEls(doc, options.root)) root.removeEventListener('click', onBlockClick);
      win.removeEventListener('scroll', onScroll);
      win.removeEventListener('keydown', onKey);
      win.removeEventListener('scrollend', onScrollEnd);
      bar.remove(); host.removeAttribute('data-tts-state'); delete (host as HTMLElement).dataset.ttsMounted;
    },
  };
}

/** Mounts every host that carries pre-generated audio data (data-tts-audio). */
export function autoMount(doc: Document = document): TtsController[] {
  const out: TtsController[] = [];
  for (const host of doc.querySelectorAll<HTMLElement>('[data-tts-audio]')) {
    const d = host.dataset;
    const c = mount({ root: d.ttsRoot!, blocks: d.ttsBlocks, exclude: d.ttsExclude, label: d.ttsLabel, controls: host });
    if (c) out.push(c);
  }
  return out;
}

if (typeof document !== 'undefined' && typeof window !== 'undefined') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => autoMount(), { once: true });
  else autoMount();
}
