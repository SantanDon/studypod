// Build and runtime must independently agree on the public revision and host.
export function buildDeploymentIdentity(env = process.env) {
  const render = env.RENDER === "true";
  const vercel = env.VERCEL === "1";
  if (!vercel && !render) return null;
  if (vercel && render) throw new Error("Ambiguous deployment platform");
  const platform = render ? "Render" : "Vercel";
  const commitSha = String((render ? env.RENDER_GIT_COMMIT : env.VERCEL_GIT_COMMIT_SHA) || "").trim().toLowerCase();
  if (!/^[a-f0-9]{40}$/.test(commitSha)) {
    throw new Error(platform + " deployment requires a full Git commit SHA");
  }
  const deploymentUrl = render
    ? String(env.RENDER_EXTERNAL_URL || "").trim().toLowerCase()
    : "https://" + String(env.VERCEL_URL || "").trim().toLowerCase();
  const valid = render
    ? /^https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.onrender\.com$/
    : /^https:\/\/[a-z0-9.-]+\.vercel\.app$/;
  if (!valid.test(deploymentUrl)) throw new Error(platform + " deployment requires a platform URL");
  return { commitSha, deploymentUrl };
}

export function verifiedDeploymentIdentity(built, env = process.env) {
  let expected;
  try {
    expected = buildDeploymentIdentity(env);
  } catch {
    return null;
  }
  if (!expected || built?.commitSha !== expected.commitSha ||
      built?.deploymentUrl !== expected.deploymentUrl) return null;
  return expected;
}
