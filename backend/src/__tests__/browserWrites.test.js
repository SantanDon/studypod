import { describe, expect, it, vi } from "vitest";
import { issueBrowserWriteProof, protectBrowserWrites } from "../middleware/browserWrites.js";

const guard = protectBrowserWrites(["https://studio.example"], false);
function proof(cookies) {
  const response = { set: vi.fn(), json: vi.fn() };
  issueBrowserWriteProof({ cookies }, response);
  expect(response.set).toHaveBeenCalledWith("Cache-Control", "private, no-store");
  return response.json.mock.calls[0][0].token;
}

function decision({ method = "POST", path = "/api/notebooks", cookies = { accessToken: "fixture" }, ...headers } = {}) {
  const next = vi.fn();
  const res = { set: vi.fn().mockReturnThis(), status: vi.fn().mockReturnThis(), json: vi.fn() };
  guard({ method, path, cookies, protocol: "https", get: (key) => ({ host: "demo.example", "x-csrf-token": proof(cookies), ...headers })[key] }, res, next);
  return next.mock.calls.length ? 200 : res.status.mock.calls[0][0];
}

describe("browser write origin policy", () => {
  it.each([
    [{ origin: "https://demo.example" }, 200],
    [{ origin: "https://studio.example", "sec-fetch-site": "cross-site" }, 200],
    [{ referer: "https://demo.example/notebooks/1" }, 200],
    [{ "sec-fetch-site": "same-origin" }, 200],
    [{ "content-type": "application/json; charset=utf-8" }, 200],
    [{ "x-requested-with": "XMLHttpRequest" }, 200],
    [{ origin: "https://other.example" }, 403],
    [{ origin: "null", referer: "https://demo.example/" }, 403],
    [{ "sec-fetch-site": "same-site" }, 403],
    [{ "content-type": "application/x-www-form-urlencoded" }, 403],
    [{ cookies: {}, path: "/api/auth/signin", origin: "https://other.example" }, 403],
    [{ cookies: {}, path: "/api/auth/signout", origin: "https://other.example" }, 403],
    [{ cookies: {}, path: "/api/auth/signout", origin: "https://demo.example" }, 200],
    [{ cookies: {}, path: "/api/auth/pair/complete" }, 200],
    [{ cookies: {}, path: "/oauth/token" }, 200],
    [{ cookies: {}, path: "/mcp", authorization: "Bearer fixture" }, 200],
    [{ method: "GET" }, 200],
  ])("decides %j as %i", (request, status) => expect(decision(request)).toBe(status));

  it.each(["/api/notebooks", "/api/auth/refresh", "/api/auth/signout", "/oauth/authorize/decision"])(
    "requires this session's proof before writing to %s", path => {
      const request = { path, "content-type": "application/json", authorization: "Bearer fixture" };
      expect(decision({ ...request, "x-csrf-token": undefined })).toBe(403);
      expect(decision({ ...request, "x-csrf-token": proof({ accessToken: "other-session" }) })).toBe(403);
      expect(decision(request)).toBe(200);
      expect(decision({ ...request, cookies: {}, "x-csrf-token": undefined })).toBe(200);
    });

  it("rotates the proof with either credential, including refresh-only sessions", () => {
    const cookies = { accessToken: "access-A", refreshToken: "refresh-A" };
    const original = proof(cookies);
    expect(original).toMatch(/^[0-9a-f]{64}$/);
    expect(proof({ ...cookies, accessToken: "access-B" })).not.toBe(original);
    expect(proof({ ...cookies, refreshToken: "refresh-B" })).not.toBe(original);
    expect(proof({ refreshToken: "refresh-A" })).not.toBe(original);
    expect(proof({})).toBeNull();
  });

  it("only lets browser callers read the session proof from trusted origins", () => {
    const read = { method: "GET", path: "/api/auth/csrf" };
    expect(decision({ ...read, origin: "https://elsewhere.example" })).toBe(403);
    expect(decision({ ...read, "sec-fetch-site": "cross-site" })).toBe(403);
    expect(decision({ ...read, origin: "https://studio.example" })).toBe(200);
    expect(decision(read)).toBe(200);
  });
});
