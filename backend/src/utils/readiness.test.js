// @vitest-environment node
import { test } from "vitest";
import assert from "node:assert/strict";
import { createReadinessCheck } from "./readiness.js";

test("coalesces checks and detects database outage and recovery", async () => {
  let calls = 0;
  let now = 0;
  const check = createReadinessCheck(async () => {
    calls++;
    if (calls === 2) throw new Error("unavailable");
  }, () => now);
  assert.deepEqual(await Promise.all([check(), check()]), [true, true]);
  assert.equal(calls, 1);
  now += 15000;
  assert.equal(await check(), false);
  now += 15000;
  assert.equal(await check(), true);
});

test("a hanging database fails readiness", async () => {
  const check = createReadinessCheck(() => new Promise(() => {}), Date.now, 10);
  assert.equal(await check(), false);
});
