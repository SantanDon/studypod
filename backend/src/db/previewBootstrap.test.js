// @vitest-environment node
import { test, expect, vi } from "vitest";
import { previewBootstrap } from "./previewBootstrap.js";

const env = { RENDER: "true", STUDYPOD_EMPTY_PREVIEW: "true",
  TURSO_DATABASE_URL: "libsql://studypod-preview-example.turso.io" };

test("only initializes an empty preview, then skips on restart", async () => {
  const rows = [];
  const client = { execute: async () => ({ rows }) };
  const migrate = vi.fn();
  await previewBootstrap(env, client, migrate);
  rows.push({ name: "users" });
  await expect(previewBootstrap(env, client, migrate)).rejects.toThrow(/unfamiliar/);
  rows.push({ name: "__drizzle_migrations" });
  await expect(previewBootstrap(env, client, migrate)).rejects.toThrow(/unfamiliar/);
  rows.push({ name: "notebooks" });
  await previewBootstrap(env, client, migrate);
  expect(migrate).toHaveBeenCalledTimes(1);
});

test("allows a regional AWS preview endpoint", async () => {
  const migrate = vi.fn();
  await previewBootstrap({ ...env, TURSO_DATABASE_URL: "libsql://studypod-preview-example.aws-us-east-1.turso.io" },
    { execute: async () => ({ rows: [] }) }, migrate);
  expect(migrate).toHaveBeenCalledTimes(1);
});

test("rejects non-preview targets before querying them", async () => {
  const client = { execute: vi.fn() };
  for (const override of [{ RENDER: "false" }, { STUDYPOD_EMPTY_PREVIEW: "" },
    { TURSO_DATABASE_URL: "libsql://studypod-prod.turso.io" },
    { TURSO_DATABASE_URL: "libsql://studypod-preview-example.other.turso.io" },
    { TURSO_DATABASE_URL: env.TURSO_DATABASE_URL + ".example" }]) {
    await expect(previewBootstrap({ ...env, ...override }, client, vi.fn())).rejects.toThrow(/dedicated/);
  }
  expect(client.execute).not.toHaveBeenCalled();
});
