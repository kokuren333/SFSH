/** A20 extensions are outside legacy add/weights/hints; old parsers ignore them. */
import { loadGenreProfiles } from '../nkg/modules.ts';
import { readJson } from '../nkg/io.ts';
import { FRAMES, type FramePlan } from './frames.ts';
import type { BudgetState } from './types.ts';
import type { StageContext } from '../job/context.ts';
export interface SpecialistResearch {
  budget: { searches: number; fetches: number };
  frames: Partial<FramePlan> & { factcheck: { cap: { searches: number; fetches: number } } };
  source_hints: string[];
  supplement_max_calls: number;
}
export function isSpecialist(workDir: string): boolean {
  const w = readJson<{kind?:string;specialist?:{field?:string}}>(workDir,'work.json',{});
  return w.kind === 'nonfiction' && !!w.specialist?.field;
}
export function specialistResearch(workDir: string): SpecialistResearch | null {
  if (!isSpecialist(workDir)) return null;
  const p = (loadGenreProfiles().profiles.specialist ?? {}) as unknown as Partial<SpecialistResearch>;
  // Extension fields are optional, including when reading a pre-A20 configuration.
  return {
    budget: p.budget ?? {searches:80,fetches:120},
    frames: {...p.frames, factcheck:p.frames?.factcheck ?? {cap:{searches:8,fetches:12}}},
    source_hints:p.source_hints ?? [],
    supplement_max_calls:p.supplement_max_calls ?? 6,
  };
}
export function applySpecialistBudget(workDir:string,budget:BudgetState):void {
  const p=specialistResearch(workDir);
  if(p)budget.limits={...budget.limits,...p.budget};
}
export function applySpecialistResearch(ctx: StageContext): void {
  const p = specialistResearch(ctx.workDir);
  if (!p) return;
  applySpecialistBudget(ctx.workDir,ctx.budget);
  ctx.frames = {...FRAMES, ...p.frames, ...ctx.frames};
}
