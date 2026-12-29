// @vitest-environment node
import { randomUUID } from "node:crypto";
import express from "express";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Exercise the production mount order and auth middleware, isolating only storage.
const helpers = vi.hoisted(() => ({
  getUserById: vi.fn(),
  getApiKeyByHash: vi.fn(),
  touchApiKey: vi.fn(),
  getNotebooksByUserId: vi.fn(),
  createNotebook: vi.fn(),
  getNotebookById: vi.fn(),
  joinNotebookByCode: vi.fn(),
  batchDeleteNotebooks: vi.fn(),
}));
vi.mock("../db/database.js", () => ({ dbHelpers: helpers, getDatabase: vi.fn() }));
const { generateToken } = await import("../middleware/auth.js");
const { default: notebookApi } = await import("../routes/notebookApi.js");
const api = express.Router();
api.use("/api/notebooks", notebookApi);

function dispatch(path, method = "GET", token = "spm_fake_test_credential", body = {}) {
  return new Promise((resolve, reject) => {
    const url = "/api/notebooks" + path;
    const req = {
      method, url, originalUrl: url, query: {}, body,
      headers: token ? { authorization: `Bearer ${token}` } : {},
    };
    const res = {
      statusCode: 200,
      status(code) { this.statusCode = code; return this; },
      json(body) { resolve({ status: this.statusCode, body }); return this; },
    };
    api.handle(req, res, error => error ? reject(error) : resolve({ status: 404 }));
  });
}

describe("shared notebook API mount", () => {
  afterEach(() => vi.unstubAllEnvs());

  beforeEach(() => {
    vi.clearAllMocks();
    helpers.getUserById.mockResolvedValue({ id: "owner" });
    helpers.getApiKeyByHash.mockResolvedValue({
      id: "key", userId: "owner", scopes: '["notebooks:read"]', notebookIds: '["book"]',
    });
    helpers.getNotebooksByUserId.mockResolvedValue([{ id: "book" }, { id: "other" }]);
    helpers.getNotebookById.mockResolvedValue({ id: "created", title: "Fresh" });
    helpers.joinNotebookByCode.mockResolvedValue({ id: "joined", title: "Joined" });
  });

  function grantWriter(notebookIds) {
    helpers.getApiKeyByHash.mockResolvedValue({
      id: "key", userId: "owner", scopes: '["notebooks:read","notebooks:write"]', notebookIds,
    });
  }

  it.each(['["book"]', "[]"])("keeps collection mutations outside a %s grant", async notebookIds => {
    grantWriter(notebookIds);
    expect((await dispatch("", "POST", undefined, { title: "Fresh" })).status).toBe(403);
    expect((await dispatch("", "POST", undefined, { id: "book", title: "Fresh" })).status).toBe(403);
    expect((await dispatch("/join", "POST", undefined, { code: "abcd" })).status).toBe(403);
    expect(helpers.createNotebook).not.toHaveBeenCalled();
    expect(helpers.joinNotebookByCode).not.toHaveBeenCalled();
  });

  it("preserves scoped batch writes and refuses the whole batch for a mixed grant", async () => {
    grantWriter('["book"]');
    helpers.batchDeleteNotebooks.mockResolvedValue({ changes: 0 });
    expect((await dispatch("/batch", "DELETE", undefined, { ids: ["book", "other"] })).status).toBe(403);
    expect(helpers.batchDeleteNotebooks).not.toHaveBeenCalled();
    expect((await dispatch("/batch", "DELETE", undefined, { ids: ["book"] })).status).toBe(200);
    expect(helpers.batchDeleteNotebooks).toHaveBeenCalledWith(["book"], "owner");
  });

  it("does not treat an empty grant as unrestricted", async () => {
    grantWriter("[]");
    expect(await dispatch("")).toEqual({ status: 200, body: [] });
    expect((await dispatch("/book")).status).toBe(403);
  });

  it.each([null, '["book"]'])("keeps guest-copy session-only for key restrictions %s", async notebookIds => {
    grantWriter(notebookIds);
    expect((await dispatch("/guest-copy", "POST", undefined, { destination: "owner" })).status).toBe(403);
  });

  it.each(["session", "unrestricted key"])("allows create and join for a %s", async kind => {
    vi.stubEnv("JWT_SECRET", randomUUID());
    grantWriter(null);
    const token = kind === "session" ? generateToken("owner", "owner@example.invalid") : undefined;
    expect((await dispatch("", "POST", token, { title: "Fresh" })).status).toBe(201);
    expect(helpers.createNotebook).toHaveBeenCalledWith(expect.any(String), "owner", "Fresh", undefined);
    expect((await dispatch("/join", "POST", token, { code: "abcd" })).status).toBe(200);
    expect(helpers.joinNotebookByCode).toHaveBeenCalledWith("owner", "ABCD");
  });

  it.each([
    undefined, "", "{}", "null", "[invalid", '["book",null]', '[""]', '["  "]',
    JSON.stringify(["a".repeat(129)]),
    JSON.stringify(Array.from({ length: 51 }, (_, i) => String(i))),
  ])(
    "denies malformed stored notebook restrictions before notebook access (case %#)",
    async notebookIds => {
      grantWriter(notebookIds);
      expect((await dispatch("")).status).toBe(403);
      expect((await dispatch("", "POST", undefined, { title: "Fresh" })).status).toBe(403);
      expect(helpers.getNotebooksByUserId).not.toHaveBeenCalled();
      expect(helpers.createNotebook).not.toHaveBeenCalled();
    },
  );

  it("authenticates a paired agent once and lists only its allowed notebooks", async () => {
    expect(await dispatch("")).toEqual({ status: 200, body: [{ id: "book" }] });
    expect(helpers.getApiKeyByHash).toHaveBeenCalledTimes(1);
    expect(helpers.getNotebooksByUserId).toHaveBeenCalledWith("owner");
  });

  it("retains authentication, notebook restrictions and separate read/write scopes", async () => {
    expect((await dispatch("", "GET", null)).status).toBe(401);
    expect(await dispatch("/other")).toMatchObject({
      status: 403, body: { error: "API key is not authorized for this notebook" },
    });
    expect(await dispatch("", "POST")).toMatchObject({
      status: 403, body: { error: "API key lacks required scope: notebooks:write" },
    });
    expect(await dispatch("/book/documents")).toMatchObject({
      status: 403, body: { error: "API key lacks required scope: documents:read" },
    });
  });

  it.each([
    ["GET", "/book/studio/maps"],
    ["GET", "/studio/podcasts/recent"],
    ["GET", "/book/studio/podcasts"],
    ["POST", "/book/studio/podcasts/uploads"],
  ])("requires an interactive session for %s %s", async (method, path) => {
    for (const token of ["spm_fake_test_credential", "guest_abcdefghijklmnop"]) {
      expect(await dispatch(path, method, token)).toMatchObject({
        status: 403, body: { error: "This action requires an interactive StudyPod session" },
      });
    }
  });
});
