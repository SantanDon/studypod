import assert from "node:assert/strict";
import test from "node:test";
import { buildDeploymentIdentity } from "./write-deployment-identity.mjs";
import { verifiedDeploymentIdentity } from "../backend/src/deploymentIdentity.js";

const sha = "a".repeat(40);
const host = "studypod-git-release-abc123-team.vercel.app";
const render = { RENDER: "true", RENDER_GIT_COMMIT: sha, RENDER_EXTERNAL_URL: "https://sample-1.onrender.com" };

test("Render identity binds the exact runtime service and revision to the build", () => {
  const id = buildDeploymentIdentity({ ...render, RENDER_GIT_COMMIT: sha.toUpperCase() });
  assert.deepEqual(id, { commitSha: sha, deploymentUrl: render.RENDER_EXTERNAL_URL });
  assert.deepEqual(verifiedDeploymentIdentity({ ...id, extra: "do not expose" }, render), id);
  for (const override of [
    { RENDER_GIT_COMMIT: "b".repeat(40) },
    { RENDER_EXTERNAL_URL: "https://other.onrender.com" },
    { RENDER: "false" },
  ]) assert.equal(verifiedDeploymentIdentity(id, { ...render, ...override }), null);
  assert.equal(verifiedDeploymentIdentity(null, render), null);
});

test("Render rejects incomplete, malformed and conflicting platform metadata", () => {
  const id = buildDeploymentIdentity(render);
  for (const override of [
    { RENDER_GIT_COMMIT: sha.slice(0, 8) }, { VERCEL: "1" },
    ...["", "http://a.onrender.com", "https://a.onrender.com.other.net",
      "https://user@a.onrender.com", "https://a.onrender.com/path",
      "https://a.onrender.com:8080", "https://a.b.onrender.com",
    ].map(RENDER_EXTERNAL_URL => ({ RENDER_EXTERNAL_URL })),
  ]) {
    const invalid = { ...render, ...override };
    assert.throws(() => buildDeploymentIdentity(invalid));
    assert.equal(verifiedDeploymentIdentity(id, invalid), null);
  }
});

test("local build contains no hosted identity", () => {
  assert.equal(buildDeploymentIdentity({ VERCEL: "0", VERCEL_GIT_COMMIT_SHA: sha, VERCEL_URL: host }), null);
});

test("hosted build accepts only a full commit and deployment host", () => {
  assert.deepEqual(buildDeploymentIdentity({ VERCEL: "1", VERCEL_GIT_COMMIT_SHA: sha, VERCEL_URL: host }),
    { commitSha: sha, deploymentUrl: `https://${host}` });
  assert.throws(() => buildDeploymentIdentity({ VERCEL: "1", VERCEL_GIT_COMMIT_SHA: sha.slice(0, 7), VERCEL_URL: host }));
  assert.throws(() => buildDeploymentIdentity({ VERCEL: "1", VERCEL_GIT_COMMIT_SHA: sha, VERCEL_URL: "production.example.com" }));
  assert.throws(() => buildDeploymentIdentity({ VERCEL: "1", VERCEL_GIT_COMMIT_SHA: sha, VERCEL_URL: "evil.vercel.app.attacker.com" }));
  assert.throws(() => buildDeploymentIdentity({ VERCEL: "1", VERCEL_GIT_COMMIT_SHA: sha }));
});
