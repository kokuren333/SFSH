import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { PublicWork } from '../../../site/src/public-types.ts';
import { currentKana } from '../kana/generate.ts';
import { paths } from '../paths.ts';
import { withDirLock } from '../publish/lock.ts';
import { loadAudioConfig, type AudioConfig } from './config.ts';
import { currentAudio, generateWorkAudio } from './generate.ts';

/**
 * Post-publish audio follow-up (2026-12-03): a job's publish used to be the end of the line, so works
 * published by the pipeline went live WITHOUT reading audio — the 20-work audio rollout earlier that
 * day was a manual batch, and the next two Discord jobs (game-inazuma-irebun-2008,
 * game-ryuusei-no-rokkuman-pegasasu-reo-doragon-2006) shipped silent until Ren noticed. The worker's
 * publish lane now calls this after every successful publish: generate gen/audio for the just-published
 * works whose kana is current and whose audio is not, then republish ONCE so the audio goes live.
 *
 * Failure isolation is the contract: this function never throws. Any failure (engine down, a work's
 * synthesis, the follow-up republish) is logged and summarised; the works stay published without a
 * player (the site already degrades that way) and the generated audio, if any, rides the next publish.
 *
 * The TTS engine is an external dependency (HTTP API at cfg.engine_url; never bundled). If it is down
 * and cfg.engine_start_cmd is configured for this host, the follow-up starts it, waits for readiness,
 * and stops it again afterwards — only when it started it; an engine that was already running is left
 * running.
 */

const ENGINE_START_TIMEOUT_MS = 120_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 300);

async function probeEngine(url: string): Promise<boolean> {
  try {
    const r = await fetch(`${url.replace(/\/$/, '')}/speakers`, { signal: AbortSignal.timeout(3_000) });
    return r.ok;
  } catch {
    return false;
  }
}

function launchEngine(cmd: string): ChildProcess {
  const child = spawn(cmd, { shell: true, detached: true, stdio: 'ignore' });
  child.unref();
  return child;
}

export interface AudioFollowUpOptions {
  worksDir: string;
  workIds: string[];
  /** Republishes the whole site once (the caller's publish machinery, same gate as the main publish). */
  republish: () => Promise<{ ok: boolean; release_id: string | null; summary: string }>;
  config?: AudioConfig;
  log?: (s: string) => void;
  /** Per-work audio log/lock directory (default: <repo>/logs/audio, as in `sfsh audio`). */
  logDir?: string;
  /** Test seams (default: the real implementations). */
  generate?: typeof generateWorkAudio;
  probe?: (url: string) => Promise<boolean>;
  launch?: (cmd: string) => ChildProcess;
}

export async function followUpAudioAfterPublish(opts: AudioFollowUpOptions): Promise<{ summary: string }> {
  const log = opts.log ?? (() => {});
  const cfg = opts.config ?? loadAudioConfig();
  const generate = opts.generate ?? generateWorkAudio;
  const probe = opts.probe ?? probeEngine;
  const notes: string[] = [];
  const generated: string[] = [];
  const failed: string[] = [];

  // 1. Classify: only Public works with current kana and stale/missing audio need the engine.
  const targets: { id: string; dir: string }[] = [];
  for (const id of opts.workIds) {
    const dir = path.join(opts.worksDir, id);
    try {
      const w = JSON.parse(fs.readFileSync(path.join(dir, 'work.json'), 'utf8')) as { publish_mode?: string; audio_voice?: string };
      if (w.publish_mode === 'Restricted') {
        notes.push(`${id}: Restricted, skipped`);
        continue;
      }
      const pub = JSON.parse(fs.readFileSync(path.join(dir, 'gen/public.json'), 'utf8')) as PublicWork;
      const kanaRaw = JSON.parse(fs.readFileSync(path.join(dir, 'gen/kana.json'), 'utf8'));
      const kana = currentKana(pub, kanaRaw);
      if (!kana) {
        notes.push(`${id}: no current kana, skipped`);
        continue;
      }
      const cur = currentAudio(dir, kana);
      if (cur && cur.voice === (w.audio_voice ?? cfg.default_voice)) {
        notes.push(`${id}: audio current, skipped`);
        continue;
      }
      targets.push({ id, dir });
    } catch (e) {
      notes.push(`${id}: skipped (${msg(e)})`);
    }
  }
  if (!targets.length) return { summary: `audio: nothing to generate (${notes.join('; ') || 'no works'})` };

  // 2. Engine: use it if up; start it if this host configures a start command; otherwise fail soft.
  let started: ChildProcess | null = null;
  try {
    if (!(await probe(cfg.engine_url))) {
      if (!cfg.engine_start_cmd) {
        const s = `audio FAILED: engine unreachable at ${cfg.engine_url} and no engine_start_cmd configured; ${targets.map((t) => t.id).join(', ')} stay published without audio`;
        log(s);
        return { summary: s };
      }
      log(`audio: engine at ${cfg.engine_url} is down; starting it via engine_start_cmd`);
      started = (opts.launch ?? launchEngine)(cfg.engine_start_cmd);
      const t0 = Date.now();
      let up = false;
      while (Date.now() - t0 < ENGINE_START_TIMEOUT_MS) {
        if (await probe(cfg.engine_url)) {
          up = true;
          break;
        }
        await sleep(2_000);
      }
      if (!up) {
        const s = `audio FAILED: engine did not come up at ${cfg.engine_url} within ${ENGINE_START_TIMEOUT_MS / 1000}s; ${targets.map((t) => t.id).join(', ')} stay published without audio`;
        log(s);
        return { summary: s };
      }
      log('audio: engine is up');
    }

    // 3. Generate per work (the same per-work lock as `sfsh audio`), each failure isolated.
    const logDir = opts.logDir ?? path.join(paths.root, 'logs', 'audio');
    fs.mkdirSync(logDir, { recursive: true });
    for (const t of targets) {
      const wlog = (s: string) => {
        log(`audio ${t.id}: ${s}`);
        try {
          fs.appendFileSync(path.join(logDir, `${t.id}.log`), `${new Date().toISOString()} [post-publish] ${s}\n`);
        } catch {
          /* the log file is best-effort */
        }
      };
      try {
        await withDirLock(path.join(logDir, `${t.id}.lock`), async () => {
          const r = await generate(t.dir, { config: cfg, log: wlog });
          if (r.status === 'generated') generated.push(t.id);
          else notes.push(`${t.id}: ${r.status}`);
        }, 0);
      } catch (e) {
        failed.push(`${t.id}: ${msg(e)}`);
        wlog(`FAILED: ${msg(e)}`);
      }
    }
  } finally {
    if (started) {
      try {
        started.kill('SIGTERM');
        log('audio: stopped the engine instance started by this follow-up');
      } catch {
        /* already gone */
      }
    }
  }

  // 4. One follow-up republish if anything new was generated; its failure never unpublishes anything.
  if (generated.length) {
    try {
      const r = await opts.republish();
      if (r.ok) {
        return { summary: `audio: generated ${generated.join(', ')}; republished (release ${r.release_id})${failed.length ? `; FAILED: ${failed.join('; ')}` : ''}` };
      }
      return { summary: `audio: generated ${generated.join(', ')} but the follow-up republish FAILED (${r.summary}); the audio rides the next publish` };
    } catch (e) {
      return { summary: `audio: generated ${generated.join(', ')} but the follow-up republish threw (${msg(e)}); the audio rides the next publish` };
    }
  }
  if (failed.length) return { summary: `audio FAILED: ${failed.join('; ')} (works stay published without audio)` };
  return { summary: `audio: nothing generated (${notes.join('; ') || 'no detail'})` };
}
