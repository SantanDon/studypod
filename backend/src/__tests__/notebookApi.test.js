// @vitest-environment node
import express from "express";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Exercise the production mount order and auth middleware, isolating only storage.
const helpers = vi.hoisted(() => ({
  getUserById: vi.fn(),
  getApiKeyByHash: vi.fn(),
  touchApiKey: vi.fn(),
  getNotebooksByUserId: vi.fn(),
}));
vi.mock("../db/database.js", () => ({ dbHelpers: helpers, getDatabase: vi.fn() }));
const { default: notebookApi } = await import("../routes/notebookApi.js");
const api = express.Router();
api.use("/api/notebooks", notebookApi);

function dispatch(path, method = "GET", token = "spm_fake_test_credential") {
  return new Promise((resolve, reject) => {
    const url = "/api/notebooks" + path;
    const req = {
      method, url, originalUrl: url, query: {}, body: {},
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
  beforeEach(() => {
    vi.clearAllMocks();
    helpers.getUserById.mockResolvedValue({ id: "owner" });
    helpers.getApiKeyByHash.mockResolvedValue({
      id: "key", userId: "owner", scopes: '["notebooks:read"]', notebookIds: '["book"]',
    });
    helpers.getNotebooksByUserId.mockResolvedValue([{ id: "book" }, { id: "other" }]);
  });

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
