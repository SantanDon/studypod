// @vitest-environment node
import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { formatRecoveryKey, generateRecoveryKey, hashRecoveryKey } from "../lib/recovery/recoveryKey";
import { verifyAccountRecoveryKey } from "../../backend/src/services/recoveryVerifier.js";

it("accepts the raw signup key and its printed form", async () => {
  const raw = generateRecoveryKey();
  const stored = await hashRecoveryKey(raw);
  expect(await verifyAccountRecoveryKey(raw, stored)).toBe(true);
  expect(await verifyAccountRecoveryKey(formatRecoveryKey(raw).toUpperCase(), stored)).toBe(true);
  expect(await verifyAccountRecoveryKey(generateRecoveryKey(), stored)).toBe(false);
  expect(await verifyAccountRecoveryKey("-" + raw, stored)).toBe(false);
});

it("rejects incomplete or unrecognized stored records", async () => {
  const key = generateRecoveryKey();
  const stored = await hashRecoveryKey(key);
  const [, salt, digest] = stored.split(":");
  for (const value of [null, "", "wrong", "a".repeat(300), stored + ":more",
    "999999999:" + salt + ":" + digest, "100000:0:" + digest,
    "100000:" + salt + ":1", stored.replace(/:\d+,/, ":256,")]) {
    expect(await verifyAccountRecoveryKey(key, value)).toBe(false);
  }
});

it("keeps legacy recovery phrases usable", async () => {
  const hash = createHash("sha256").update("example phrase").digest("hex");
  expect(await verifyAccountRecoveryKey(" Example phrase ", hash)).toBe(true);
  expect(await verifyAccountRecoveryKey("another phrase", hash)).toBe(false);
  expect(await verifyAccountRecoveryKey("", hash)).toBe(false);
});
