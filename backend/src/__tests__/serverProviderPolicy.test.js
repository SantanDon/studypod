// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import fetch from "node-fetch";
import { extractWebSource } from "../services/extractionService.js";
import { serverProvidersAllowed } from "../services/serverProviderPolicy.js";

vi.mock("node-fetch", () => ({ default: vi.fn() }));
vi.mock("../utils/externalUrlSafety.js", () => ({ assertSafeExternalHttpsUrl: async url => url }));

describe("Server spending policy", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetAllMocks();
  });

  it("never forwards a failed direct import to a third party by default in production", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("STUDYPOD_SERVER_PROVIDERS", undefined);
    vi.stubEnv("FIRECRAWL_API_KEY", "test-only");
    vi.mocked(fetch).mockRejectedValue(new Error("source unavailable"));
    const url = "https://example.org/test";
    await expect(extractWebSource(url)).rejects.toThrow("source unavailable");
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledWith(url, expect.any(Object));
  });

  it.each([
    ["development", "false", false],
    ["production", "TRUE", false],
    ["production", "true", true],
    ["production", "false", false],
  ])("applies the explicit %s setting %s", (mode, setting, allowed) => {
    vi.stubEnv("NODE_ENV", mode);
    vi.stubEnv("STUDYPOD_SERVER_PROVIDERS", setting);
    expect(serverProvidersAllowed()).toBe(allowed);
  });
});
