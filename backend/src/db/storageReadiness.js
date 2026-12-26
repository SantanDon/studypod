import { getTableColumns, getTableName } from "drizzle-orm";
import { users, notebooks, notebookMembers, sources, notes, chatMessages } from "./schema.js";

// Resolve required columns in one statement. LIMIT 0 avoids scanning rows or
// transferring user data and audio, even on an already populated database.
const library = [users, notebooks, notebookMembers, sources, notes, chatMessages];
const fields = library.flatMap(table =>
  Object.values(getTableColumns(table)).map(column => `${getTableName(table)}.${column.name}`),
);
const storageProbe = `
  SELECT ${fields.join(", ")},
    p.id, p.notebook_id, p.user_id, p.title, p.created_at, p.duration,
    p.audio_sha256, p.byte_length, p.script_json, p.source_ids_json, p.audio_bytes,
    u.id, u.notebook_id, u.user_id, u.podcast_id, u.metadata_json, u.byte_length,
    u.audio_sha256, u.expires_at, u.state,
    c.upload_id, c.chunk_index, c.bytes, c.chunk_sha256
  FROM ${library.map(getTableName).join(" CROSS JOIN ")}
  CROSS JOIN studio_podcasts AS p
  CROSS JOIN studio_podcast_uploads AS u
  CROSS JOIN studio_podcast_chunks AS c
  LIMIT 0`;

export async function checkStorageSchema(client) {
  await client.execute(storageProbe);
}
