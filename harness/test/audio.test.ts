// Aivis read-aloud audio: paragraph selection, WAV assembly, manifest validation, the A-2 dist
// exception for harness-generated audio, and the client player's pure cue functions.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { currentAudio, parseWav, selectTopParagraphs, writeWav, type AudioManifest } from '../src/audio/generate.ts';
import { loadAudioAllow, mergeAllow, processFile, sanitizeMarkup, NO_SKIN, type SkinAllow } from '../src/check/dist.ts';
import { cueAt, formatTime, matchCueBlocks, parseAudioData } from '../../site/src/client/tts.ts';

const para = (index: number, key: string) => ({ index, key, source: `本文${index}`, source_hash: 'x', kana: `ほんぶん${index}`, fallback: false });

test('audio: top-page selection is the whole kana inventory (already top-page-scoped by topParagraphs)', () => {
  // Book works: the top page renders the summary AND every module section (thesis/arguments/…),
  // so all of them are read — filtering to book/summary/ was the 2026-12-03 coverage defect.
  const book = [para(0, 'book/summary/0/heading'), para(1, 'book/summary/0/0'), para(2, 'book/thesis/0/0'), para(3, 'book/criticism/0/0')];
  assert.deepEqual(selectTopParagraphs(book).map(p => p.index), [0, 1, 2, 3]);
  const fiction = [para(0, 'synopsis/intro/0/0'), para(1, 'synopsis/0/0'), para(2, 'overview/0/0')];
  assert.deepEqual(selectTopParagraphs(fiction).map(p => p.index), [0, 1, 2]);
  assert.deepEqual(selectTopParagraphs([]), []);
});

test('audio: WAV write/parse roundtrip keeps format and duration', () => {
  const pcm = Buffer.alloc(24000 * 2); // 1 s of 24 kHz mono 16-bit silence
  const info = parseWav(writeWav(pcm, { sampleRate: 24000, channels: 1, bitsPerSample: 16 }));
  assert.equal(info.sampleRate, 24000); assert.equal(info.channels, 1); assert.equal(info.duration, 1);
  assert.throws(() => parseWav(Buffer.from('not a wave')), /not a WAVE/);
});

const sha256 = (b: Buffer) => createHash('sha256').update(b).digest('hex');

test('audio: currentAudio validates schema, kana hash and mp3 sha256', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'audio-test-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, 'gen/audio'); fs.mkdirSync(dir, { recursive: true });
  const mp3 = Buffer.from('fake mp3 bytes');
  fs.writeFileSync(path.join(dir, 'voice.mp3'), mp3);
  const manifest: AudioManifest = {
    schema: 'sfsh-audio/1', work_id: 'w1', voice: 'kokuren_3rd', style_id: 1069147200, kana_source_hash: 'hash1',
    generated_at: '2026-12-03T00:00:00.000Z', duration: 3, pause_sec: 0.5, file: 'voice.mp3', sha256: sha256(mp3),
    paragraphs: 1, cues: [{ index: 0, key: 'book/summary/0/0', source: '本文', start: 0, end: 3 }],
    mix: { input_i: -16, input_tp: 0, gain_db: -1, output_i: -17, output_tp: -1.1 }, timings: { synth_sec: 1, mix_sec: 1, total_sec: 2 },
  };
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest));
  const kana = { schema: 'sfsh-kana/1', work_id: 'w1', source_hash: 'hash1', paragraphs: [] } as never;
  assert.equal(currentAudio(root, kana)?.voice, 'kokuren_3rd');
  assert.equal(currentAudio(root, { ...(kana as object), source_hash: 'stale' } as never), null, 'stale kana → no audio');
  fs.writeFileSync(path.join(dir, 'voice.mp3'), Buffer.from('tampered'));
  assert.equal(currentAudio(root, kana), null, 'tampered mp3 → no audio');
});

const allowWithAudio = (entries: [string, string][]): SkinAllow => ({ files: new Map(), audio: new Map(entries) });

test('audio A-2: listed voice/bed files pass by sha256; unlisted or tampered media is deleted', () => {
  const mp3 = Buffer.concat([Buffer.from('ID3'), Buffer.alloc(64, 7)]);
  const allow = allowWithAudio([['works/w1/audio/voice.mp3', sha256(mp3)], ['assets/audio/bed.mp3', sha256(mp3)]]);
  assert.deepEqual(processFile('works/w1/audio/voice.mp3', mp3, allow), { hits: [], next: null });
  assert.deepEqual(processFile('assets/audio/bed.mp3', mp3, allow), { hits: [], next: null });
  assert.equal(processFile('works/w1/audio/voice.mp3', Buffer.from('other bytes'), allow).next, 'delete');
  assert.equal(processFile('works/w2/audio/voice.mp3', mp3, allow).next, 'delete');
  assert.equal(processFile('works/w1/audio/voice.mp3', mp3, NO_SKIN).next, 'delete');
});

test('audio A-2: <audio> passes only for allow-listed relative srcs and plain player attributes', () => {
  const allow = allowWithAudio([['works/w1/audio/voice.mp3', 'a'.repeat(64)], ['assets/audio/bed.mp3', 'b'.repeat(64)]]);
  const page = (inner: string) => `<main>${inner}</main>`;
  const kept = sanitizeMarkup(page('<audio class="tts-audio" data-tts-voice src="audio/voice.mp3" preload="metadata"></audio><audio data-tts-bed src="../../assets/audio/bed.mp3" preload="none" loop></audio>'), allow, 'works/w1');
  assert.equal(kept.hits.length, 0, JSON.stringify(kept.hits));
  assert.ok(kept.out.includes('<audio'));
  for (const bad of [
    '<audio src="audio/other.mp3"></audio>',
    '<audio src="https://evil.example/x.mp3"></audio>',
    '<audio src="/audio/voice.mp3"></audio>',
    '<audio src="audio/voice.mp3" onclick="steal()"></audio>',
    '<audio src="audio/voice.mp3" style="background:url(x)"></audio>',
    '<video src="audio/voice.mp3"></video>',
  ]) {
    const r = sanitizeMarkup(page(bad), allow, 'works/w1');
    assert.ok(r.hits.length >= 1 && !r.out.includes('<audio') && !r.out.includes('<video'), bad);
  }
  const noAllow = sanitizeMarkup(page('<audio src="audio/voice.mp3"></audio>'), NO_SKIN, 'works/w1');
  assert.ok(noAllow.hits.length >= 1 && !noAllow.out.includes('<audio'), 'no allow-list → stripped');
});

test('audio A-2: loadAudioAllow reads the bed + staged manifests and rejects bad entries', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'audio-allow-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const bed = path.join(root, 'bed-manifest.json'), staged = path.join(root, 'staged.json');
  fs.writeFileSync(bed, JSON.stringify({ schema: 'sfsh-audio-asset/1', files: [{ out: 'assets/audio/bed.mp3', sha256: 'a'.repeat(64) }] }));
  fs.writeFileSync(staged, JSON.stringify({ schema: 'sfsh-audio-dist/1', files: { 'works/w1/audio/voice.mp3': 'b'.repeat(64) } }));
  const m = loadAudioAllow(bed, staged);
  assert.equal(m.get('assets/audio/bed.mp3'), 'a'.repeat(64));
  assert.equal(m.get('works/w1/audio/voice.mp3'), 'b'.repeat(64));
  assert.equal(loadAudioAllow(path.join(root, 'missing.json'), path.join(root, 'missing2.json')).size, 0, 'missing manifests allow nothing');
  fs.writeFileSync(staged, JSON.stringify({ schema: 'sfsh-audio-dist/1', files: { 'works/w1/audio/other.mp3': 'b'.repeat(64) } }));
  assert.throws(() => loadAudioAllow(bed, staged), /invalid staged audio manifest entry/);
  const merged = mergeAllow(NO_SKIN, m);
  assert.equal(merged.audio.get('works/w1/audio/voice.mp3'), 'b'.repeat(64));
});

test('audio client: parseAudioData validates the cue payload; cueAt and formatTime behave', () => {
  const good = JSON.stringify({ src: 'audio/voice.mp3', duration: 10, voice: 'kokuren_3rd', cues: [
    { index: 0, key: 'a', source: '一', start: 0, end: 4 }, { index: 1, key: 'b', source: '二', start: 4.5, end: 10 },
  ] });
  const d = parseAudioData(good);
  assert.ok(d); assert.equal(d!.cues.length, 2);
  assert.equal(parseAudioData(null), null);
  assert.equal(parseAudioData('{}'), null);
  assert.equal(parseAudioData(JSON.stringify({ src: 'x', duration: 1, voice: 'v', cues: [{ index: 0, key: 'a', source: 's', start: 5, end: 2 }] })), null, 'end before start rejected');
  assert.equal(cueAt(d!.cues, 0), 0); assert.equal(cueAt(d!.cues, 4.2), 0); assert.equal(cueAt(d!.cues, 4.5), 1); assert.equal(cueAt(d!.cues, 99), 1);
  assert.equal(cueAt(d!.cues, -1), -1);
  assert.equal(formatTime(0), '0:00'); assert.equal(formatTime(65.9), '1:05'); assert.equal(formatTime(600), '10:00');
});

test('audio client: matchCueBlocks skips cues with no rendered block instead of stalling the map', () => {
  const cue = (index: number, source: string) => ({ index, key: `k${index}`, source, start: index * 5, end: index * 5 + 4 });
  // Regression (2026-12-03, A25): the Inazuma top page's cue 0 is the synopsis intro heading,
  // which the renderer replaces with a fixed label — no block carries its text. The old strict
  // sequential matcher never advanced past it, so NO paragraph ever highlighted.
  const cues = [cue(0, '導入見出し'), cue(1, '第一段落'), cue(2, '第二段落')];
  const m = matchCueBlocks(['第一段落', '第二段落'], cues);
  assert.equal(m.get(1), 0); assert.equal(m.get(2), 1); assert.equal(m.has(0), false);
  // Full match still maps everything, in order.
  const full = matchCueBlocks(['導入見出し', '第一段落', '第二段落'], cues);
  assert.deepEqual([...full.entries()], [[0, 0], [1, 1], [2, 2]]);
  // Extra blocks (navigation, warnings) are skipped without consuming cues.
  const extra = matchCueBlocks(['注意書き', '導入見出し', '第一段落', '脚注', '第二段落'], cues);
  assert.deepEqual([...extra.entries()], [[0, 1], [1, 2], [2, 4]]);
  // Duplicate texts consume cues in order and never map backwards.
  const dupCues = [cue(0, '同じ'), cue(1, '同じ'), cue(2, '別の')];
  const dup = matchCueBlocks(['同じ', '同じ', '別の'], dupCues);
  assert.deepEqual([...dup.entries()], [[0, 0], [1, 1], [2, 2]]);
  // A block whose text only matches an already-passed cue does not remap.
  const back = matchCueBlocks(['第一段落', '導入見出し'], cues.slice(0, 2));
  assert.deepEqual([...back.entries()], [[1, 0]]);
});
