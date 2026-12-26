// The opted-in preview bootstrap and the existing on-demand repositories must
// agree on both the column names and order (uploads use positional inserts).
export const podcastTables = {
  studio_podcasts: `CREATE TABLE IF NOT EXISTS studio_podcasts (
    id TEXT PRIMARY KEY, notebook_id TEXT NOT NULL REFERENCES notebooks(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, title TEXT NOT NULL,
    created_at TEXT NOT NULL, duration REAL NOT NULL, audio_sha256 TEXT NOT NULL,
    byte_length INTEGER NOT NULL, script_json TEXT NOT NULL, source_ids_json TEXT NOT NULL, audio_bytes BLOB NOT NULL)`,
  studio_podcast_uploads: `CREATE TABLE IF NOT EXISTS studio_podcast_uploads (
    id TEXT PRIMARY KEY, notebook_id TEXT NOT NULL REFERENCES notebooks(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, podcast_id TEXT NOT NULL,
    metadata_json TEXT NOT NULL, byte_length INTEGER NOT NULL, audio_sha256 TEXT NOT NULL,
    expires_at INTEGER NOT NULL, state TEXT NOT NULL, UNIQUE(notebook_id,user_id,podcast_id))`,
  studio_podcast_chunks: `CREATE TABLE IF NOT EXISTS studio_podcast_chunks (
    upload_id TEXT NOT NULL REFERENCES studio_podcast_uploads(id) ON DELETE CASCADE,
    chunk_index INTEGER NOT NULL, bytes BLOB NOT NULL, chunk_sha256 TEXT NOT NULL,
    PRIMARY KEY(upload_id,chunk_index))`,
};
