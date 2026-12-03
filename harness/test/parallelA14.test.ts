import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { acquireModelSlot, heldSlots, withModelSlot } from "../src/model/slots.ts";
import { reviewBatchSize } from "../src/research/claimReview.ts";
import { parseParallelConfig, resolveAutoGlobalModelCalls, stageWidth } from "../src/util/parallel.ts";
import { parseConcurrency, resolveAutoConcurrency } from "../src/queue/workerConfig.ts";
import { pool } from "../src/util/pool.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("A14 pool: width honoured; on failure no new item starts and in-flight calls settle before the throw", async () => {
  let inFlight = 0;
  let peak = 0;
  await pool([...Array(10).keys()], 4, async () => {
    inFlight++;
    peak = Math.max(peak, inFlight);
    await sleep(5);
    inFlight--;
  });
  assert.equal(peak, 4);

  const started: number[] = [];
  const finished: number[] = [];
  await assert.rejects(
    pool([0, 1, 2, 3, 4, 5], 3, async (x) => {
      started.push(x);
      if (x === 0) throw new Error("boom");
      await sleep(20);
      finished.push(x);
    }),
    /boom/,
  );
  assert.deepEqual(started.sort(), [0, 1, 2], "nothing new starts after the failure");
  assert.deepEqual(finished.sort(), [1, 2], "the calls in flight finished before the error surfaced");
});

test("A14 model slots: global cap shared through slot dirs; stale slot of a dead pid is taken over", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sfsh-slots-"));
  try {
    let inFlight = 0;
    let peak = 0;
    await Promise.all(
      [...Array(7).keys()].map(() =>
        withModelSlot(
          async () => {
            inFlight++;
            peak = Math.max(peak, inFlight);
            assert.ok(heldSlots(root).length <= 3);
            await sleep(15);
            inFlight--;
          },
          { cap: 3, root },
        ),
      ),
    );
    assert.equal(peak, 3);
    assert.equal(heldSlots(root).length, 0, "all slots released");

    // a slot held by a process that no longer exists (another sfsh process killed) does not block forever
    fs.mkdirSync(path.join(root, "slot-0"));
    fs.writeFileSync(path.join(root, "slot-0", "owner"), "999999:dead", "utf8");
    const release = await acquireModelSlot({ cap: 1, root });
    assert.equal(heldSlots(root)[0]!.owner!.split(":")[0], String(process.pid));
    release();
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("A14 parallel config: defaults, per-stage override, invalid values rejected", () => {
  const c = parseParallelConfig({ global_model_calls: 8, stage_width_default: 6, stages: { nkg_review: 4 } });
  assert.equal(stageWidth("nkg_review", c), 4);
  assert.equal(stageWidth("claims", c), 6);
  assert.equal(parseParallelConfig({}).global_model_calls, 6);
  assert.throws(() => parseParallelConfig({ global_model_calls: 0 }), /global_model_calls/);
  assert.throws(() => parseParallelConfig({ stages: { bogus: 2 } }), /unknown stage key/);
  assert.throws(() => parseParallelConfig({ stages: { claims: 2.5 } }), /stages.claims/);
});

test("A14 claim review batch size fills the width (40..120 per batch)", () => {
  assert.equal(reviewBatchSize(318, 6), 53);
  assert.equal(reviewBatchSize(30, 6), 40);
  assert.equal(reviewBatchSize(1000, 6), 120);
  assert.equal(reviewBatchSize(318, 3), 106);
});

const GB = 1024 ** 3;
const BIG_HOST = { cores: 32, totalMemBytes: 123 * GB }; // ai-server

test("auto concurrency (2026-12-03): numeric values pass through unchanged", () => {
  assert.equal(parseConcurrency(3, "test", BIG_HOST), 3);
  assert.equal(parseConcurrency(16, "test", BIG_HOST), 16);
  assert.throws(() => parseConcurrency(17, "test", BIG_HOST), /max_concurrent_jobs/);
  assert.throws(() => parseConcurrency("wide", "test", BIG_HOST), /max_concurrent_jobs/);
  const c = parseParallelConfig({ global_model_calls: 8, stage_width_default: 5, stages: { write: 4 } }, "test", BIG_HOST);
  assert.equal(c.global_model_calls, 8);
  assert.equal(c.stage_width_default, 5);
  assert.equal(c.stages.write, 4);
});

test("auto concurrency: ai-server host resolves to jobs 16 / global 64 / stages 64", () => {
  assert.equal(resolveAutoConcurrency(BIG_HOST), 16);
  assert.equal(parseConcurrency("auto", "test", BIG_HOST), 16);
  assert.equal(resolveAutoGlobalModelCalls(BIG_HOST), 64);
  const c = parseParallelConfig({ global_model_calls: "auto", stage_width_default: "auto", stages: { write: "auto", search: "auto" } }, "test", BIG_HOST);
  assert.equal(c.global_model_calls, 64);
  assert.equal(c.stage_width_default, 64);
  assert.equal(c.stages.write, 64);
  assert.equal(stageWidth("search", c), 64);
});

test("auto concurrency: small hosts hit the floors, tiny hosts still get 1", () => {
  const small = { cores: 4, totalMemBytes: 8 * GB };
  assert.equal(resolveAutoConcurrency(small), 4); // clamp(floor(4/2),4,16); mem term 4
  assert.equal(resolveAutoGlobalModelCalls(small), 8); // cpu term 12, but mem guard floor(4GB/512MB)=8 binds
});

test("auto concurrency: memory guard binds when RAM is scarce", () => {
  const ramStarved = { cores: 64, totalMemBytes: 4 * GB };
  assert.equal(resolveAutoConcurrency(ramStarved), 2); // floor(4GB*0.5/1GB)
  assert.equal(resolveAutoGlobalModelCalls(ramStarved), 4); // floor(4GB*0.5/512MB)
  const tiny = { cores: 1, totalMemBytes: 256 * 1024 ** 2 };
  assert.equal(resolveAutoConcurrency(tiny), 1);
  assert.equal(resolveAutoGlobalModelCalls(tiny), 1);
  const c = parseParallelConfig({ global_model_calls: "auto", stage_width_default: "auto" }, "test", ramStarved);
  assert.equal(c.global_model_calls, 4);
  assert.equal(c.stage_width_default, 4, "stage auto never exceeds the resolved global cap");
});
