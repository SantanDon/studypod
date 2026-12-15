// @vitest-environment node
import express from "express";
import { once } from "node:events";
import { expect, test } from "vitest";
import { browserRoutes } from "./browserRoutes.js";

test("deep links reach StudyPod without masking missing API routes or assets", async () => {
  const app = express();
  app.get(browserRoutes, (_req, res) => res.send("StudyPod"));
  const server = app.listen(0, "127.0.0.1");
  try {
    await once(server, "listening");
    const base = "http://127.0.0.1:" + server.address().port;
    for (const route of ["/notebook/abc?source=test", "/auth", "/settings", "/connect/chatgpt", "/verify-email"]) {
      expect(await (await fetch(base + route)).text()).toBe("StudyPod");
    }
    for (const route of ["/api/missing", "/assets/missing.js", "/notebook/a/b"]) {
      expect((await fetch(base + route)).status).toBe(404);
    }
  } finally {
    server.close();
  }
});
