// @vitest-environment node
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { validateManualCaptions } from './manualCaptions.js';

const cue = { offset: 42000, text: 'A sentence' };
const check = (metadata, content = 'A sentence') => validateManualCaptions(
  { body: { metadata, content } },
  { status: code => ({ json: () => code }) },
  () => 200,
);
test('allows untimed text, timed JSON and unrelated sources', () => {
  assert.equal(check({ transcriptProvider: 'user', transcriptSegments: [] }), 200);
  assert.equal(check(JSON.stringify({ transcriptMode: 'manual', transcriptSegments: [cue] })), 200);
  assert.equal(check({}, 'x'.repeat(250001)), 200);
});
test('checks content and combined caption size separately', () => {
  assert.equal(check({ transcriptProvider: 'user' }, 'x'.repeat(250001)), 400);
  assert.equal(check({ transcriptMode: 'manual', transcriptSegments: [cue, { ...cue, text: 'x'.repeat(250000) }] }), 400);
});
test('rejects invalid or excessive cues', () => {
  for (const transcriptSegments of [null, {}, [null], [cue, { ...cue, offset: 0 }],
    [{ ...cue, offset: -1 }], [{ ...cue, offset: 1.5 }], [{ ...cue, text: ' ' }], Array(5001).fill(cue)]) {
    assert.equal(check({ transcriptProvider: 'user', transcriptSegments }), 400);
  }
});

test('limits the actual segments regardless of provenance labels', () => {
  assert.equal(check({ transcriptSegments: Array(5001).fill(cue) }), 400);
  assert.equal(check({ transcriptProvider: 'other', transcriptSegments: [null] }), 400);
});
