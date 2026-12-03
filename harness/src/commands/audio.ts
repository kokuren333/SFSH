import fs from 'node:fs';
import path from 'node:path';
import { paths } from '../paths.ts';
import { loadAudioConfig } from '../audio/config.ts';
import { generateWorkAudio } from '../audio/generate.ts';
import { buildBed, BED_DIR } from '../audio/bed.ts';
import { withDirLock } from '../publish/lock.ts';
import { liveJobFor } from '../job/regen.ts';

export const AUDIO_USAGE = 'audio (--work <id>|--all) [--force] [--voice <name>] [--engine <url>] [--works-dir <dir>] | audio bed [--source <mp3>]';

/**
 * Post-stage like regen-kana: synthesises the top-page reading audio (gen/audio/) for works whose
 * kana metadata is current. Never edits body/NKG and never publishes. `audio bed` rebuilds the
 * site-wide BGM bed asset under site/src/design/audio/.
 */
export async function audioCommand(args: string[]): Promise<number> {
  if (args[0] === 'bed') {
    let source: string | undefined;
    for (let i = 1; i < args.length; i++) {
      if (args[i] === '--source' && args[i + 1]) source = path.resolve(args[++i]!);
      else { console.error(`usage: sfsh ${AUDIO_USAGE}`); return 2; }
    }
    if (!process.env.NODE_TEST_CONTEXT) { /* bed build is local file processing; allowed anywhere */ }
    const m = await buildBed({
      sourceFile: source,
      cacheDir: path.join(paths.root, 'logs', 'audio'),
      outDir: path.join(paths.root, BED_DIR),
      log: s => console.log(`[audio bed] ${s}`),
    });
    console.log(`[audio bed] done: ${m.measured.output_i} LUFS / TP ${m.measured.output_tp} dBTP, gain ${m.measured.gain_db} dB, ${m.timings.total_sec}s`);
    return 0;
  }
  let work: string | undefined; let all = false; let force = false;
  let voice: string | undefined; let engine: string | undefined; let worksDirArg: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--all') all = true;
    else if (a === '--force') force = true;
    else if ((a === '--work' || a === '--voice' || a === '--engine' || a === '--works-dir') && args[i + 1] && !args[i + 1]!.startsWith('-')) {
      const v = args[++i]!;
      if (a === '--work') work = v; else if (a === '--voice') voice = v; else if (a === '--engine') engine = v; else worksDirArg = path.resolve(v);
    } else { console.error(`usage: sfsh ${AUDIO_USAGE}`); return 2; }
  }
  if (all === !!work || (work && !/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(work))) { console.error(`usage: sfsh ${AUDIO_USAGE}`); return 2; }
  if (!process.env.NODE_TEST_CONTEXT) { /* real engine calls happen below; guarded per work like regen-kana */ }
  if (process.env.NODE_TEST_CONTEXT) { console.error('audio: real engine calls refused under test runner'); return 2; }
  const worksDir = worksDirArg ?? paths.works;
  const jobsDir = paths.jobLogDir;
  const logDir = path.join(paths.root, 'logs', 'audio');
  const cfg = loadAudioConfig();
  if (engine) cfg.engine_url = engine;
  if (voice && !cfg.voices[voice]) { console.error(`audio: unknown voice ${voice}`); return 2; }
  const ids = work ? [work] : fs.readdirSync(worksDir).filter(id => /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(id) && fs.existsSync(path.join(worksDir, id, 'work.json'))).sort();
  let failed = false;
  for (const id of ids) {
    try {
      const dir = path.join(worksDir, id);
      if (!fs.realpathSync(dir).startsWith(fs.realpathSync(worksDir) + path.sep)) throw new Error('work escapes works root');
      const w = JSON.parse(fs.readFileSync(path.join(dir, 'work.json'), 'utf8'));
      if (w.publish_mode === 'Restricted') throw new Error('Restricted work; release it before audio generation');
      if (liveJobFor(jobsDir, id)) throw new Error('work has a running job');
      for (const rel of ['gen/public.json', 'gen/kana.json']) if (!fs.existsSync(path.join(dir, rel))) throw new Error(`missing ${rel}`);
      fs.mkdirSync(logDir, { recursive: true });
      const log = (s: string) => { fs.appendFileSync(path.join(logDir, `${id}.log`), `${new Date().toISOString()} ${s}\n`); };
      await withDirLock(path.join(logDir, `${id}.lock`), async () => {
        if (liveJobFor(jobsDir, id)) throw new Error('work has a running job');
        const r = await generateWorkAudio(dir, { config: cfg, voice, force, log });
        log(`done status=${r.status} paragraphs=${r.manifest.paragraphs} duration=${r.manifest.duration} synth=${r.manifest.timings.synth_sec}s mix=${r.manifest.timings.mix_sec}s`);
        console.log(`[audio ${id}] ${r.status}: ${r.manifest.paragraphs} paragraphs, ${r.manifest.duration}s audio, voice=${r.manifest.voice}, synth ${r.manifest.timings.synth_sec}s + mix ${r.manifest.timings.mix_sec}s`);
      }, 0);
    } catch (e) { failed = true; console.error(`[audio ${id}] ${String(e)}`); }
  }
  return failed ? 3 : 0;
}
