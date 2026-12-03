import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { PublicWork } from '../../../site/src/public-types.ts';
import type { KanaParagraph, KanaPlayback } from '../../../site/src/kana.ts';
import { currentKana } from '../kana/generate.ts';
import { loadAudioConfig, type AudioConfig } from './config.ts';

export const AUDIO_DIR = 'gen/audio';
export const AUDIO_FILE = 'voice.mp3';
export const AUDIO_MANIFEST = 'manifest.json';

export interface AudioCue { index: number; key: string; source: string; start: number; end: number }
export interface AudioManifest {
  schema: 'sfsh-audio/1';
  work_id: string;
  voice: string;
  style_id: number;
  kana_source_hash: string;
  generated_at: string;
  duration: number;
  pause_sec: number;
  file: string;
  sha256: string;
  paragraphs: number;
  cues: AudioCue[];
  mix: { input_i: number; input_tp: number; gain_db: number; output_i: number; output_tp: number };
  timings: { synth_sec: number; mix_sec: number; total_sec: number };
}

/**
 * The top-page reading body: the validated kana playback list AS A WHOLE.
 * `topParagraphs()` (site/src/kana.ts) already scopes that inventory to exactly what the top page
 * renders and what the old Web Speech player read — for a book work the full 要旨（全編）, i.e. the
 * summary document AND every module section (thesis / arguments / concepts / …), because the top
 * page renders all of that prose; for other works the synopsis + overview. Detail-only subpage
 * material never enters the inventory, so no further filtering belongs here. (An earlier version
 * filtered to `book/summary/` only and silently synthesised ~10% of the top page — Ren caught it
 * 2026-12-03; do not reintroduce a prefix filter.)
 */
export function selectTopParagraphs(paragraphs: KanaParagraph[]): KanaParagraph[] {
  return paragraphs;
}

// ------------------------------------------------------------------ ffmpeg helpers
export function runTool(cmd: string, args: string[]): Promise<{ stdout: string; stderr: string }> {
  return new Promise((accept, reject) => {
    const child = spawn(cmd, args, { windowsHide: true });
    let stdout = '', stderr = '';
    child.stdout.on('data', b => { stdout += b; });
    child.stderr.on('data', b => { stderr += b; });
    child.on('error', reject);
    child.on('close', code => code === 0 ? accept({ stdout, stderr }) : reject(new Error(`${cmd} failed (${code}): ${stderr.slice(-800)}`)));
  });
}

export interface Loudness { i: number; tp: number }
/** Integrated loudness + true peak of a media file (ffmpeg loudnorm analysis pass; nothing is resampled). */
export async function measureLoudness(file: string): Promise<Loudness> {
  const { stderr } = await runTool('ffmpeg', ['-hide_banner', '-i', file, '-af', 'loudnorm=print_format=json', '-f', 'null', '-']);
  const m = /\{\s*"input_i"[\s\S]*?\}/.exec(stderr);
  if (!m) throw new Error(`loudnorm analysis produced no measurements for ${file}`);
  const j = JSON.parse(m[0]) as { input_i: string; input_tp: string };
  return { i: Number(j.input_i), tp: Number(j.input_tp) };
}

export interface MixResult { inputI: number; inputTp: number; gainDb: number; outputI: number; outputTp: number }
/**
 * The deterministic voice-track mix contract: one static gain toward the target integrated loudness;
 * when that gain would push the true peak over the ceiling, the peak wins and the gain is reduced
 * (static trim only — no limiter, compressor or any other dynamic processing).
 */
export async function applyVoiceContract(inWav: string, outMp3: string, targetI: number, tpCeil: number, bitrateKbps: number): Promise<MixResult> {
  const before = await measureLoudness(inWav);
  let gain = targetI - before.i;
  if (before.tp + gain > tpCeil) gain = tpCeil - before.tp;
  gain = Math.round(gain * 100) / 100;
  await runTool('ffmpeg', ['-hide_banner', '-y', '-i', inWav, '-af', `volume=${gain}dB`, '-codec:a', 'libmp3lame', '-b:a', `${bitrateKbps}k`, '-ac', '1', '-ar', '24000', outMp3]);
  const after = await measureLoudness(outMp3);
  return { inputI: before.i, inputTp: before.tp, gainDb: gain, outputI: after.i, outputTp: after.tp };
}

// ------------------------------------------------------------------ WAV assembly
export interface WavInfo { sampleRate: number; channels: number; bitsPerSample: number; pcm: Buffer; duration: number }
/** Minimal RIFF/WAVE reader (PCM only): finds fmt/data chunks; the engine's output format is stable. */
export function parseWav(buf: Buffer): WavInfo {
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') throw new Error('not a WAVE file');
  let fmt: { channels: number; sampleRate: number; bitsPerSample: number } | null = null;
  let data: Buffer | null = null;
  for (let off = 12; off + 8 <= buf.length;) {
    const id = buf.toString('ascii', off, off + 4), size = buf.readUInt32LE(off + 4);
    const body = buf.subarray(off + 8, off + 8 + size);
    if (id === 'fmt ') {
      const audioFormat = body.readUInt16LE(0);
      if (audioFormat !== 1 && audioFormat !== 3) throw new Error(`unsupported WAVE format ${audioFormat}`);
      fmt = { channels: body.readUInt16LE(2), sampleRate: body.readUInt32LE(4), bitsPerSample: body.readUInt16LE(14) };
    } else if (id === 'data') data = body;
    off += 8 + size + (size % 2);
  }
  if (!fmt || !data) throw new Error('WAVE file missing fmt/data chunk');
  const bytesPerSec = fmt.sampleRate * fmt.channels * (fmt.bitsPerSample / 8);
  return { ...fmt, pcm: data, duration: data.length / bytesPerSec };
}

export function writeWav(pcm: Buffer, info: { sampleRate: number; channels: number; bitsPerSample: number }): Buffer {
  const byteRate = info.sampleRate * info.channels * (info.bitsPerSample / 8);
  const head = Buffer.alloc(44);
  head.write('RIFF', 0, 'ascii'); head.writeUInt32LE(36 + pcm.length, 4); head.write('WAVE', 8, 'ascii');
  head.write('fmt ', 12, 'ascii'); head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20);
  head.writeUInt16LE(info.channels, 22); head.writeUInt32LE(info.sampleRate, 24); head.writeUInt32LE(byteRate, 28);
  head.writeUInt16LE(info.channels * (info.bitsPerSample / 8), 32); head.writeUInt16LE(info.bitsPerSample, 34);
  head.write('data', 36, 'ascii'); head.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([head, pcm]);
}

// ------------------------------------------------------------------ engine client
async function enginePost(engineUrl: string, route: string, params: Record<string, string>, body?: unknown): Promise<Buffer> {
  const url = `${engineUrl.replace(/\/$/, '')}${route}?${new URLSearchParams(params).toString()}`;
  const res = await fetch(url, body === undefined ? { method: 'POST' } : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`AivisSpeech ${route} failed: ${res.status} ${(await res.text()).slice(0, 200)}`);
  return Buffer.from(await res.arrayBuffer());
}

/** One paragraph: kana text → /audio_query (readings fixed by the kana, prosody estimated) → /synthesis (WAV). */
export async function synthesizeParagraph(engineUrl: string, styleId: number, kanaText: string): Promise<Buffer> {
  const query = await enginePost(engineUrl, '/audio_query', { text: kanaText, speaker: String(styleId) });
  return enginePost(engineUrl, '/synthesis', { speaker: String(styleId) }, JSON.parse(query.toString('utf8')));
}

// ------------------------------------------------------------------ the stage
export interface GenerateAudioOptions {
  config?: AudioConfig;
  voice?: string;
  force?: boolean;
  log?: (s: string) => void;
}
export interface GenerateAudioResult { status: 'generated' | 'current'; manifest: AudioManifest }

const sha256 = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const round3 = (n: number) => Math.round(n * 1000) / 1000;

/** Validates a stored manifest against the work's current kana and the mp3 bytes on disk. */
export function currentAudio(workDir: string, kana: KanaPlayback): AudioManifest | null {
  try {
    const dir = path.join(workDir, AUDIO_DIR);
    const m = JSON.parse(fs.readFileSync(path.join(dir, AUDIO_MANIFEST), 'utf8')) as AudioManifest;
    if (m.schema !== 'sfsh-audio/1' || m.kana_source_hash !== kana.source_hash || m.file !== AUDIO_FILE) return null;
    const mp3 = fs.readFileSync(path.join(dir, m.file));
    if (sha256(mp3) !== m.sha256 || !Array.isArray(m.cues) || m.cues.length !== m.paragraphs) return null;
    return m;
  } catch { return null; }
}

export async function generateWorkAudio(workDir: string, opts: GenerateAudioOptions = {}): Promise<GenerateAudioResult> {
  const t0 = Date.now();
  const cfg = opts.config ?? loadAudioConfig();
  const work = JSON.parse(fs.readFileSync(path.join(workDir, 'work.json'), 'utf8')) as { audio_voice?: string };
  const voiceName = opts.voice ?? work.audio_voice ?? cfg.default_voice;
  const voice = cfg.voices[voiceName];
  if (!voice) throw new Error(`unknown voice: ${voiceName}`);
  const pub = JSON.parse(fs.readFileSync(path.join(workDir, 'gen/public.json'), 'utf8')) as PublicWork;
  const kanaRaw = JSON.parse(fs.readFileSync(path.join(workDir, 'gen/kana.json'), 'utf8'));
  const kana = currentKana(pub, kanaRaw);
  if (!kana) throw new Error('kana metadata is missing or stale; run regen-kana first');
  const existing = currentAudio(workDir, kana);
  if (existing && existing.voice === voiceName && !opts.force) return { status: 'current', manifest: existing };
  const paras = selectTopParagraphs(kana.paragraphs);
  if (!paras.length) throw new Error('no top-page paragraphs to read');

  const log = opts.log ?? (() => {});
  const dir = path.join(workDir, AUDIO_DIR);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.tmp-${process.pid}-${randomUUID().slice(0, 8)}`);
  fs.mkdirSync(tmp, { recursive: true });
  try {
    // Synthesis (sequential: the engine serialises internally; GPU RTF is far below realtime).
    const tSynth = Date.now();
    const parts: Buffer[] = [];
    const cues: AudioCue[] = [];
    let format: { sampleRate: number; channels: number; bitsPerSample: number } | null = null;
    let cursor = 0;
    for (const [i, p] of paras.entries()) {
      const wav = parseWav(await synthesizeParagraph(cfg.engine_url, voice.style_id, p.kana));
      if (!format) format = { sampleRate: wav.sampleRate, channels: wav.channels, bitsPerSample: wav.bitsPerSample };
      if (wav.sampleRate !== format.sampleRate || wav.channels !== format.channels || wav.bitsPerSample !== format.bitsPerSample) throw new Error(`paragraph ${p.index}: engine WAV format changed mid-work`);
      cues.push({ index: p.index, key: p.key, source: p.source, start: round3(cursor), end: round3(cursor + wav.duration) });
      parts.push(wav.pcm);
      cursor += wav.duration;
      if (i < paras.length - 1) {
        const silence = Buffer.alloc(Math.round(format.sampleRate * cfg.pause_sec) * format.channels * (format.bitsPerSample / 8));
        parts.push(silence);
        cursor += cfg.pause_sec;
      }
      log(`audio paragraph ${p.index} (${i + 1}/${paras.length}) ${wav.duration.toFixed(2)}s`);
    }
    const synthSec = (Date.now() - tSynth) / 1000;
    const wavPath = path.join(tmp, 'voice.wav');
    fs.writeFileSync(wavPath, writeWav(Buffer.concat(parts), format!));

    // Deterministic mix contract + encode.
    const tMix = Date.now();
    const mp3Tmp = path.join(tmp, AUDIO_FILE);
    const mix = await applyVoiceContract(wavPath, mp3Tmp, cfg.target_lufs, cfg.true_peak_max_dbtp, cfg.bitrate_kbps);
    const mixSec = (Date.now() - tMix) / 1000;
    const mp3 = fs.readFileSync(mp3Tmp);
    const mp3Path = path.join(dir, AUDIO_FILE);
    fs.writeFileSync(`${mp3Path}.tmp`, mp3); fs.renameSync(`${mp3Path}.tmp`, mp3Path);
    const manifest: AudioManifest = {
      schema: 'sfsh-audio/1', work_id: pub.work.work_id, voice: voiceName, style_id: voice.style_id,
      kana_source_hash: kana.source_hash, generated_at: new Date().toISOString(), duration: round3(cursor),
      pause_sec: cfg.pause_sec, file: AUDIO_FILE, sha256: sha256(mp3), paragraphs: paras.length, cues,
      mix: { input_i: mix.inputI, input_tp: mix.inputTp, gain_db: mix.gainDb, output_i: mix.outputI, output_tp: mix.outputTp },
      timings: { synth_sec: round3(synthSec), mix_sec: round3(mixSec), total_sec: round3((Date.now() - t0) / 1000) },
    };
    const manPath = path.join(dir, AUDIO_MANIFEST);
    fs.writeFileSync(`${manPath}.tmp`, JSON.stringify(manifest, null, 2) + '\n'); fs.renameSync(`${manPath}.tmp`, manPath);
    return { status: 'generated', manifest };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
