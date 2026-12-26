import { afterEach, describe, expect, it, vi } from "vitest";
import { exportAccountNotebooks } from "@/lib/storage/accountNotebookExport";

function sample() {
  return {
    user: { id: "account", email: "private@example.org" },
    preferences: { token: "private" },
    stats: { lastLogin: "private" },
    exportedAt: "2026-12-26",
    notebooks: [{
      id: "book", userId: "account", title: "Study", joinCode: "private",
      sources: [{ id: "source", userId: "account", notebookId: "book", content: "17 trays", filePath: "private" }],
      notes: [{ id: "note", notebookId: "book", content: "note text" }],
      chatMessages: [{ id: "reply", notebookId: "book", role: "assistant", content: "17" }],
    }],
  };
}

function serve(result: unknown, ok = true) {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok, json: async () => result }));
}

afterEach(() => vi.unstubAllGlobals());

describe("account notebook download", () => {
  it("fetches a fresh session copy and omits account, file path and sharing secrets", async () => {
    serve(sample());
    const file = await exportAccountNotebooks("account");
    expect(fetch).toHaveBeenCalledWith(expect.stringMatching(/\/user\/export$/),
      { cache: "no-store", credentials: "include", redirect: "error" });
    expect(file.notebooks[0]).toMatchObject({
      title: "Study", sources: [{ content: "17 trays" }],
      notes: [{ content: "note text" }], chatMessages: [{ content: "17" }],
    });
    expect(JSON.stringify(file)).not.toContain("private");
  });
  it("refuses a changed session", async () => {
    serve(sample());
    await expect(exportAccountNotebooks("other")).rejects.toThrow();
  });
  it("rejects data belonging to a different account or book", async () => {
    const data = sample();
    serve(data);
    data.notebooks[0].sources[0].userId = "other";
    await expect(exportAccountNotebooks("account")).rejects.toThrow();
    data.notebooks[0].sources[0].userId = "account";
    data.notebooks[0].chatMessages[0].notebookId = "other";
    await expect(exportAccountNotebooks("account")).rejects.toThrow();
  });
  it("never substitutes guest data on a failed or partial response", async () => {
    serve(sample(), false);
    await expect(exportAccountNotebooks("account")).rejects.toThrow();
    serve({ user: { id: "account" }, notebooks: [{ id: "book", userId: "account" }] });
    await expect(exportAccountNotebooks("account")).rejects.toThrow();
  });
});
