// Offline integration: node scripts/mcp-offline-smoke.mjs (Node 22).
// Real TCP by default; --named-pipe is a Windows-only diagnostic cross-check.
// All fixtures and credentials are ephemeral; the sole model response is synthetic.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import http from 'node:http';
const require = createRequire(new URL('../backend/package.json', import.meta.url));
const emit = message => process.stdout.write(message + '\n');
const usePipe = process.argv.includes('--named-pipe');
if (usePipe && process.platform !== 'win32') throw new Error('--named-pipe requires Windows');
const pipe = '\\\\.\\pipe\\studypod-mcp55-' + randomBytes(8).toString('hex');
const request = options => new Promise((resolve, reject) => {
  const req = http.request({ ...(usePipe ? { socketPath: pipe } : { hostname: '127.0.0.1', port: server.address().port }), agent: false, path: '/mcp', method: options.method, headers: { ...options.headers, 'content-length': Buffer.byteLength(options.body) }, signal: options.signal }, res => {
    const chunks = [];
    res.on('data', chunk => chunks.push(chunk));
    res.on('error', reject);
    res.on('end', () => {
      const body = Buffer.concat(chunks).toString();
      resolve({ status: res.statusCode, headers: { get: name => res.headers[name] }, text: async () => body, json: async () => JSON.parse(body) });
    });
  });
  req.on('error', reject);
  req.end(options.body);
});
let modelCalls = 0;
globalThis.fetch = async (url, options) => {
  assert.equal(url, 'http://127.0.0.1:1/v1/chat/completions');
  const input = JSON.parse(options.body);
  assert.ok(input.messages.some(m => m.content.includes('Cedar')));
  modelCalls++;
  const answer = 'Cedar used 17 blue trays for the synthetic exercise.[1]\nCITATIONS:\n[1] "Cedar used 17 blue trays for the synthetic exercise."';
  return new Response(JSON.stringify({choices:[{message:{content:answer}}],usage:{total_tokens:30}}), {status:200,headers:{'content-type':'application/json'}});
};
process.env = { NODE_ENV: 'test', OLLAMA_BASE_URL: 'http://127.0.0.1:1', OLLAMA_MODEL: 'synthetic-fixture', LOG_LEVEL: 'ERROR', TURSO_DATABASE_URL: 'file::memory:', SystemRoot: process.env.SystemRoot };
require('dotenv').config = () => ({ parsed: {} });
for (const level of ['debug', 'info', 'warn', 'error', 'log']) console[level] = () => {};
let phase = 'dependencies', server;
const watchdog = setTimeout(() => { emit('FAIL timeout: ' + phase); process.exit(1); }, 30000);
const exercised = new Set();
try {
  const express = require('express');
  const { dbHelpers: db, initializeDatabase } = await import('../backend/src/db/database.js');
  const { hashApiKey } = await import('../backend/src/middleware/auth.js');
  const { default: mcp } = await import('../backend/src/routes/mcp.js');
  phase = 'in-memory database';
  assert.equal(process.env.TURSO_DATABASE_URL, 'file::memory:');
  await initializeDatabase();
  const user = 'qa-human', allowed = 'qa-allowed', other = 'qa-other';
  const evidence = 'Cedar used 17 blue trays for the synthetic exercise.';
  await db.createUser(user, 'qa27@example.invalid', 'disabled', 'QA owner');
  await db.createNotebook(allowed, user, 'QA field notes');
  await db.createNotebook(other, user, 'Out of scope');
  await db.createUser('other-owner', 'other@example.invalid', 'disabled', 'Other synthetic owner');
  await db.createNotebook('foreign-notebook', 'other-owner', 'Foreign owner');
  await db.createSource('qa-cedar', allowed, user, 'Cedar', 'text', evidence);
  await db.createSource('qa-maple', allowed, user, 'Maple', 'text', 'Maple used 41 blue trays.');
  let key = 'spm_' + randomBytes(32).toString('hex');
  await db.createApiKey('qa-key', user, hashApiKey(key), 'qa', 'Scoped QA',
    JSON.stringify(['notebooks:read', 'sources:read', 'notes:read', 'notes:create']), [allowed]);
  emit('PASS in-memory setup, 3 synthetic notebooks, 2 owners and 2 source fixtures');
  phase = 'listener';
  server = express().use(express.json()).use(mcp).listen(...(usePipe ? [pipe] : [0, '127.0.0.1']));
  await once(server, 'listening');
  const version = '2025-06-18';
  let sequence = 0;
  async function rpc(method, params = {}, expected = 200) {
    phase = params.name || method;
    const id = expected === 204 ? undefined : ++sequence;
    const headers = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
    if (expected !== 401) headers.authorization = 'Bearer ' + key;
    if (method !== 'initialize') headers['MCP-Protocol-Version'] = version;
    const res = await request({ method: 'POST', redirect: 'error', headers,
      body: JSON.stringify({ jsonrpc: '2.0', id, method, params }), signal: AbortSignal.timeout(5000) });
    phase += ' HTTP ' + res.status;
    assert.equal(res.status, expected);
    if (expected === 401) {
      assert.match(res.headers.get('www-authenticate'), /^Bearer resource_metadata=/);
      await res.text();
      return;
    }
    assert.equal(res.headers.get('mcp-protocol-version'), version);
    if (expected === 204) return;
    const body = await res.json();
    assert.equal(body.id, id);
    assert.equal(body.jsonrpc, '2.0');
    assert.equal(body.error, undefined);
    return body.result;
  }
  async function tool(name, args = {}, denied = null) {
    const result = await rpc('tools/call', { name, arguments: args });
    if (denied) {
      assert.equal(result.isError, true);
      assert.match(result.content[0].text, denied);
      return;
    }
    assert.ok(!result.isError);
    exercised.add(name);
    return result.structuredContent;
  }
  await rpc('initialize', {}, 401);
  const init = await rpc('initialize', { protocolVersion: version, capabilities: {}, clientInfo: { name: 'qa27', version: '1.0' } });
  assert.equal(init.protocolVersion, version);
  assert.equal(init.serverInfo.name, 'StudyPod');
  await rpc('notifications/initialized', {}, 204);
  const { tools } = await rpc('tools/list');
  for (const name of ['list_notebooks','search_notebook','get_source','create_note','list_notes','get_note'])
    assert.ok(tools.some(t => t.name === name));
  emit('PASS anonymous 401 challenge, initialize ' + version + ', initialized 204, ' + tools.length + ' tools');
  const { notebooks } = await tool('list_notebooks');
  assert.deepEqual(notebooks.map(n => n.id), [allowed]);
  const notebookId = notebooks[0].id;
  await tool('list_notes', { notebookId: other }, /not authorized/);
  await tool('list_tasks', { notebookId }, /tasks:read/);
  assert.equal((await tool('list_notes', { notebookId })).notes.length, 0);
  emit('PASS only allowed notebook visible, second notebook and missing tasks scope denied, zero notes initially');
  const { matches } = await tool('search_notebook', { notebookId, query: 'Cedar blue trays' });
  assert.equal(matches[0].sourceId, 'qa-cedar');
  const source = await tool('get_source', { notebookId, sourceId: matches[0].sourceId });
  assert.equal(source.content, evidence);
  const content = 'QA finding [' + source.id + '] ' + source.content;
  const saved = await tool('create_note', { notebookId, content });
  assert.ok(saved.saved && saved.id);
  const { notes } = await tool('list_notes', { notebookId });
  assert.deepEqual(notes.map(n => n.id), [saved.id]);
  const note = await tool('get_note', { notebookId, noteId: notes[0].id });
  assert.equal(note.content, content);
  assert.equal(note.notebookId, notebookId);
  assert.equal(note.id, saved.id);
  emit('PASS Cedar 17 outranked Maple 41, read full source, created and re-read one exact note with its source ID');
  await tool('run_agent_mission', { missionId: 'synthetic-no-mission' }, /missions:write/);
  key = 'spm_' + randomBytes(32).toString('hex');
  await db.createApiKey('qa-full-key', user, hashApiKey(key), 'qa', 'Scoped full QA',
    JSON.stringify(['notebooks:read','sources:read','notes:read','notes:create','tasks:read','tasks:write','missions:read','missions:write']), [allowed]);
  // A key explicitly listing the foreign ID still cannot cross owner boundaries.
  const fullKey = key;
  key = 'spm_' + randomBytes(32).toString('hex');
  await db.createApiKey('foreign-check', user, hashApiKey(key), 'qa', 'Owner boundary fixture',
    JSON.stringify(['notebooks:read', 'notes:read']), ['foreign-notebook']);
  assert.equal((await tool('list_notebooks')).notebooks.length, 0);
  await tool('list_notes', { notebookId: 'foreign-notebook' }, /Notebook not found/);
  key = fullKey;
  emit('PASS foreign owner denied even when key lists that notebook');
  const overview = await tool('get_notebook_overview', { notebookId });
  assert.ok(overview);
  assert.equal((await tool('list_tasks', { notebookId })).tasks.length, 0);
  const { task } = await tool('create_task', { notebookId, content: 'Check synthetic Cedar count', priority: 'high' });
  assert.ok(task.id);
  assert.equal((await tool('update_task', { notebookId, taskId: task.id, status: 'completed', result: 'Verified 17' })).task.status, 'completed');
  const tasks = (await tool('list_tasks', { notebookId })).tasks;
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].status, 'completed');
  assert.equal((await tool('list_agent_missions', { notebookId })).missions.length, 0);
  const mission = await tool('create_agent_mission', { notebookId, goal: 'Review synthetic Cedar evidence', maxNotes: 0 });
  assert.equal(mission.status, 'ready');
  const missions = (await tool('list_agent_missions', { notebookId })).missions;
  assert.equal(missions.length, 1);
  assert.equal(missions[0].id, mission.id);
  assert.equal(missions[0].status, 'ready');
  await tool('run_agent_mission', { missionId: 'synthetic-no-mission' }, /Mission not found/);
  const run = await tool('run_agent_mission', { missionId: mission.id });
  assert.equal(run.mission.status, 'completed');
  assert.ok(run.result.noteId);
  assert.ok(run.result.answer.includes('17'));
  assert.ok(run.result.citations.some(c => c.source_id === 'qa-cedar'));
  assert.equal(modelCalls, 1);
  const report = await tool('get_note', { notebookId, noteId: run.result.noteId });
  assert.ok(report.content.includes('17'));
  assert.equal((await tool('list_agent_missions', {notebookId})).missions[0].status, 'completed');
  assert.equal(exercised.size, 13);
  assert.deepEqual([...exercised].sort(), tools.map(t => t.name).sort());
  emit('PASS transport: ' + (usePipe ? 'Windows named pipe (not TCP)' : 'real loopback TCP'));
  emit('PASS all 13 distinct tools including real mission orchestration, synthetic model response, validated source citation, report note and completed persistence; mock model calls: ' + modelCalls);
} catch (e) {
  const safe = value => /^[A-Z_0-9]{2,40}$/.test(value || '') ? value : '';
  emit('FAIL ' + phase + ' ' + safe(e.code) + ' ' + safe(e.cause?.code));
  emit(e.name); // Never print request headers or key-bearing error objects.
  process.exitCode = 1;
} finally {
  if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
  clearTimeout(watchdog);
}
process.exit(process.exitCode || 0);
