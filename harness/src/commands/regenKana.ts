import fs from 'node:fs';
import path from 'node:path';
import { paths } from '../paths.ts';
import { getModelPort } from '../model/index.ts';
import { generateWorkKana, type KanaDeps } from '../kana/generate.ts';
import { withDirLock } from '../publish/lock.ts';
import { liveJobFor } from '../job/regen.ts';
export const REGEN_KANA_USAGE = 'regen-kana (--work <id>|--all) [--dry-run] [--output-dir <dir>]';
export interface RegenKanaDeps extends KanaDeps { worksDir: string; jobsDir: string; logDir: string }
export async function regenKanaCommand(args: string[], deps?: RegenKanaDeps): Promise<number> {
  let work: string | undefined; let all = false; let dry = false; let output: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--all') all = true;
    else if (a === '--dry-run') dry = true;
    else if ((a === '--work' || a === '--output-dir') && args[i + 1] && !args[i + 1]!.startsWith('-')) {
      if (a === '--work') work = args[++i]; else output = path.resolve(args[++i]!);
    } else { console.error(`usage: sfsh ${REGEN_KANA_USAGE}`); return 2; }
  }
  if (all === !!work || (work && !/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(work))) { console.error(`usage: sfsh ${REGEN_KANA_USAGE}`); return 2; }
  if (!deps && process.env.NODE_TEST_CONTEXT && !dry) { console.error('regen-kana: real model calls refused under test runner'); return 2; }
  const worksDir = deps?.worksDir ?? paths.works;
  const jobsDir = deps?.jobsDir ?? paths.jobLogDir;
  const logDir = deps?.logDir ?? path.join(paths.root, 'logs/regen-kana');
  // Only existing work roots, never staging directories or arbitrary paths.
  const ids = work ? [work] : fs.readdirSync(worksDir).filter(id => /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(id) && fs.existsSync(path.join(worksDir, id, 'work.json'))).sort();
  let failed = false;
  let ports: KanaDeps | undefined = deps;
  for (const id of ids) {
    try {
      const dir = path.join(worksDir, id);
      if (!fs.realpathSync(dir).startsWith(fs.realpathSync(worksDir) + path.sep)) throw new Error('work escapes works root');
      const w = JSON.parse(fs.readFileSync(path.join(dir, 'work.json'), 'utf8'));
      if (w.publish_mode === 'Restricted') throw new Error('Restricted work; release it before regen');
      if (liveJobFor(jobsDir, id)) throw new Error('work has a running job');
      for (const rel of ['gen/public.json', 'nkg/nkg.json']) if (!fs.existsSync(path.join(dir, rel))) throw new Error(`missing ${rel}`);
      const target = output ? path.join(output, `${id}.kana.json`) : path.join(dir, 'gen/kana.json');
      console.log(`[regen-kana ${id}] ${dry ? 'dry-run: ' : ''}${target}`);
      if (dry) continue;
      ports ??= { haiku: getModelPort('haiku'), luna: getModelPort('luna') };
      fs.mkdirSync(logDir, { recursive: true });
      const log = (s: string) => { fs.appendFileSync(path.join(logDir, `${id}.log`), `${new Date().toISOString()} ${s}\n`); deps?.log?.(s); };
      await withDirLock(path.join(logDir, `${id}.lock`), async () => {
        if (liveJobFor(jobsDir, id)) throw new Error('work has a running job');
        const m = await generateWorkKana(dir, { ...ports!, log }, target);
        log(`done paragraphs=${m.paragraphs.length} fallback=${m.paragraphs.filter(p => p.fallback).length} warnings=${m.warnings.length}`);
        console.log(`[regen-kana ${id}] done: ${m.paragraphs.length} paragraphs, ${m.paragraphs.filter(p => p.fallback).length} fallback`);
      }, 0);
    } catch (e) { failed = true; console.error(`[regen-kana ${id}] ${String(e)}`); }
  }
  return failed ? 3 : 0;
}
