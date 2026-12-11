import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, readEditRequest } from '../src/app.js';
import { EditorError } from '../src/editor.js';
import { allowance, limitsFromEnv, memoryUsageStore } from '../src/usage.js';

const JPEG = '/9j/4AAQSkZJRgABAQ==';
const DEVICE = 'device-aaaa-1111';

const media = () => [
  { id: 'c1', kind: 'video', orientation: 'portrait', durationSec: 24.3, frames: [{ atSec: 3, brightness: 0.5, motion: 0.02, image: JPEG }], loudnessDb: [-40] },
  { id: 'p1', kind: 'photo', orientation: 'square', image: JPEG },
];
const EDIT = { title: 'T', lengthGoal: { minSec: 15, maxSec: 30 }, shots: [], notes: [] };
const body = (extra = {}) => ({ reelId: 'reel-0001', trip: { place: 'Somewhere', dates: 'Dec 1' }, media: media(), ...extra });
const silent = { info() {}, warn() {}, error() {} };

describe('readEditRequest', () => {
  test('passes a good first-edit request through, dropping unknown fields', () => {
    const input = readEditRequest({ ...body(), extra: 'x', media: [{ ...media()[0], fileName: 'IMG_1.MOV' }] });
    assert.equal(input.images, 1);
    assert.equal(input.request, null);
    assert.equal(input.media[0].fileName, undefined);
  });

  const rejects = (name, change, pattern) =>
    test(`rejects ${name}`, () => assert.throws(() => readEditRequest(change(body())), pattern));

  rejects('a missing reel id', (b) => ({ ...b, reelId: 'x' }), /reelId/);
  rejects('repeated media ids', (b) => ({ ...b, media: [b.media[0], b.media[0]] }), /repeated/);
  rejects('a kind that does not match the id', (b) => ({ ...b, media: [{ ...b.media[1], kind: 'video' }] }), /kind/);
  rejects('an image that is not a JPEG', (b) => ({ ...b, media: [{ ...b.media[1], image: 'iVBORw0KGgo=' }] }), /JPEG/);
  rejects('a frame past the end of its clip', (b) => ({ ...b, media: [{ ...b.media[0], frames: [{ atSec: 40, brightness: 0.5, image: JPEG }] }] }), /frames\[0\]/);
  rejects('a change with no request', (b) => ({ ...b, current: EDIT, request: '  ' }), /request/);
  rejects('an oversized current edit', (b) => ({ ...b, current: { ...EDIT, notes: ['x'.repeat(9000)] }, request: 'shorter' }), /current/);
  rejects('too many images', (b) => ({
    ...b,
    media: Array.from({ length: 60 }, (_, i) => ({ id: `c${i + 1}`, kind: 'video', orientation: 'portrait', durationSec: 10, frames: Array(2).fill({ atSec: 1, brightness: 0.5, image: JPEG }) })),
  }), /At most 90 images/);
});

describe('allowance', () => {
  const limits = limitsFromEnv({ FREE_AI_REELS: '2', EDITS_PER_REEL: '3', DAILY_EDITS: '5', PRO_DEVICE_IDS: 'pro-device-1' });
  const used = (reelsStarted, reelEdits, dayEdits) => ({ reelsStarted, reelEdits, dayEdits });

  test('lets a free device start reels up to the free limit', () => {
    assert.equal(allowance(used(0, 0, 0), { deviceId: DEVICE }, limits).freeReelsLeft, 1);
    assert.equal(allowance(used(1, 0, 1), { deviceId: DEVICE }, limits).allowed, true);
    assert.match(allowance(used(2, 0, 2), { deviceId: DEVICE }, limits).message, /2 free AI reels/);
  });

  test('keeps changing a reel already started after the free reels are used', () => {
    assert.equal(allowance(used(2, 1, 2), { deviceId: DEVICE }, limits).allowed, true);
  });

  test('Pro has no reel limit but the same fair-use limits', () => {
    assert.equal(allowance(used(50, 0, 0), { deviceId: 'pro-device-1' }, limits).allowed, true);
    assert.match(allowance(used(50, 3, 3), { deviceId: 'pro-device-1' }, limits).message, /its 3 AI edits/);
    assert.match(allowance(used(50, 0, 5), { deviceId: 'pro-device-1' }, limits).message, /today's AI edits/);
  });
});

describe('POST /v1/edits', () => {
  let server;
  let url;
  let editorCalls = 0;
  let nextFailure = null;

  before(async () => {
    const makeEdit = async (input) => {
      editorCalls++;
      if (nextFailure) {
        const error = nextFailure;
        nextFailure = null;
        throw error;
      }
      return {
        edit: { ...EDIT, title: input.current ? 'Changed' : 'First' },
        lengthSec: 20,
        attempts: 1,
        model: 'claude-opus-5-5',
        usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
        costUsd: 0,
      };
    };
    const limits = limitsFromEnv({ FREE_AI_REELS: '2', EDITS_PER_REEL: '20', DAILY_EDITS: '50' });
    server = createServer({ makeEdit, store: memoryUsageStore(), limits, log: silent, rate: () => true });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    url = `http://127.0.0.1:${server.address().port}`;
  });
  after(() => server.close());

  const post = (payload, headers = { 'x-device-id': DEVICE }) =>
    fetch(`${url}/v1/edits`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(payload) })
      .then(async (res) => ({ status: res.status, json: await res.json() }));

  test('health check', async () => {
    const res = await fetch(`${url}/health`);
    assert.deepEqual(await res.json(), { ok: true });
  });

  test('makes a first edit and a change, counting one free reel', async () => {
    const first = await post(body());
    assert.equal(first.status, 200);
    assert.equal(first.json.edit.title, 'First');
    assert.deepEqual(first.json.usage, { pro: false, freeReelsLeft: 1 });
    const change = await post(body({ current: first.json.edit, request: 'shorter' }));
    assert.equal(change.status, 200);
    assert.equal(change.json.edit.title, 'Changed');
    assert.equal(change.json.usage.freeReelsLeft, 1);
  });

  test('refuses a new reel past the free limit, without calling the AI', async () => {
    assert.equal((await post(body({ reelId: 'reel-0002' }))).status, 200);
    const before = editorCalls;
    const third = await post(body({ reelId: 'reel-0003' }));
    assert.equal(third.status, 402);
    assert.equal(third.json.error, 'limit_reached');
    assert.match(third.json.message, /2 free AI reels/);
    assert.equal(editorCalls, before);
  });

  test('needs a device id', async () => {
    const res = await post(body(), {});
    assert.equal(res.status, 400);
    assert.match(res.json.message, /x-device-id/);
  });

  test('reports a bad request without calling the AI', async () => {
    const before = editorCalls;
    const res = await post({ ...body(), media: [] }, { 'x-device-id': 'device-bbbb-2222' });
    assert.equal(res.status, 400);
    assert.equal(editorCalls, before);
  });

  test('an edit that failed its checks twice is a 502, and is not counted', async () => {
    nextFailure = new EditorError('invalid_edit', 'bad', ['Shot 1 is wrong.']);
    const res = await post(body({ reelId: 'reel-0100' }), { 'x-device-id': 'device-cccc-3333' });
    assert.equal(res.status, 502);
    assert.equal(res.json.error, 'invalid_edit');
    const ok = await post(body({ reelId: 'reel-0101' }), { 'x-device-id': 'device-cccc-3333' });
    assert.equal(ok.json.usage.freeReelsLeft, 1);
  });

  test('an AI outage is a 503', async () => {
    nextFailure = Object.assign(new Error('overloaded'), { status: 529 });
    const res = await post(body({ reelId: 'reel-0200' }), { 'x-device-id': 'device-dddd-4444' });
    assert.equal(res.status, 503);
    assert.equal(res.json.error, 'ai_unavailable');
  });
});

describe('rate limit', () => {
  test('turns away an address that sends too many requests', async () => {
    let calls = 0;
    const server = createServer({
      makeEdit: async () => { throw new Error('should not be called'); },
      store: memoryUsageStore(),
      limits: limitsFromEnv({}),
      log: silent,
      rate: () => ++calls <= 1,
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${server.address().port}/v1/edits`;
    const send = () => fetch(url, { method: 'POST', headers: { 'x-device-id': DEVICE }, body: '{}' }).then((r) => r.status);
    assert.equal(await send(), 400);
    assert.equal(await send(), 429);
    server.close();
  });
});
