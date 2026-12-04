import test from 'node:test';
import assert from 'node:assert/strict';
import { replayHistory } from '../history.mjs';

test('replays the turns in order and skips what is not a turn', () => {
  const out = replayHistory([{ role: 'user', text: 'first' }, { role: 'system', text: 'nope' }, null, { role: 'assistant', text: 'second' }, { role: 'user', text: 7 }]);
  assert.match(out, /User: first\n\nYou: second/);
  assert.doesNotMatch(out, /nope/);
});

test('nothing to replay gives nothing', () => {
  for (const h of [undefined, 'text', [], [{ role: 'user', text: '  ' }]]) assert.equal(replayHistory(h), '');
});

test('keeps the newest turns within the size limits', () => {
  const out = replayHistory(Array.from({ length: 20 }, (_, i) => ({ role: 'user', text: `turn-${i} ${'x'.repeat(10000)}` })));
  assert.ok(out.length < 41000, String(out.length));
  assert.match(out, /turn-19 /);
  assert.doesNotMatch(out, /turn-0 /);
});
