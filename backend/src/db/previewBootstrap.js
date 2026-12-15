export async function previewBootstrap(env, client, migrate) {
  if (env.RENDER !== "true" || env.STUDYPOD_EMPTY_PREVIEW !== "true" ||
      !/^libsql:\/\/studypod-preview-[a-z0-9-]+(?:\.aws-[a-z]{2}-[a-z]+-[0-9]+)?\.turso\.io\/?$/.test(env.TURSO_DATABASE_URL)) {
    throw new Error("Preview requires a dedicated StudyPod preview database");
  }
  const { rows } = await client.execute(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT GLOB 'sqlite_*'",
  );
  if (rows.length === 0) return migrate();
  if (!rows.some(row => row.name === "users") ||
      !rows.some(row => row.name === "__drizzle_migrations")) {
    throw new Error("Refusing to initialize an unfamiliar preview database");
  }
}
