/**
 * Post-publish audio follow-up (2026-12-03): after a successful publish the worker generates the
 * works' reading audio and republishes once. The follow-up must never throw and never unpublish:
 * engine down / stale kana / a synthesis failure only leaves the work published without a player.
 * These tests drive followUpAudioAfterPublish with injected generate/probe/republish seams — no real
 * engine, no real publish.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { PublicWork } from "../../site/src/public-types.ts";
import type { AudioConfig } from "../src/audio/config.ts";
import { followUpAudioAfterPublish } from "../src/audio/followup.ts";
import type { generateWorkAudio } from "../src/audio/generate.ts";
import { generateKana } from "../src/kana/generate.ts";
import type { ModelPort, ModelRequest } from "../src/model/types.ts";

const block = (id: string, paragraphs: string[], heading: string | null = null) => ({ id, paragraphs, heading, spoiler: 0, based_on: [], epistemic: "confirmed" });
const workFixture = () =>
  ({
    schema: "sfsh-public/1",
    work: { work_id: "sample", kind: "fiction" },
    pages: {
      overview: [block("o", ["湯川は話します。"])],
      synopsis: { intro: [block("i", ["導入です。"])], chapters: [{ id: "c", heading: "再会", blocks: [block("b", ["本文です。"])] }] },
    },
  }) as unknown as PublicWork;

function port(fn: (r: ModelRequest) => unknown | Promise<unknown>): ModelPort {
  return { port: "haiku", modelId: "haiku", call: async (r) => ({ output: await fn(r), modelId: "haiku", reportedModelId: "haiku", durationMs: 0, tokens: {} }) };
}

const CFG: AudioConfig = {
  engine_url: "http://127.0.0.1:9",
  engine_start_cmd: null,
  default_voice: "kokuren_3rd",
  voices: { kokuren_3rd: { style_id: 1 } },
  pause_sec: 0.5,
  bitrate_kbps: 24,
  target_lufs: -16,
  true_peak_max_dbtp: -1,
  bed_target_lufs: -31,
  bed_source_url: "",
};

async function seed(t: { after: (f: () => void) => void }, opts: { restricted?: boolean; withKana?: boolean; withAudio?: boolean } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sfsh-audio-followup-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const worksDir = path.join(root, "works");
  const dir = path.join(worksDir, "sample");
  fs.mkdirSync(path.join(dir, "gen"), { recursive: true });
  const w = workFixture();
  fs.writeFileSync(path.join(dir, "work.json"), JSON.stringify({ work_id: "sample", publish_mode: opts.restricted ? "Restricted" : "Public" }));
  fs.writeFileSync(path.join(dir, "gen/public.json"), JSON.stringify(w));
  const m = await generateKana(w, {}, { config: { enabled: true, concurrency: 2, retries: 1, review: false }, haiku: port(() => ({ kana: "かなです。" })) });
  if (opts.withKana !== false) fs.writeFileSync(path.join(dir, "gen/kana.json"), JSON.stringify(m));
  if (opts.withAudio) {
    const adir = path.join(dir, "gen/audio");
    fs.mkdirSync(adir, { recursive: true });
    const mp3 = Buffer.from("fake mp3 bytes");
    fs.writeFileSync(path.join(adir, "voice.mp3"), mp3);
    const manifest = {
      schema: "sfsh-audio/1",
      work_id: "sample",
      voice: "kokuren_3rd",
      style_id: 1,
      kana_source_hash: m.source_hash,
      generated_at: new Date().toISOString(),
      duration: 1,
      pause_sec: 0.5,
      file: "voice.mp3",
      sha256: createHash("sha256").update(mp3).digest("hex"),
      paragraphs: m.paragraphs.length,
      cues: m.paragraphs.map((p, i) => ({ index: i, key: p.key, source: p.source, start: 0, end: 1 })),
      mix: { input_i: -16, input_tp: -2, gain_db: 0, output_i: -16, output_tp: -2 },
      timings: { synth_sec: 0, mix_sec: 0, total_sec: 0 },
    };
    fs.writeFileSync(path.join(adir, "manifest.json"), JSON.stringify(manifest));
  }
  return { root, worksDir, logDir: path.join(root, "logs") };
}

const okRepublish = (counter: { n: number }) => async () => (counter.n++, { ok: true, release_id: "rel-9", summary: "pushed" });

test("generates for a work with current kana and republishes once", async (t) => {
  const { worksDir, logDir } = await seed(t);
  let genCalls = 0;
  const repub = { n: 0 };
  const r = await followUpAudioAfterPublish({
    worksDir,
    workIds: ["sample"],
    config: CFG,
    logDir,
    probe: async () => true,
    generate: (async () => (genCalls++, { status: "generated", manifest: null })) as unknown as typeof generateWorkAudio,
    republish: okRepublish(repub),
  });
  assert.equal(genCalls, 1);
  assert.equal(repub.n, 1);
  assert.match(r.summary, /audio: generated sample; republished \(release rel-9\)/);
});

test("engine down and no start command: failure is summarised, nothing is generated or republished", async (t) => {
  const { worksDir, logDir } = await seed(t);
  let genCalls = 0;
  const repub = { n: 0 };
  const r = await followUpAudioAfterPublish({
    worksDir,
    workIds: ["sample"],
    config: CFG,
    logDir,
    probe: async () => false,
    generate: (async () => (genCalls++, { status: "generated", manifest: null })) as unknown as typeof generateWorkAudio,
    republish: okRepublish(repub),
  });
  assert.equal(genCalls, 0);
  assert.equal(repub.n, 0);
  assert.match(r.summary, /audio FAILED: engine unreachable/);
});

test("no kana file: skipped by the existing rule, no republish", async (t) => {
  const { worksDir, logDir } = await seed(t, { withKana: false });
  const repub = { n: 0 };
  const r = await followUpAudioAfterPublish({
    worksDir,
    workIds: ["sample"],
    config: CFG,
    logDir,
    probe: async () => true,
    republish: okRepublish(repub),
  });
  assert.equal(repub.n, 0);
  assert.match(r.summary, /audio: nothing to generate/);
});

test("Restricted work: skipped, no republish", async (t) => {
  const { worksDir, logDir } = await seed(t, { restricted: true });
  const repub = { n: 0 };
  const r = await followUpAudioAfterPublish({
    worksDir,
    workIds: ["sample"],
    config: CFG,
    logDir,
    probe: async () => true,
    republish: okRepublish(repub),
  });
  assert.equal(repub.n, 0);
  assert.match(r.summary, /Restricted, skipped/);
});

test("audio already current: skipped without touching the engine or republish", async (t) => {
  const { worksDir, logDir } = await seed(t, { withAudio: true });
  let genCalls = 0;
  const repub = { n: 0 };
  const r = await followUpAudioAfterPublish({
    worksDir,
    workIds: ["sample"],
    config: CFG,
    logDir,
    probe: async () => {
      throw new Error("probe must not be called when nothing needs the engine");
    },
    generate: (async () => (genCalls++, { status: "generated", manifest: null })) as unknown as typeof generateWorkAudio,
    republish: okRepublish(repub),
  });
  assert.equal(genCalls, 0);
  assert.equal(repub.n, 0);
  assert.match(r.summary, /audio current, skipped/);
});

test("a synthesis failure is isolated: summarised, no republish, no throw", async (t) => {
  const { worksDir, logDir } = await seed(t);
  const repub = { n: 0 };
  const r = await followUpAudioAfterPublish({
    worksDir,
    workIds: ["sample"],
    config: CFG,
    logDir,
    probe: async () => true,
    generate: (async () => {
      throw new Error("synth boom");
    }) as unknown as typeof generateWorkAudio,
    republish: okRepublish(repub),
  });
  assert.equal(repub.n, 0);
  assert.match(r.summary, /audio FAILED: sample: synth boom/);
});

test("a failed follow-up republish is summarised, never thrown", async (t) => {
  const { worksDir, logDir } = await seed(t);
  const r = await followUpAudioAfterPublish({
    worksDir,
    workIds: ["sample"],
    config: CFG,
    logDir,
    probe: async () => true,
    generate: (async () => ({ status: "generated", manifest: null })) as unknown as typeof generateWorkAudio,
    republish: async () => ({ ok: false, release_id: null, summary: "push rejected" }),
  });
  assert.match(r.summary, /follow-up republish FAILED \(push rejected\)/);
});
