// @vitest-environment node
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { migrate } from "drizzle-orm/libsql/migrator";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { previewBootstrap } from "./previewBootstrap.js";
import { checkStorageSchema } from "./storageReadiness.js";
import { createReadinessCheck } from "../utils/readiness.js";
import { createPodcastRepository } from "../services/podcastRepository.js";
import { createPodcastChunkRepository } from "../services/podcastChunkRepository.js";

// Keep the application connection and its environment out of the fixture.
vi.mock("./database.js", () => ({ getDatabase: vi.fn() }));

const preview = { RENDER: "true", STUDYPOD_EMPTY_PREVIEW: "true",
  TURSO_DATABASE_URL: "libsql://studypod-preview-example.turso.io" };
const migrationsFolder = fileURLToPath(new URL("./migrations", import.meta.url));
let client, baseline;

beforeEach(async () => {
  client = createClient({ url: "file::memory:" });
  baseline = vi.fn(() => migrate(drizzle(client), { migrationsFolder }));
  await previewBootstrap(preview, client, baseline);
  // Account fields added separately by runDatabaseInitialization.
  await client.executeMultiple(`
    ALTER TABLE users ADD COLUMN two_factor_secret text;
    ALTER TABLE users ADD COLUMN two_factor_enabled integer DEFAULT 0;
    ALTER TABLE users ADD COLUMN youtube_extractions_today integer DEFAULT 0;
    ALTER TABLE users ADD COLUMN last_extraction_reset integer;
  `);
});
afterEach(() => client.close());

test("a fresh preview is ready before the first upload with a single read-only query", async () => {
  await client.execute("PRAGMA query_only = ON");
  const execute = vi.fn(sql => client.execute(sql));
  const ready = createReadinessCheck(() => checkStorageSchema({ execute }));
  expect(await Promise.all([ready(), ready()])).toEqual([true, true]);
  expect(execute).toHaveBeenCalledTimes(1);
  expect(execute.mock.calls[0][0]).toMatch(/^\s*SELECT\b[\s\S]+LIMIT 0$/i);
  expect((await execute.mock.results[0].value).rows).toEqual([]);
});

test("only the opted-in preview bootstrap provisions missing audio tables on restart", async () => {
  await client.executeMultiple(`
    INSERT INTO users(id, email, password_hash) VALUES ('owner','test@example.invalid','fixture');
    INSERT INTO notebooks(id, user_id, title) VALUES ('book','owner','Reading');

  `);
  const getDatabase = async () => ({ $client: client });
  const repository = createPodcastRepository({ getDatabase });
  const sourceId = randomUUID(), podcastId = randomUUID();
  await client.execute({
    sql: "INSERT INTO sources(id,notebook_id,user_id,title,type,content) VALUES (?,'book','owner','Reading','text','Cedar trees are evergreen.')",
    args: [sourceId],
  });
  // Seed through the production writer: valid WAV, provenance, size and digest.
  const bytes = Buffer.alloc(44 + 1600 * 2);
  bytes.write("RIFF"); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write("WAVEfmt ", 8);
  bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(8000, 24); bytes.writeUInt32LE(16000, 28);
  bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34);
  bytes.write("data", 36); bytes.writeUInt32LE(bytes.length - 44, 40);
  for (let i = 0; i < 1600; i++) bytes.writeInt16LE(Math.round(Math.sin(i / 10) * 6000), 44 + i * 2);
  const saved = await repository.create("book", "owner", {
    id: podcastId, title: "Audio", duration: 0.2, sourceIds: [sourceId],
    script: { segments: [{ speaker: "Alex", text: "Cedar trees are evergreen." }] },
  }, bytes);
  await client.executeMultiple("DROP TABLE studio_podcast_chunks; DROP TABLE studio_podcast_uploads;");
  let now = 0;
  const ready = createReadinessCheck(() => checkStorageSchema(client), () => now);
  await client.execute("PRAGMA query_only = ON");
  expect(await ready()).toBe(false);
  await client.execute("PRAGMA query_only = OFF");
  await previewBootstrap(preview, client, baseline);
  now += 15000;
  expect(await ready()).toBe(true);
  const execute = vi.fn(sql => client.execute(sql));
  await previewBootstrap(preview, { execute }, baseline);
  expect(execute).toHaveBeenCalledTimes(1);
  expect(baseline).toHaveBeenCalledTimes(1);
  const chunks = createPodcastChunkRepository({ getDatabase, repository });
  expect(await chunks.read("book", "owner", podcastId, 0)).toEqual({ bytes, hash: saved.audio_sha256 });
  await expect(chunks.read("book", "other", podcastId, 0)).rejects.toMatchObject({
    code: "PODCAST_NOT_FOUND",
  });
});

test.each([
  "users", "notebooks", "notebook_members", "sources", "notes", "chat_messages",
  "studio_podcasts", "studio_podcast_uploads", "studio_podcast_chunks",
])("missing %s fails readiness without creating tables", async table => {
  await client.execute(`DROP TABLE ${table}`);
  await client.execute("PRAGMA query_only = ON");
  expect(await createReadinessCheck(() => checkStorageSchema(client))()).toBe(false);
  await expect(checkStorageSchema(client)).rejects.toThrow(/no such table/i);
});

test.each([
  ["users", "password_hash"], ["notebooks", "user_id"], ["sources", "content"],
  ["studio_podcasts", "audio_bytes"], ["studio_podcasts", "audio_sha256"],
  ["studio_podcast_uploads", "state"], ["studio_podcast_chunks", "bytes"],
])("incompatible %s.%s remains untouched and fails readiness", async (table, column) => {
  await client.execute(`ALTER TABLE ${table} RENAME COLUMN ${column} TO obsolete`);
  await client.execute("PRAGMA query_only = ON");
  await previewBootstrap(preview, client, baseline);
  await expect(checkStorageSchema(client)).rejects.toThrow(/no such column/i);
});
