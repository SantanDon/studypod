import assert from "node:assert/strict";
import { createHash, pbkdf2Sync, randomBytes } from "node:crypto";
import test from "node:test";
import bcrypt from "bcryptjs";
import dotenv from "dotenv";
import { sql } from "drizzle-orm";
import { notebooks, users } from "../db/schema.js";

const digest = (value) => createHash("sha256").update(value).digest("hex");
const freshValue = () => randomBytes(32).toString("hex");

test("password recovery with an isolated in-memory library", async (t) => {
  // Avoid reading project credentials or accessing a configured database.
  t.mock.method(dotenv, "config", () => ({ parsed: {} }));
  Object.assign(process.env, {
    NODE_ENV: "test",
    LOG_LEVEL: "ERROR",
    VERCEL: "",
    STUDYPOD_EMPTY_PREVIEW: "false",
    TURSO_DATABASE_URL: "file::memory:?cache=shared",
    TURSO_AUTH_TOKEN: "",
    JWT_SECRET: freshValue(),
  });
  const { getDatabase, dbHelpers } = await import("../db/database.js");
  const { default: router } = await import("../routes/auth.js");
  const db = await getDatabase();
  t.after(() => db.$client.close());

  async function request(path, body) {
    const route = router.stack.find((layer) => layer.route?.path === path).route;
    const res = {
      statusCode: 200,
      status(code) { this.statusCode = code; return this; },
      json(payload) { this.body = payload; return this; },
      cookie() { assert.fail("Unexpected session cookie"); },
    };
    await route.stack.at(-1).handle({ body }, res, (error) => { throw error; });
    return res;
  }

  const email = "owner@example.invalid";
  const displayName = "Owner";
  const recoveryKey = freshValue();
  const salt = randomBytes(16);
  const derived = pbkdf2Sync(recoveryKey, salt, 100000, 32, "sha256");
  const recoveryHash = `100000:${[...salt]}:${[...derived]}`;
  const legacyPhrase = "synthetic phrase for a disposable account";
  const original = freshValue();
  const passwordHash = await bcrypt.hash(original, 4);
  await db.insert(users).values([
    { id: "owner", email, displayName, passwordHash, twoFactorEnabled: true,
      recoveryHash },
    { id: "other", email: "other@example.invalid", displayName: "Other", passwordHash,
      recoveryHash: digest(legacyPhrase) },
  ]);
  await db.insert(notebooks).values({ id: "book", userId: "owner", title: "Keep" });

  await t.test("legacy phrases still work for the matching account", async () => {
    const result = await request("/recover", {
      displayName: "Other",
      recoveryKey: legacyPhrase.toUpperCase(),
    });
    assert.equal(typeof result.body.resetToken, "string");
    assert.deepEqual(Object.keys(result.body), ["resetToken"]);
  });

  await t.test("unknown names and incorrect keys give the same error", async () => {
    for (const name of [displayName, "Unknown"]) {
      await assert.rejects(request("/recover", { displayName: name, recoveryKey: freshValue() }), {
        statusCode: 401,
        code: "INVALID_RECOVERY_KEY",
        message: "Invalid recovery credentials",
      });
    }
  });

  await t.test("expired tokens, malformed dates and unknown tokens cannot authorize a reset", async () => {
    const raw = freshValue();
    await dbHelpers.createRecoveryToken("old", "owner", digest(raw), new Date(Date.now() - 60000));
    assert.equal(await dbHelpers.resetPasswordWithRecoveryToken(digest(raw), "unused"), false);
    await db.run(sql`UPDATE recovery_tokens SET expires_at = 'invalid' WHERE id = 'old'`);
    assert.equal(await dbHelpers.resetPasswordWithRecoveryToken(digest(raw), "unused"), false);
    const result = await request("/reset-passphrase", { resetToken: freshValue(), newPassphrase: freshValue() });
    assert.equal(result.statusCode, 401);
    assert.ok((await dbHelpers.getUserById("owner")).passwordHash === passwordHash);
  });

  await t.test("a failed password update rolls back the token claim", async () => {
    const hash = digest(freshValue());
    await dbHelpers.createRecoveryToken("rollback", "owner", hash, new Date(Date.now() + 60000));
    await db.run(sql`CREATE TRIGGER fail_reset BEFORE UPDATE OF password_hash ON users
      BEGIN SELECT RAISE(ABORT, 'test failure'); END`);
    try {
      await assert.rejects(
        dbHelpers.resetPasswordWithRecoveryToken(hash, "unused"),
        (error) => error.cause?.message.includes("test failure"),
      );
    } finally {
      await db.run(sql`DROP TRIGGER fail_reset`);
    }
    const row = await db.get(sql`SELECT used FROM recovery_tokens WHERE id = 'rollback'`);
    assert.equal(row.used, 0);
    assert.ok((await dbHelpers.getUserById("owner")).passwordHash === passwordHash);
  });

  await t.test("only one reset succeeds, preserving the library and normal MFA sign-in", async () => {
    const recovery = await request("/recover", { displayName, recoveryKey });
    const { resetToken } = recovery.body;
    const password = freshValue();
    const attempt = () => request("/reset-passphrase", { resetToken, newPassphrase: password });
    const responses = await Promise.all([attempt(), attempt()]);
    assert.deepEqual(responses.map((res) => res.statusCode).sort(), [200, 401]);
    const success = responses.find((res) => res.statusCode === 200);
    assert.deepEqual(success.body, { success: true, requiresSignIn: true });
    const owner = await dbHelpers.getUserById("owner");
    assert.ok(owner.recoveryHash === recoveryHash);
    assert.ok((await dbHelpers.getUserById("other")).passwordHash === passwordHash);
    assert.equal((await dbHelpers.getNotebookById("book", "owner")).title, "Keep");
    await assert.rejects(request("/signin", { email, password: original }), { statusCode: 401 });
    for (const body of [{ email, password }, { displayName, passphrase: password }]) {
      assert.equal((await request("/signin", body)).body.mfaRequired, true);
    }
  });
});
