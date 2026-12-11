import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createEditor, EditorError } from '../src/editor.js';
import { tripContent, requestText } from '../src/prompt.js';

const JPEG = '/9j/4AAQSkZJRgABAQ==';

const MEDIA = [
  {
    id: 'c1', kind: 'video', orientation: 'portrait', takenAt: 'day 1, 2:14 PM', favorite: false, durationSec: 24.3,
    frames: [
      { atSec: 3, brightness: 0.5, motion: 0.02, image: JPEG },
      { atSec: 12, brightness: 0.4, motion: null, image: JPEG },
    ],
    loudnessDb: [-40, -38.5, -60],
  },
  { id: 'p1', kind: 'photo', orientation: 'landscape', takenAt: 'day 1, 3:00 PM', favorite: true, image: JPEG },
  { id: 'c2', kind: 'video', orientation: 'portrait', takenAt: null, favorite: false, durationSec: 18.1, frames: [{ atSec: 9, brightness: 0.6, motion: 0.3, image: JPEG }], loudnessDb: [] },
];
const TRIP = { place: 'Lisbon, Portugal', dates: 'Jun 3, 2026' };

const GOOD = {
  title: ' Lisbon Days ',
  lengthGoal: { minSec: 15, maxSec: 30 },
  shots: [
    { id: 'c1', startSec: 3, endSec: 7.004 },
    { id: 'p1', startSec: 0, endSec: 2.5 },
    { id: 'c2', startSec: 2, endSec: 6 },
    { id: 'c1', startSec: 12, endSec: 16 },
    { id: 'c2', startSec: 10, endSec: 13.5 },
  ],
  notes: ['Opened on the tram climbing the hill', 'Ended on the quiet street'],
};
const BAD = { ...GOOD, shots: [{ id: 'c2', startSec: 15, endSec: 20 }, ...GOOD.shots.slice(1)] };

const reply = (edit, extra = {}) => ({
  model: 'claude-opus-5-5',
  stop_reason: 'end_turn',
  content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: typeof edit === 'string' ? edit : JSON.stringify(edit) }],
  usage: { input_tokens: 1000, output_tokens: 500, cache_read_input_tokens: 0, cache_creation_input_tokens: 20000 },
  ...extra,
});

function fakeModel(replies) {
  const calls = [];
  const ask = async (content) => {
    calls.push(content);
    const next = replies[calls.length - 1];
    if (!next) throw new Error('unexpected extra call');
    return next;
  };
  return { ask, calls };
}

describe('makeEdit', () => {
  test('returns a checked edit, trimmed and rounded, with its length and cost', async () => {
    const model = fakeModel([reply(GOOD)]);
    const result = await createEditor({ ask: model.ask })({ trip: TRIP, media: MEDIA });
    assert.equal(model.calls.length, 1);
    assert.equal(result.edit.title, 'Lisbon Days');
    assert.equal(result.edit.shots[0].endSec, 7);
    assert.equal(result.attempts, 1);
    assert.equal(result.lengthSec, 16);
    // 1000 in x $4 + 500 out x $20 + 20000 cache writes x $5, per million
    assert.equal(result.costUsd, 0.114);
  });

  test('sends a bad edit back once with its problems, then accepts the fix', async () => {
    const model = fakeModel([reply(BAD), reply(GOOD)]);
    const result = await createEditor({ ask: model.ask })({ trip: TRIP, media: MEDIA });
    assert.equal(result.attempts, 2);
    const retry = model.calls[1].map((b) => b.text || '').join('\n');
    assert.match(retry, /only 18.1 s long/);
    assert.match(retry, /Your edit was:/);
    assert.equal(result.usage.cache_creation_input_tokens, 40000);
  });

  test('fails with invalid_edit when the second edit is bad too', async () => {
    const model = fakeModel([reply(BAD), reply('not json')]);
    await assert.rejects(createEditor({ ask: model.ask })({ trip: TRIP, media: MEDIA }), (error) => {
      assert.ok(error instanceof EditorError);
      assert.equal(error.code, 'invalid_edit');
      assert.deepEqual(error.problems, ['The reply was not a JSON edit.']);
      return true;
    });
    assert.equal(model.calls.length, 2);
  });

  test('a refusal is reported as unavailable, not retried', async () => {
    const model = fakeModel([reply('', { stop_reason: 'refusal', content: [] })]);
    await assert.rejects(createEditor({ ask: model.ask })({ trip: TRIP, media: MEDIA }), { code: 'unavailable' });
    assert.equal(model.calls.length, 1);
  });

  test('a cut-off reply is retried', async () => {
    const model = fakeModel([reply('{"title":', { stop_reason: 'max_tokens' }), reply(GOOD)]);
    const result = await createEditor({ ask: model.ask })({ trip: TRIP, media: MEDIA });
    assert.equal(result.attempts, 2);
  });
});

describe('prompt', () => {
  test('shows every frame and photo once, with the cache breakpoint at the end of the trip', () => {
    const blocks = tripContent({ trip: TRIP, media: MEDIA });
    assert.equal(blocks.filter((b) => b.type === 'image').length, 4);
    assert.deepEqual(blocks[blocks.length - 1].cache_control, { type: 'ephemeral' });
    assert.equal(blocks.filter((b) => b.cache_control).length, 1);
    const text = blocks.map((b) => b.text || '').join('\n');
    assert.match(text, /Trip: Lisbon, Portugal, Jun 3, 2026\. 2 clips and 1 photos/);
    assert.match(text, /c1: video clip, 24.3 s long, portrait, taken day 1, 2:14 PM/);
    assert.match(text, /c1 loudness per second \(dB\): 00s -40, 01s -38, 02s -60/);
    assert.match(text, /c2 has no sound/);
    assert.match(text, /c1 at 3.0 s \(brightness 0.50, motion 0.02\)/);
    assert.match(text, /p1: photo, landscape, taken day 1, 3:00 PM, marked as a favorite/);
  });

  test('the trip part is the same for the first edit and for changes', () => {
    const a = JSON.stringify(tripContent({ trip: TRIP, media: MEDIA }));
    const b = JSON.stringify(tripContent({ trip: TRIP, media: MEDIA }));
    assert.equal(a, b);
  });

  test('a change carries the current edit, earlier requests and the new request', () => {
    const text = requestText({ current: GOOD, request: 'shorter', history: ['more people'] });
    assert.match(text, /The current edit:\n\{"title"/);
    assert.match(text, /- more people/);
    assert.match(text, /The person now asks: "shorter"/);
    assert.equal(requestText({}), 'Make the first edit of this reel.');
  });
});
