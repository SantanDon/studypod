// @vitest-environment node
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { randomBytes } from "node:crypto";
import { sql } from "drizzle-orm";
import jwt from "jsonwebtoken";

vi.mock("dotenv", () => ({ default: { config: vi.fn() } }));
vi.mock("../utils/logger.js", () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

let db, dbHelpers, router, auth, relay, sessionAllowed;
beforeAll(async () => {
  vi.stubEnv("JWT_SECRET", randomBytes(32).toString("hex"));
  vi.stubEnv("VERCEL", "");
  vi.stubEnv("STUDYPOD_EMPTY_PREVIEW", "false");
  vi.stubEnv("TURSO_DATABASE_URL", "file::memory:?cache=shared");
  vi.stubEnv("TURSO_AUTH_TOKEN", "");
  const database = await import("../db/database.js");
  db = await database.getDatabase();
  ({ dbHelpers, sessionAllowed } = database);
  auth = await import("../middleware/auth.js");
  ({ default: router } = await import("../routes/auth.js"));
  ({ hocuspocusServer: relay } = await import("../services/syncRelay.js"));
  for (const id of ["one", "two"]) {
    await dbHelpers.createUser(id, `${id}@example.test`, "unused");
  }
  await db.insert(database.schema.notebooks).values({ id: "book", userId: "one", title: "Test" });
  await db.insert(database.schema.notebookMembers).values({
    id: "membership", notebookId: "book", userId: "one", role: "owner",
  });
});

afterAll(() => {
  db?.$client.close();
  vi.unstubAllEnvs();
});

const pair = () => auth.generateSessionTokens("one", "one@example.test");

function response() {
  return {
    statusCode: 200, cookies: {}, cleared: [],
    status(code) { this.statusCode = code; return this; },
    cookie(name, value) { this.cookies[name] = value; },
    clearCookie(name) { this.cleared.push(name); },
    json(body) { this.body = body; },
  };
}

async function request(path, cookies, extra = {}) {
  const route = router.stack.find((layer) => layer.route?.path === path).route;
  const res = response();
  await route.stack.at(-1).handle({ headers: {}, cookies, ...extra }, res, (error) => { throw error; });
  return res;
}

async function access(cookies) {
  const res = response();
  const next = vi.fn();
  await auth.authenticateToken({ headers: {}, cookies }, res, next);
  expect(next).toHaveBeenCalledTimes(res.statusCode === 200 ? 1 : 0);
  return res.statusCode;
}

it("keeps one refresh winner and revokes the full session including renewed tokens", async () => {
  const first = pair(), otherDevice = pair();
  const results = await Promise.all([request("/refresh", first), request("/refresh", first)]);
  expect(results.map((r) => r.statusCode).sort()).toEqual([200, 401]);
  expect(results.find((r) => r.statusCode === 401).cleared).toEqual([]);
  const renewed = results.find((r) => r.statusCode === 200).cookies;
  expect(await access(renewed)).toBe(200);
  expect((await request("/refresh", first)).statusCode).toBe(401);
  for (let i = 0; i < 2; i++) {
    const result = await request("/signout", first);
    expect(result.statusCode).toBe(200);
    expect(result.cleared).toEqual(["accessToken", "refreshToken"]);
  }
  expect(await access(first)).toBe(401);
  expect(await access(renewed)).toBe(401);
  expect((await request("/refresh", renewed)).statusCode).toBe(401);
  expect(await access(otherDevice)).toBe(200);
  expect((await request("/refresh", otherDevice)).statusCode).toBe(200);
});

it("supports pre-upgrade sessions and isolates accounts with identical issue times", async () => {
  const iat = Math.floor(Date.now() / 1000) - 360;
  function legacy(userId) {
    const sign = (extra) => jwt.sign({ userId, iat, ...extra }, process.env.JWT_SECRET, { expiresIn: "1d" });
    return { accessToken: sign({}), refreshToken: sign({ type: "refresh" }) };
  }
  const a = legacy("one"), b = legacy("two");
  expect(await access(a)).toBe(200);
  const rotated = await request("/refresh", a);
  expect(rotated.statusCode).toBe(200);
  await request("/signout", { accessToken: a.accessToken, refreshToken: b.refreshToken });
  expect(await access(a)).toBe(401);
  expect(await access(rotated.cookies)).toBe(401);
  expect(await access(b)).toBe(200);
  expect((await request("/refresh", b)).statusCode).toBe(200);
});

it("rejects a pending refresh when logout commits after lookup but before rotation", async () => {
  const tokens = pair();
  const consume = dbHelpers.consumeRefresh;
  const interleave = vi.spyOn(dbHelpers, "consumeRefresh").mockImplementationOnce(async (...args) => {
    expect((await request("/signout", tokens)).statusCode).toBe(200);
    return consume(...args);
  });
  try {
    const result = await request("/refresh", tokens);
    expect(interleave).toHaveBeenCalledOnce();
    expect(result.statusCode).toBe(401);
    expect(result.cookies).toEqual({});
    expect(await access(tokens)).toBe(401);
  } finally {
    interleave.mockRestore();
  }
});

it("revokes from a refresh cookie alone or an authenticated bearer", async () => {
  const first = pair(), second = pair();
  await request("/signout", { refreshToken: first.refreshToken, accessToken: "unusable" });
  expect(await access(first)).toBe(401);
  await request("/signout", {}, { headers: { authorization: `Bearer ${second.accessToken}` } });
  expect((await request("/refresh", second)).statusCode).toBe(401);
});

it("ignores unsigned claims and MFA challenges, and never reports success on write failure", async () => {
  const tokens = pair();
  const { sid, userId } = jwt.decode(tokens.accessToken);
  const mfa = jwt.sign({ sid, userId, purpose: "mfa_verification" }, process.env.JWT_SECRET);
  await request("/signout", { accessToken: mfa, refreshToken: "invalid" }, { body: { userId, sid } });
  expect(await access(tokens)).toBe(200);
  const write = vi.spyOn(dbHelpers, "revokeSessions").mockRejectedValueOnce(new Error("offline"));
  try {
    const failure = await request("/signout", tokens);
    expect(failure.statusCode).toBe(503);
    expect(failure.cleared).toEqual([]);
  } finally {
    write.mockRestore();
  }
  await request("/signout", tokens);
  expect(await access(tokens)).toBe(401);
});

it("enforces sign-out on sync auth, token updates and matching in-process sockets", async () => {
  const tokens = pair(), otherDevice = pair();
  const { onAuthenticate, onTokenSync } = relay.configuration;
  const data = { documentName: "book", token: tokens.accessToken };
  const context = await onAuthenticate(data);
  await onTokenSync({ ...data, context });
  const second = await onAuthenticate({ ...data, token: otherDevice.accessToken });
  await expect(onTokenSync({ ...data, context: second })).rejects.toThrow();
  await expect(onAuthenticate({ ...data, token: tokens.refreshToken })).rejects.toThrow();
  const match = { context, close: vi.fn() }, other = { context: second, close: vi.fn() };
  relay.documents.set("book", { getConnections: () => [match, other] });
  try {
    await request("/signout", tokens);
    expect(match.close).toHaveBeenCalledOnce();
    expect(other.close).not.toHaveBeenCalled();
    await expect(onAuthenticate(data)).rejects.toThrow();
    await expect(onTokenSync({ ...data, context })).rejects.toThrow();
  } finally {
    relay.documents.delete("book");
  }
});

it("uses an indexed session check and removes at most 64 stale markers per insertion", async () => {
  const plan = await db.all(sql`EXPLAIN QUERY PLAN SELECT id FROM users
    WHERE id = 'one' AND ${sessionAllowed("one", "example")}`);
  expect(plan.some((row) => /SEARCH session_revocations USING .*INDEX/.test(row.detail))).toBe(true);
  await dbHelpers.revokeSessions("cleanup", Array.from({ length: 70 }, (_, i) => String(i)));
  await db.run(sql`UPDATE session_revocations SET expires_at = 1 WHERE user_id = 'cleanup'`);
  await dbHelpers.revokeSessions("cleanup", ["live"]);
  const rows = await db.all(sql`SELECT session_id FROM session_revocations WHERE user_id = 'cleanup'`);
  expect(rows).toHaveLength(7);
  expect(rows.some((row) => row.session_id === "live")).toBe(true);
});
