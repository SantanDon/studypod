import { createHash, randomUUID } from 'node:crypto';
import { getDatabase } from '../db/database.js';
import { podcastTables } from '../db/podcastSchema.js';
import { MAX_PODCAST_BYTES, podcastRepository, validatePodcastMetadata, validatePodcastWav } from './podcastRepository.js';
export const PODCAST_CHUNK_BYTES = 1024 * 1024;
export const PODCAST_UPLOAD_TTL_MS = 60 * 60 * 1000;
const fail = (code, message) => { throw Object.assign(new Error(message), { code }); };
const invalid = () => fail('PODCAST_INVALID_PAYLOAD', 'Invalid or incomplete podcast transfer.');
const missing = () => fail('PODCAST_NOT_FOUND', 'Podcast not found or access denied.');
const conflict = () => fail('PODCAST_CONFLICT', 'This transfer already has different content.');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
export function createPodcastChunkRepository({ repository = podcastRepository, getDatabase: database = getDatabase, now = Date.now } = {}) {
  async function owned(book, user) {
    await repository.assertOwner(book, user);
    const client = (await database()).$client;
    await client.execute(podcastTables.studio_podcast_uploads);
    await client.execute(podcastTables.studio_podcast_chunks);
    return client;
  }
  async function expired(client) {
    // Only pending transfers expire. Never refresh another account's deadline.
    await client.execute({sql:'DELETE FROM studio_podcast_chunks WHERE upload_id IN (SELECT id FROM studio_podcast_uploads WHERE state=? AND expires_at<=?)',args:['pending',now()]});
    await client.execute({sql:'DELETE FROM studio_podcast_uploads WHERE state=? AND expires_at<=?',args:['pending',now()]});
  }
  async function session(client, book, user, id) {
    if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/i.test(id)) missing();
    const r = await client.execute({sql:'SELECT * FROM studio_podcast_uploads WHERE id=? AND notebook_id=? AND user_id=?',args:[id,book,user]});
    if (!r.rows.length || (r.rows[0].state === 'pending' && r.rows[0].expires_at <= now())) missing();
    return r.rows[0];
  }
  function indexOf(index, length) {
    if (!/^(0|[1-9]\d*)$/.test(String(index))) invalid();
    const n=Number(index); if (!Number.isSafeInteger(n) || n >= Math.ceil(length/PODCAST_CHUNK_BYTES)) invalid(); return n;
  }
  async function transaction(client, fn) {
    const tx=await client.transaction('write');
    try { const value=await fn(tx); await tx.commit(); return value; } catch(e) { await tx.rollback(); throw e; } finally { tx.close(); }
  }
  // Resolve ownership, metadata and storage exactly once per request. Never share
  // a reader across requests, including repeated seeks into the same episode.
  async function openRecording(book, user, id) {
    const client = await owned(book, user);
    const podcast = await repository.get(book, user, id);
    const size = podcast.byte_length;
    if (!Number.isSafeInteger(size) || size <= 0 || size > MAX_PODCAST_BYTES) invalid();
    const upload = await client.execute({
      sql: 'SELECT id FROM studio_podcast_uploads WHERE notebook_id=? AND user_id=? AND podcast_id=? AND state=?',
      args: [book, user, id, 'complete'],
    });
    async function read(index) {
      const n = indexOf(index, size);
      const result = await client.execute(upload.rows.length ? {
        sql: 'SELECT bytes FROM studio_podcast_chunks WHERE upload_id=? AND chunk_index=?',
        args: [upload.rows[0].id, n],
      } : {
        sql: 'SELECT substr(audio_bytes,?,?) AS bytes FROM studio_podcasts WHERE notebook_id=? AND user_id=? AND id=?',
        args: [n * PODCAST_CHUNK_BYTES + 1, PODCAST_CHUNK_BYTES, book, user, id],
      });
      const bytes = Buffer.from(result.rows[0]?.bytes || []);
      if (bytes.length !== Math.min(PODCAST_CHUNK_BYTES, size - n * PODCAST_CHUNK_BYTES)) invalid();
      return bytes;
    }
    return { read, size, hash: podcast.audio_sha256 };
  }
  return {
    async start(book,user,input) {
      const client=await owned(book,user);
      if (!Number.isSafeInteger(input?.byteLength) || input.byteLength<44 || input.byteLength>MAX_PODCAST_BYTES || !/^[a-f0-9]{64}$/.test(input?.sha256 || '')) invalid();
      await validatePodcastMetadata(client,book,user,input.metadata);
      const metadata=JSON.stringify(input.metadata); if(Buffer.byteLength(metadata)>600*1024) invalid();
      return transaction(client,async tx=>{
        await expired(tx);
        const old=await tx.execute({sql:'SELECT * FROM studio_podcast_uploads WHERE notebook_id=? AND user_id=? AND podcast_id=?',args:[book,user,input.metadata.id]});
        let id=old.rows[0]?.id;
        if(id) { const row=old.rows[0]; if(row.metadata_json!==metadata || row.byte_length!==input.byteLength || row.audio_sha256!==input.sha256) conflict(); }
        else { id=randomUUID(); await tx.execute({sql:'INSERT INTO studio_podcast_uploads VALUES (?,?,?,?,?,?,?,?,?)',args:[id,book,user,input.metadata.id,metadata,input.byteLength,input.sha256,now()+PODCAST_UPLOAD_TTL_MS,'pending']}); }
        return {uploadId:id,chunkSize:PODCAST_CHUNK_BYTES,chunkCount:Math.ceil(input.byteLength/PODCAST_CHUNK_BYTES)};
      });
    },
    async put(book,user,id,index,input) {
      const client=await owned(book,user), bytes=Buffer.from(input || []);
      return transaction(client,async tx=>{
        const row=await session(tx,book,user,id), n=indexOf(index,row.byte_length);
        if(bytes.length!==Math.min(PODCAST_CHUNK_BYTES,row.byte_length-n*PODCAST_CHUNK_BYTES)) invalid();
        const digest=hash(bytes), old=await tx.execute({sql:'SELECT chunk_sha256 FROM studio_podcast_chunks WHERE upload_id=? AND chunk_index=?',args:[id,n]});
        if(old.rows.length) { if(old.rows[0].chunk_sha256!==digest) conflict(); return {received:true,index:n}; }
        if(row.state!=='pending') conflict();
        await tx.execute({sql:'INSERT INTO studio_podcast_chunks VALUES (?,?,?,?)',args:[id,n,bytes,digest]});
        return {received:true,index:n};
      });
    },
    async complete(book,user,id) {
      const client=await owned(book,user);
      const result=await transaction(client,async tx=>{
        const row=await session(tx,book,user,id);
        if(row.state==='complete') return {existingId:row.podcast_id};
        const chunks=[];
        for(let n=0;n<Math.ceil(row.byte_length/PODCAST_CHUNK_BYTES);n++) {
          const r=await tx.execute({sql:'SELECT bytes,chunk_sha256 FROM studio_podcast_chunks WHERE upload_id=? AND chunk_index=?',args:[id,n]});
          if(!r.rows.length) invalid(); const b=Buffer.from(r.rows[0].bytes);
          if(b.length!==Math.min(PODCAST_CHUNK_BYTES,row.byte_length-n*PODCAST_CHUNK_BYTES) || hash(b)!==r.rows[0].chunk_sha256) invalid(); chunks.push(b);
        }
        const bytes=Buffer.concat(chunks); if(bytes.length!==row.byte_length || hash(bytes)!==row.audio_sha256) invalid();
        validatePodcastWav(bytes);
        const podcast=await repository.create(book,user,JSON.parse(row.metadata_json),bytes,{client:tx,chunked:true});
        await tx.execute({sql:'UPDATE studio_podcast_uploads SET state=?,expires_at=0 WHERE id=?',args:['complete',id]});
        return {podcast};
      });
      return result.podcast || repository.get(book,user,result.existingId);
    },
    async read(book,user,id,index) {
      // The browser fetches each chunk separately and verifies the assembled
      // recording too. Check current ownership and read one chunk atomically.
      const n = indexOf(index, MAX_PODCAST_BYTES);
      const client = (await database()).$client;
      const lookup = () => client.execute({
        sql: `SELECT p.byte_length, p.audio_sha256,
                json_valid(p.script_json) AND json_valid(p.source_ids_json) AS metadata_ok,
                u.state, u.byte_length AS upload_length, u.audio_sha256 AS upload_hash, c.chunk_sha256,
                CASE WHEN u.state IS NULL AND length(p.audio_bytes)=p.byte_length
                       THEN substr(p.audio_bytes,?,?)
                     WHEN typeof(c.bytes)='blob' AND length(c.bytes)<=? THEN c.bytes END AS bytes
              FROM notebooks n
              JOIN studio_podcasts p ON p.notebook_id=n.id AND p.user_id=n.user_id
              LEFT JOIN studio_podcast_uploads u ON u.notebook_id=n.id AND u.user_id=n.user_id
                AND u.podcast_id=p.id AND u.state='complete'
              LEFT JOIN studio_podcast_chunks c ON c.upload_id=u.id AND c.chunk_index=?
              WHERE n.id=? AND n.user_id=? AND p.id=?`,
        args: [n * PODCAST_CHUNK_BYTES + 1, PODCAST_CHUNK_BYTES, PODCAST_CHUNK_BYTES, n, book, user, id],
      });
      let result;
      try {
        result = await lookup();
      } catch (error) {
        // Legacy inline recordings can predate the transfer tables. Bootstrap
        // only missing tables, then retry the same owner-scoped query once.
        if (!/no such table: (?:main\.)?studio_podcast(?:s|_uploads|_chunks)\b/i.test(error.message)) throw error;
        await owned(book, user);
        result = await lookup();
      }
      const row = result.rows[0];
      if (!row) missing();
      const size = row.byte_length;
      if (!row.metadata_ok || !Number.isSafeInteger(size) || size <= 0 || size > MAX_PODCAST_BYTES ||
          !/^[a-f0-9]{64}$/.test(row.audio_sha256)) invalid();
      const bytes = Buffer.from(row.bytes || []);
      if (!bytes.length || bytes.length !== Math.min(PODCAST_CHUNK_BYTES, size - n * PODCAST_CHUNK_BYTES)) invalid();
      if (row.state === 'complete' && (row.upload_length !== size || row.upload_hash !== row.audio_sha256 ||
          hash(bytes) !== row.chunk_sha256)) invalid();
      if (size === bytes.length && hash(bytes) !== row.audio_sha256) invalid();
      return { bytes, hash: row.audio_sha256, ...(row.state === 'complete' ? { chunkHash: row.chunk_sha256 } : {}) };
    },
    async audio(book, user, id, selectRange) {
      const recording = await openRecording(book, user, id);
      const { size, hash: expected } = recording;
      const range = selectRange?.(size, expected);
      const start = range?.start ?? 0;
      const stop = range?.unsatisfied ? 0 : (range?.end ?? size - 1) + 1;
      const bytes = Buffer.alloc(stop - start);
      const digest = createHash('sha256');
      // Verify every chunk against the original whole-file hash, but retain
      // only bytes that belong in the response. A 416 also requires integrity.
      for (let offset = 0; offset < size; offset += PODCAST_CHUNK_BYTES) {
        const part = await recording.read(offset / PODCAST_CHUNK_BYTES);
        digest.update(part);
        const from = Math.max(start, offset);
        const to = Math.min(stop, offset + part.length);
        if (from < to) part.copy(bytes, from - start, from - offset, to - offset);
      }
      if (digest.digest('hex') !== expected) invalid();
      return { bytes, hash: expected, size, range };
    },
    async delete(book,user,id) {
      const client=await owned(book,user); await repository.get(book,user,id);
      return transaction(client,async tx=>{
        const args=[book,user,id];
        await tx.execute({sql:'DELETE FROM studio_podcast_chunks WHERE upload_id IN (SELECT id FROM studio_podcast_uploads WHERE notebook_id=? AND user_id=? AND podcast_id=?)',args});
        await tx.execute({sql:'DELETE FROM studio_podcast_uploads WHERE notebook_id=? AND user_id=? AND podcast_id=?',args});
        await tx.execute({sql:'DELETE FROM studio_podcasts WHERE notebook_id=? AND user_id=? AND id=?',args}); return {success:true};
      });
    },
  };
}
