import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { loadAudioConfig, type AudioConfig } from './config.ts';
import { measureLoudness, runTool } from './generate.ts';

/**
 * The site-wide BGM bed: one shared track, built once from Glass Weather (Ren's BiimSlideMaker repo)
 * and committed under site/src/design/audio/. Deterministic recipe (all static processing):
 *   seamless loop (2 s equal-power crossfade of the tail into the head) → HPF 90 Hz →
 *   −3 dB bell at 2.5 kHz (Q 0.8, ≈1.72 octaves) → static gain to the bed target (−31 LUFS,
 *   i.e. the voice contract's −16 LUFS minus 15 dB) → MP3 64 kbps stereo.
 * The player only toggles this element's playback; the level lives in the file, never in per-work mixes.
 */
export const BED_OUT = 'assets/audio/bed.mp3';
export const BED_DIR = path.join('site', 'src', 'design', 'audio');

export interface BedManifest {
  schema: 'sfsh-audio-asset/1';
  generated_at: string;
  source: string;
  recipe: { loop_crossfade_sec: number; hpf_hz: number; bell: { freq_hz: number; gain_db: number; width_octaves: number }; target_lufs: number };
  measured: { input_i: number; input_tp: number; gain_db: number; output_i: number; output_tp: number; duration: number };
  timings: { total_sec: number };
  files: { out: string; sha256: string }[];
}

const sha256 = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const round2 = (n: number) => Math.round(n * 100) / 100;

async function probeDuration(file: string): Promise<number> {
  const { stdout } = await runTool('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file]);
  const d = Number(stdout.trim());
  if (!Number.isFinite(d) || d <= 4) throw new Error(`cannot probe duration of ${file}`);
  return d;
}

export interface BuildBedOptions { config?: AudioConfig; sourceFile?: string; cacheDir: string; outDir: string; log?: (s: string) => void }

export async function buildBed(opts: BuildBedOptions): Promise<BedManifest> {
  const t0 = Date.now();
  const cfg = opts.config ?? loadAudioConfig();
  const log = opts.log ?? (() => {});
  fs.mkdirSync(opts.cacheDir, { recursive: true });
  let source = opts.sourceFile;
  if (!source) {
    source = path.join(opts.cacheDir, 'glass-weather.mp3');
    if (!fs.existsSync(source)) {
      log(`downloading bed source: ${cfg.bed_source_url}`);
      const res = await fetch(cfg.bed_source_url);
      if (!res.ok) throw new Error(`bed source download failed: ${res.status}`);
      fs.writeFileSync(source, Buffer.from(await res.arrayBuffer()));
    }
  }
  const L = await probeDuration(source);
  const loopWav = path.join(opts.cacheDir, 'bed-loop.wav');
  // Seamless loop: [crossfade(tail 2s → head 2s)] + [0 .. L−2s]. Played on repeat, the wrap from the
  // body's end (source L−2) into the crossfade (which starts as the source tail) is continuous.
  const fc = [
    `[0:a]atrim=start=0:end=2,asetpts=PTS-STARTPTS[head]`,
    `[0:a]atrim=start=${(L - 2).toFixed(3)}:end=${L.toFixed(3)},asetpts=PTS-STARTPTS[tail]`,
    `[tail][head]acrossfade=d=2:c1=qsin:c2=qsin[x]`,
    `[0:a]atrim=start=0:end=${(L - 2).toFixed(3)},asetpts=PTS-STARTPTS[body]`,
    `[x][body]concat=n=2:v=0:a=1,highpass=f=90,equalizer=f=2500:width_type=o:width=1.72:g=-3[out]`,
  ].join(';');
  await runTool('ffmpeg', ['-hide_banner', '-y', '-i', source, '-filter_complex', fc, '-map', '[out]', loopWav]);
  const before = await measureLoudness(loopWav);
  let gain = cfg.bed_target_lufs - before.i;
  if (before.tp + gain > cfg.true_peak_max_dbtp) gain = cfg.true_peak_max_dbtp - before.tp;
  gain = round2(gain);
  fs.mkdirSync(opts.outDir, { recursive: true });
  const outFile = path.join(opts.outDir, 'bed.mp3');
  await runTool('ffmpeg', ['-hide_banner', '-y', '-i', loopWav, '-af', `volume=${gain}dB`, '-codec:a', 'libmp3lame', '-b:a', '64k', '-ac', '2', '-ar', '48000', outFile]);
  const after = await measureLoudness(outFile);
  const duration = await probeDuration(outFile);
  const manifest: BedManifest = {
    schema: 'sfsh-audio-asset/1', generated_at: new Date().toISOString(), source: cfg.bed_source_url,
    recipe: { loop_crossfade_sec: 2, hpf_hz: 90, bell: { freq_hz: 2500, gain_db: -3, width_octaves: 1.72 }, target_lufs: cfg.bed_target_lufs },
    measured: { input_i: before.i, input_tp: before.tp, gain_db: gain, output_i: after.i, output_tp: after.tp, duration: round2(duration) },
    timings: { total_sec: round2((Date.now() - t0) / 1000) },
    files: [{ out: BED_OUT, sha256: sha256(fs.readFileSync(outFile)) }],
  };
  fs.writeFileSync(path.join(opts.outDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  return manifest;
}
