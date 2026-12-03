/** Side tasks start at compose and do not hold the checking/build/publish lanes. */
import fs from 'node:fs';
import path from 'node:path';
import type { StageContext } from '../job/context.ts';
import { generateWorkKana } from './generate.ts';
import { loadKanaConfig } from './config.ts';
const pending = new Map<string, Promise<void>>();
export function startKana(ctx: StageContext): void {
  const config = loadKanaConfig();
  if (!config.enabled) return;
  // A conform repair may compose again: serialize generations of this work, not the job/publish.
  const prior = pending.get(ctx.workDir) ?? Promise.resolve();
  const task = prior.then(async () => {
    try {
      const result = await generateWorkKana(ctx.workDir, { haiku: ctx.haiku, luna: ctx.luna, config, jobId: ctx.jobId, log: ctx.log });
      ctx.log(`kana done: ${result.paragraphs.length} paragraphs; ${result.warnings.length} warnings`);
    } catch (e) {
      const warning = `kana generation failed (published without kana): ${String(e).slice(0, 500)}`;
      ctx.log(warning);
      try { fs.writeFileSync(path.join(ctx.workDir, 'gen/kana-warning.json'), JSON.stringify({ job_id: ctx.jobId, warning, at: ctx.now().toISOString() }) + '\n'); } catch { /* warning logging must not fail a job */ }
    }
  });
  pending.set(ctx.workDir, task);
  void task.finally(() => { if (pending.get(ctx.workDir) === task) pending.delete(ctx.workDir); });
}
/** Worker shutdown waits for outstanding side tasks after the publish lane has finished. */
export async function settleKana(): Promise<void> {
  while (pending.size) await Promise.allSettled([...pending.values()]);
}
