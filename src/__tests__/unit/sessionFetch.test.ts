// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { createSessionFetch } from "../../lib/sessionFetch";

const page = "https://studio.example/notebooks/1";
const api = "https://service.example/api";
const old = "a".repeat(64);
const fresh = "b".repeat(64);
const json = (body: unknown, status = 200) => Response.json(body, { status });
const write = { method: "POST", credentials: "include" as const, body: "demo" };

describe("browser session writes", () => {
  it("shares one bootstrap across concurrent writes and covers OAuth consent", async () => {
    const raw = vi.fn<typeof fetch>().mockImplementation(async (url, init) => {
      if (String(url) === api + "/auth/csrf") {
        expect(init).toMatchObject({ credentials: "include", redirect: "error", cache: "no-store" });
        return json({ token: fresh });
      }
      expect(new Headers(init?.headers).get("x-csrf-token") === fresh).toBe(true);
      expect(init).toMatchObject({ body: "demo", redirect: "error" });
      return json({ ok: true });
    });
    const send = createSessionFetch(raw, api, page);
    await Promise.all([send(api + "/notebooks", write), send("https://service.example/oauth/authorize/decision", write)]);
    expect(raw).toHaveBeenCalledTimes(3);
  });

  it("replays a rejected request once after the session rotates, preserving its body and headers", async () => {
    let bootstraps = 0;
    const bodies: string[] = [];
    const raw = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
      if (String(input) === api + "/auth/csrf") return json({ token: ++bootstraps === 1 ? old : fresh });
      const headers = new Headers(init?.headers);
      expect(headers.get("content-type")).toBe("text/plain");
      bodies.push(await (input as Request).text());
      return headers.get("x-csrf-token") === fresh ? json({ ok: true }) : json({ code: "CSRF_PROOF_REQUIRED" }, 403);
    });
    const send = createSessionFetch(raw, api, page);
    const result = await send(new Request(api + "/notebooks", { ...write, headers: { "content-type": "text/plain" } }));
    expect(result.ok).toBe(true);
    expect(bodies).toEqual(["demo", "demo"]);
  });

  it("passes through public reads, third-party writes and credential-free requests without a proof", async () => {
    const raw = vi.fn<typeof fetch>().mockResolvedValue(json({ ok: true }));
    const send = createSessionFetch(raw, api, page);
    await send(api + "/notebooks");
    await send("https://external.example/api/upload", write);
    await send(api + "/notebooks", { ...write, credentials: "omit" });
    await send("https://service.example/unrelated", write);
    expect(raw).toHaveBeenCalledTimes(4);
    for (const [, init] of raw.mock.calls) expect(new Headers(init?.headers).has("x-csrf-token")).toBe(false);
  });

  it("does not replay application denials or issue a write when proof loading fails", async () => {
    const raw = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(json({ token: fresh })).mockResolvedValueOnce(json({ code: "FORBIDDEN" }, 403));
    expect((await createSessionFetch(raw, api, page)(api + "/notebooks", write)).status).toBe(403);
    expect(raw).toHaveBeenCalledTimes(2);
    const failed = vi.fn<typeof fetch>().mockResolvedValue(json({}, 503));
    await expect(createSessionFetch(failed, api, page)(api + "/notebooks", write)).rejects.toThrow("verify this session");
    expect(failed).toHaveBeenCalledTimes(1);
  });
});
