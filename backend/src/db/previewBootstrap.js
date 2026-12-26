import { podcastTables } from "./podcastSchema.js";

export async function previewBootstrap(env, client, migrate) {
  if (env.RENDER !== "true" || env.STUDYPOD_EMPTY_PREVIEW !== "true" ||
      !/^libsql:\/\/studypod-preview-[a-z0-9-]+(?:\.aws-[a-z]{2}-[a-z]+-[0-9]+)?\.turso\.io\/?$/.test(env.TURSO_DATABASE_URL)) {
    throw new Error("Preview requires a dedicated StudyPod preview database");
  }
  const { rows } = await client.execute(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT GLOB 'sqlite_*'",
  );
  const existing = new Set(rows.map(row => row.name));
  if (rows.length === 0) {
    await migrate();
  } else if (!existing.has("users") || !existing.has("notebooks") ||
             !existing.has("__drizzle_migrations")) {
    throw new Error("Refusing to initialize an unfamiliar preview database");
  }

  // A new or previously idle preview needs these before the first signed-in
  // podcast request. Never repair incompatible columns in an existing table.
  for (const [name, statement] of Object.entries(podcastTables)) {
    if (!existing.has(name)) await client.execute(statement);
  }
}
