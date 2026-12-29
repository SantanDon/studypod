// @vitest-environment node
import { randomBytes, randomUUID } from "node:crypto";
import express from "express";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

vi.mock("dotenv", () => ({ default: { config: vi.fn() } }));
vi.mock("../utils/logger.js", () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

// Same in-memory database and direct Express dispatch as sessionRevocation and
// notebookApi. Exercise real authorization and repository queries together.
const api = express.Router();
const actors = { anonymous: {} };
const offline = vi.fn(async () => { throw new Error("Unexpected network request"); });
const book = "/api/notebooks/book";
const sourceId = randomUUID();
const podcastId = randomUUID();
let db, auth, dbHelpers, documentId;

function dispatch(actor, url, method = "GET", body = {}) {
  const { headers, cookies } = actors[actor];
  return new Promise((resolve, reject) => {
    const req = {
      method, url, originalUrl: url, body, headers: { ...headers }, cookies: { ...cookies },
      query: Object.fromEntries(new URL(url, "http://offline.invalid").searchParams),
    };
    const res = {
      statusCode: 200,
      headers: {},
      status(code) { this.statusCode = code; return this; },
      set(values) { Object.assign(this.headers, values); return this; },
      setHeader(name, value) { this.headers[name] = value; },
      clearCookie() {},
      json(value) { resolve({ status: this.statusCode, body: value, headers: this.headers }); },
      send(value) { this.json(value); },
    };
    api.handle(req, res, error => reject(error || new Error("Unmatched route " + url)));
  });
}

async function agent(name, scopes) {
  const key = "spm_" + randomBytes(24).toString("hex");
  await dbHelpers.createApiKey(name, "owner", auth.hashApiKey(key), "test", name, JSON.stringify(scopes), ["book"]);
  actors[name] = { headers: { authorization: "Bearer " + key } };
}

// A fifth of a second of synthetic 8 kHz mono PCM, with no speech provider.
function sampleWav() {
  const bytes = Buffer.alloc(3244);
  bytes.write("RIFF");
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.write("WAVEfmt ", 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(8000, 24);
  bytes.writeUInt32LE(16000, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write("data", 36);
  bytes.writeUInt32LE(bytes.length - 44, 40);
  for (let i = 44; i < bytes.length; i += 2) bytes.writeInt16LE(Math.round(Math.sin(i / 20) * 4000), i);
  return bytes;
}

beforeAll(async () => {
  vi.stubGlobal("fetch", offline);
  vi.stubEnv("JWT_SECRET", randomBytes(32).toString("hex"));
  vi.stubEnv("VERCEL", "");
  vi.stubEnv("STUDYPOD_EMPTY_PREVIEW", "false");
  vi.stubEnv("TURSO_DATABASE_URL", "file::memory:?cache=shared");
  vi.stubEnv("TURSO_AUTH_TOKEN", "");
  const database = await import("../db/database.js");
  db = await database.getDatabase();
  ({ dbHelpers } = database);
  auth = await import("../middleware/auth.js");
  api.use("/api/notebooks", (await import("../routes/notebookApi.js")).default);
  api.use("/api/auth", (await import("../routes/auth.js")).default);
  api.use("/api/agent", (await import("../routes/agent.js")).default);

  for (const id of ["owner", "editor", "other"]) {
    const email = id + "@example.test";
    await dbHelpers.createUser(id, email, "unused");
    actors[id] = { cookies: auth.generateSessionTokens(id, email) };
  }
  await dbHelpers.createNotebook("book", "owner", "Cedar notebook");
  await dbHelpers.createNotebook("private", "owner", "Unshared notebook");
  await db.insert(database.schema.notebookMembers).values({
    id: "membership", notebookId: "book", userId: "editor", role: "editor",
  });
  await dbHelpers.createSource(sourceId, "book", "owner", "Cedar source", "text", "Cedar passage");
  await dbHelpers.createNote("note", "book", "owner", "Cedar note");
  await dbHelpers.createChatMessage("message", "book", "owner", "user", "Cedar question");
  const { createDocument } = await import("../services/documentRepository.js");
  const document = await createDocument({
    notebookId: "book", userId: "owner", title: "Cedar paper", content: "Cedar attachment",
  });
  documentId = document.id;
  const { podcastRepository } = await import("../services/podcastRepository.js");
  await podcastRepository.create("book", "owner", {
    id: podcastId, title: "Cedar audio", duration: 0.2, sourceIds: [sourceId],
    script: { title: "Cedar audio", segments: [{ speaker: "Alex", text: "Cedar trees are evergreen." }] },
  }, sampleWav());
  await db.$client.execute(`INSERT INTO agent_uploads
    (id, user_id, notebook_id, file_name, file_size, mime_type, file_path)
    VALUES ('queued', 'owner', 'book', 'Cedar.txt', 5, 'text/plain', 'synthetic')`);
  await agent("reader", [
    "notebooks:read", "sources:read", "notes:read", "chat:readonly", "documents:read", "uploads:read",
  ]);
  await agent("limited", ["notebooks:read"]);
});

afterAll(() => {
  db?.$client.close();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  expect(offline.mock.calls.length).toBe(0);
});

const roles = ["owner", "editor", "other", "anonymous", "reader", "limited"];
const shared = [200, 200, 404, 401, 200, 403];
const privateAudio = [200, 404, 404, 401, 403, 403];
const pending = "/api/agent/pending-uploads?notebookId=book";
const download = () => book + "/documents/" + documentId + "/export?format=txt";

for (const [name, path, marker, statuses] of [
  ["notebook", () => book, "Cedar notebook", [200, 200, 404, 401, 200, 200]],
  ["sources", () => book + "/sources", "Cedar source", shared],
  ["source content", () => book + "/sources/" + sourceId + "/content", "Cedar passage", shared],
  ["notes", () => book + "/notes", "Cedar note", shared],
  ["chat", () => book + "/messages", "Cedar question", shared],
  ["document", () => book + "/documents/" + documentId, "Cedar attachment", shared],
  ["attachment", download, "Cedar attachment", [200, 200, 404, 401, 403, 403]],
  ["podcast list", () => book + "/studio/podcasts", "Cedar audio", privateAudio],
  ["podcast audio", () => book + "/studio/podcasts/" + podcastId + "/audio", null, privateAudio],
  ["pending uploads", () => pending, "Cedar.txt", [200, 200, 200, 401, 200, 403]],
]) {
  roles.forEach((role, i) => {
    it(name + " as " + role, async () => {
      const { status, body, headers } = await dispatch(role, path());
      expect(status).toBe(statuses[i]);
      if (status !== 200) {
        expect(Buffer.isBuffer(body)).toBe(false);
        expect(JSON.stringify(body)).not.toContain("Cedar");
      } else if (name === "pending uploads" && ["editor", "other"].includes(role)) {
        expect(body.pendingUploads).toEqual([]);
      } else if (name === "podcast audio") {
        expect(body).toEqual(sampleWav());
      } else {
        if (name === "attachment") expect(headers["Content-Disposition"]).toMatch(/^attachment/);
        expect(Buffer.isBuffer(body) ? body.toString() : JSON.stringify(body)).toContain(marker);
      }
    });
  });
}

it.each([["other", 404], ["reader", 403]])("preserves data after denied writes by %s", async (role, denied) => {
  expect((await dispatch(role, book + "/notes", "POST", { content: "Unapproved" })).status).toBe(denied);
  expect((await dispatch(role, book + "/messages", "DELETE")).status).toBe(denied);
  expect((await dispatch(role, book + "/sources/" + sourceId, "DELETE")).status).toBe(denied);
  const notes = await dispatch("owner", book + "/notes");
  expect(notes.status).toBe(200);
  expect(notes.body).toMatchObject([{ content: "Cedar note" }]);
  expect(JSON.stringify((await dispatch("owner", book + "/messages")).body)).toContain("Cedar question");
  expect(JSON.stringify((await dispatch("owner", book + "/sources")).body)).toContain("Cedar source");
});

it("confines the editor and reader to the shared or granted notebook", async () => {
  const path = "/api/notebooks/private";
  expect((await dispatch("owner", path)).status).toBe(200);
  expect((await dispatch("editor", path)).status).toBe(404);
  expect((await dispatch("reader", path)).status).toBe(403);
  expect((await dispatch("reader", path + "/sources")).status).toBe(403);
  expect((await dispatch("reader", "/api/agent/pending-uploads?notebookId=private")).status).toBe(403);
});

it("authorizes an attachment with an explicit export grant", async () => {
  await agent("exporter", ["documents:export"]);
  const result = await dispatch("exporter", download());
  expect(result.status).toBe(200);
  expect(result.body.toString()).toContain("Cedar attachment");
});

it("ends an editor's access on leaving while preserving the owner's notebook and shared note", async () => {
  const path = "/api/notebooks/temporary";
  await dbHelpers.createNotebook("temporary", "owner", "Temporary notebook");
  const notebook = await dbHelpers.getNotebookById("temporary", "owner");
  await dbHelpers.joinNotebookByCode("editor", notebook.joinCode);
  const note = { content: "Editor contribution" };
  expect((await dispatch("editor", path + "/notes", "POST", note)).status).toBe(201);
  expect((await dispatch("editor", path + "/notes")).body).toMatchObject([note]);
  expect((await dispatch("editor", path, "DELETE")).body).toMatchObject({ action: "left" });
  expect((await dispatch("editor", path)).status).toBe(404);
  expect((await dispatch("editor", path + "/notes")).status).toBe(404);
  expect((await dispatch("owner", path + "/notes")).body).toMatchObject([note]);
});

it("signs out only the presented session", async () => {
  actors.device = { cookies: auth.generateSessionTokens("owner", "owner@example.test") };
  expect((await dispatch("device", book)).status).toBe(200);
  expect((await dispatch("device", "/api/auth/signout", "POST")).status).toBe(200);
  expect((await dispatch("device", book)).status).toBe(401);
  expect((await dispatch("owner", book)).status).toBe(200);
});

it("allows only the owning session to revoke its key and immediately rejects that key", async () => {
  await agent("retired", ["notebooks:read"]);
  const path = "/api/auth/agent-key/retired";
  expect((await dispatch("other", path, "DELETE")).status).toBe(404);
  expect((await dispatch("reader", path, "DELETE")).status).toBe(403);
  expect((await dispatch("retired", book)).status).toBe(200);
  expect((await dispatch("owner", path, "DELETE")).status).toBe(200);
  expect((await dispatch("retired", book)).status).toBe(401);
  expect((await dispatch("reader", book)).status).toBe(200);
});
