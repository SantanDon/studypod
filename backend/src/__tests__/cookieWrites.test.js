import { expect, it, vi } from "vitest";
import { protectCookieWrites, trustedBrowserOrigin } from "../middleware/cookieWrites.js";

const app = "https://study.example";
const guard = protectCookieWrites(origin => trustedBrowserOrigin(origin, [app], true));

it.each([
  ["POST", "/api/notes", {accessToken:"a"}, app, true],
  ["POST", "/api/notes", {accessToken:"a"}, "https://study.example.other", false],
  ["DELETE", "/api/notes", {accessToken:"a"}, undefined, false],
  ["PATCH", "/api/notes", {refreshToken:"r"}, "null", false],
  ["GET", "/api/notes", {accessToken:"a"}, undefined, true],
  ["POST", "/api/auth/signin", {}, "https://other.example", false],
  ["POST", "/api/auth/signout", {}, app, true],
  ["POST", "/api/auth/signin", {}, undefined, true],
  ["POST", "/api/notes", {}, undefined, true],
])("%s %s origin %s %s", (method, path, cookies, origin, allowed) => {
  const next = vi.fn();
  const res = {status: vi.fn().mockReturnThis(), json: vi.fn()};
  guard({method, path, cookies, is: () => true, get: key => key === "Origin" ? origin : undefined}, res, next);
  expect(next).toHaveBeenCalledTimes(allowed ? 1 : 0);
  if (!allowed) expect(res.status).toHaveBeenCalledWith(403);
});

it("only permits loopback ports automatically in development", () => {
  expect(trustedBrowserOrigin("http://localhost:8080", [], false)).toBe(true);
  expect(trustedBrowserOrigin("http://localhost:8080", [], true)).toBe(false);
  expect(trustedBrowserOrigin("http://localhost:80@other.example", [], false)).toBe(false);
});

it.each([["same-origin", true], ["same-site", false], ["cross-site", false]])(
  "self-hosted cookie requests with %s metadata", (site, allowed) => {
    const next = vi.fn();
    const res = {status: vi.fn().mockReturnThis(), json: vi.fn()};
    guard({method: "POST", path: "/api/notes", cookies: {accessToken:"a"},
      get: key => key === "Origin" ? "https://self.example" : site}, res, next);
    expect(next).toHaveBeenCalledTimes(allowed ? 1 : 0);
  },
);

it("rejects an originless sign-in form even without cookies", () => {
  const next = vi.fn();
  const res = {status: vi.fn().mockReturnThis(), json: vi.fn()};
  guard({method:"POST", path:"/api/auth/signin", cookies:{},
    get: () => undefined, is: () => false}, res, next);
  expect(res.status).toHaveBeenCalledWith(403);
  expect(next).not.toHaveBeenCalled();
});
