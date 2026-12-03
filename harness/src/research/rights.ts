/**
 * Rights status of a work, as recorded in work.json by S0 identification (the deterministic rule is
 * decideRights in research/identify/decide.ts). The research stages consult this for the PD rule
 * (Ren 2026-12-03): a work judged public domain may be researched from its original full text
 * (Aozora Bunko / Project Gutenberg / Wikisource / archive.org) as a primary source. Works with no
 * recorded judgment, or a judgment of in_copyright / unknown, keep the previous behaviour exactly.
 */
import fs from "node:fs";
import path from "node:path";

export interface WorkRights {
  state: string;
  copyright_status: "in_copyright" | "public_domain" | "unknown";
  holder_policy_note: string;
  source_ids: string[];
  /** Basis of the copyright_status judgment (e.g. verified creator death years + the 70-year term). */
  basis?: string;
}

export function readWorkRights(workDir: string): WorkRights | null {
  try {
    const w = JSON.parse(fs.readFileSync(path.join(workDir, "work.json"), "utf8")) as { rights?: Partial<WorkRights> | null };
    const r = w.rights;
    if (!r || typeof r !== "object") return null;
    return {
      state: typeof r.state === "string" ? r.state : "unchecked",
      copyright_status: r.copyright_status === "public_domain" || r.copyright_status === "in_copyright" ? r.copyright_status : "unknown",
      holder_policy_note: typeof r.holder_policy_note === "string" ? r.holder_policy_note : "",
      source_ids: Array.isArray(r.source_ids) ? r.source_ids.filter((s): s is string => typeof s === "string") : [],
      ...(typeof r.basis === "string" ? { basis: r.basis } : {}),
    };
  } catch {
    return null;
  }
}

export function isPublicDomainWork(workDir: string): boolean {
  return readWorkRights(workDir)?.copyright_status === "public_domain";
}
