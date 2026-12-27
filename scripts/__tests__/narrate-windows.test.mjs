// Offline, cross-platform: node --experimental-vm-modules --experimental-strip-types --test scripts/__tests__/narrate-windows.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { win32 as path } from 'node:path';
import { EventEmitter } from 'node:events';
import { createContext, SourceTextModule, SyntheticModule } from 'node:vm';
import * as sections from '../../src/lib/audio/bookSections.ts';

const source = await readFile(new URL('../narrate-windows.mjs', import.meta.url), 'utf8');
const sample = 'Chapter I\nFirst synthetic sentence.\n\nChapter II\nSecond synthetic sentence.\n\nChapter III\nThird synthetic sentence.';

async function launch(options = {}) {
  const data = Buffer.from(options.text ?? sample);
  const state = { reads: 0, closed: false, mkdir: false, children: [], writes: new Map(), files: [] };
  let offset = 0;
  const filesystem = {
    open: async () => ({
      stat: async () => ({ isFile: () => !options.nonRegular, size: options.size ?? data.length }),
      read: async (buffer, start, length) => {
        state.reads++;
        const count = options.growing ? length : Math.min(length, data.length - offset);
        if (options.growing) buffer.fill(65, start, start + count);
        else data.copy(buffer, start, offset, offset + count);
        offset += count;
        return { bytesRead: count };
      },
      close: async () => { state.closed = true; },
    }),
    mkdir: async () => { state.mkdir = true; },
    statfs: async () => ({ bavail: 1e12, bsize: 4096 }),
    mkdtemp: async () => 'C:\\output\\StudyPod-synthetic',
    readdir: async () => state.files,
    stat: async () => ({ size: 1234 }),
    writeFile: async (name, contents, flags) => {
      assert.equal(flags.flag, 'wx');
      state.writes.set(path.basename(name), contents);
    },
  };
  function spawn(command, args, config) {
    assert.equal(path.basename(command), 'powershell.exe');
    assert.equal(config.windowsHide, true);
    const child = new EventEmitter();
    child.stdin = new EventEmitter();
    child.kill = () => { child.killed = true; queueMicrotask(() => child.finish(1)); };
    child.finish = code => { if (!child.closed) { child.closed = true; child.emit('close', code); } };
    child.stdin.end = json => {
      child.batch = JSON.parse(json);
      if (!options.manual) queueMicrotask(() => {
        state.files.push(...child.batch.entries.map(entry => entry.file));
        child.finish(0);
      });
    };
    config.signal.addEventListener('abort', () => {
      if (!child.closed) { child.aborted = true; child.emit('error', new Error('Aborted')); }
      // A manual process deliberately remains open until the test closes it.
    });
    state.children.push(child);
    return child;
  }
  const fakeProcess = { platform: 'win32', argv: ['node', 'cli', 'C:\\book.txt', 'C:\\output'], env: { SystemRoot: 'C:\\Windows' } };
  const context = createContext({ Buffer, TextDecoder, AbortController, process: fakeProcess, console: { log() {}, error(message) { state.error = message; } } });
  const dependencies = { 'node:child_process': { spawn }, 'node:crypto': { createHash }, 'node:fs/promises': filesystem, 'node:path': path, '../src/lib/audio/bookSections.ts': sections };
  const module = new SourceTextModule(source, { context });
  await module.link(specifier => {
    const dependency = dependencies[specifier];
    assert.ok(dependency, `Unexpected dependency: ${specifier}`);
    return new SyntheticModule(Object.keys(dependency), function () {
      for (const [name, value] of Object.entries(dependency)) this.setExport(name, value);
    }, { context });
  });
  await module.evaluate();
  state.process = fakeProcess;
  return state;
}
async function until(predicate) {
  for (let i = 0; i < 100; i++) {
    if (predicate()) return;
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.fail('CLI did not reach expected state');
}

test('successful batches preserve numbered filenames, order, manifest and playlist', async () => {
  const state = await launch();
  await until(() => state.writes.has('book.m3u8'));
  const manifest = JSON.parse(state.writes.get('book.json'));
  assert.equal(state.children.length, 3);
  assert.equal(manifest.title, "book");
  assert.ok(manifest.tracks.every(track => track.size === 1234));
  assert.deepEqual(manifest.tracks.map(track => track.file), ['001 - book - Chapter I.wav', '002 - book - Chapter II.wav', '003 - book - Chapter III.wav']);
  assert.equal(manifest.sourceSHA256, createHash('sha256').update(sample).digest('hex'));
  assert.equal(state.writes.get('book.m3u8'), manifest.tracks.map(track => track.file).join('\n') + '\n');
  assert.ok(state.closed);
});

for (const [name, options, message, reads] of [
  ['oversized file', { size: 20 * 1024 ** 2 + 1 }, /20 MiB/, 0],
  ['non-regular file', { nonRegular: true }, /regular/, 0],
  ['file growing after stat', { size: 1, growing: true }, /20 MiB/, 1],
  ['decoded character limit', { text: 'a'.repeat(2_000_001) }, /2,000,000/, 2],
]) {
  test(`${name} rejects before output or narrator creation and closes input`, async () => {
    const state = await launch(options);
    await until(() => state.process.exitCode === 1);
    assert.match(state.error, message);
    assert.equal(state.reads, reads);
    assert.equal(state.closed, true);
    assert.equal(state.mkdir, false);
    assert.equal(state.children.length, 0);
  });
}

for (const mode of ['voice failure', 'stdin failure']) {
  test(`${mode} aborts siblings and waits for their close before reporting failure`, async () => {
    const state = await launch({ manual: true });
    await until(() => state.children.length === 3);
    if (mode === 'stdin failure') state.children[0].stdin.emit('error', new Error('Synthetic pipe failure'));
    else state.children[0].finish(1);
    await until(() => state.children[1].aborted);
    assert.equal(state.process.exitCode, undefined, 'must wait for still-open siblings');
    assert.equal(state.children[2].aborted, true);
    state.children[1].finish(1);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(state.process.exitCode, undefined, 'must wait for final sibling');
    state.children[2].finish(1);
    await until(() => state.process.exitCode === 1);
    assert.equal(state.writes.size, 0, 'no final manifest or playlist after failure');
    if (mode === 'stdin failure') assert.equal(state.children[0].killed, true);
  });
}

test('Gutenberg title identifies all files without changing narration', async () => {
  const text = 'Title: The Synthetic Republic\n\nBOOK I.\nA sentence.';
  const state = await launch({ text });
  await until(() => state.writes.has('book.m3u8'));
  const manifest = JSON.parse(state.writes.get('book.json'));
  assert.equal(manifest.title, 'The Synthetic Republic');
  assert.ok(manifest.tracks.every(track => /^\d{3} - The Synthetic Republic - /.test(track.file)));
  assert.deepEqual(state.children.flatMap(child => child.batch.entries).map(entry => entry.text), sections.bookSections(text, 6000).map(entry => sections.narrationText(entry.text)));
});
