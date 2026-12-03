import fs from 'node:fs';
import path from 'node:path';
import { paths } from '../paths.ts';
export interface KanaConfig { enabled: boolean; concurrency: number; retries: number; review: boolean }
/** Separate optional object: no changes to legacy model/config enum values. Unknown keys/values are ignored. */
export function loadKanaConfig(file = path.join(paths.root, 'harness/config/kana.json')): KanaConfig {
  let c: Record<string, unknown> = {};
  try { c = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* optional settings */ }
  const integer = (v: unknown, fallback: number, max: number) => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= max ? v : fallback;
  return { enabled: c?.enabled !== false, concurrency: Math.max(1, integer(c?.concurrency, 4, 16)), retries: integer(c?.retries, 2, 5), review: c?.review === true };
}
