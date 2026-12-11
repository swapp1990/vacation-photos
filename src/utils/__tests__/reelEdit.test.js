const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const {
  EDITOR_LIMITS,
  selectEditorMedia,
  editToShots,
  editLengthSec,
  longestReelSec,
  checkEdit,
} = require('../reelEdit.js');

const T0 = 1_780_000_000_000;
const MIN = 60_000;

function photo(id, minutes, extra = {}) {
  return { id, creationTime: T0 + minutes * MIN, width: 3024, height: 4032, ...extra };
}
function video(id, minutes, seconds, extra = {}) {
  return { id, creationTime: T0 + minutes * MIN, width: 1080, height: 1920, mediaType: 'video', duration: seconds, ...extra };
}

// Two clips and two photos
const MEDIA = [
  { id: 'c1', kind: 'video', durationSec: 24.3 },
  { id: 'p1', kind: 'photo' },
  { id: 'c2', kind: 'video', durationSec: 18.1 },
  { id: 'p2', kind: 'photo' },
];

function edit(shots, extra = {}) {
  return {
    title: 'Lisbon Days',
    lengthGoal: { minSec: 15, maxSec: 30 },
    shots,
    notes: ['Opened on the tram climbing the hill', 'Ended on the quiet street'],
    ...extra,
  };
}

const GOOD_SHOTS = [
  { id: 'c1', startSec: 3, endSec: 7 },
  { id: 'p1', startSec: 0, endSec: 2.5 },
  { id: 'c2', startSec: 2, endSec: 6 },
  { id: 'c1', startSec: 12, endSec: 16 },
  { id: 'p2', startSec: 0, endSec: 3 },
];

describe('selectEditorMedia', () => {
  test('numbers clips and photos separately, in time order', () => {
    const media = selectEditorMedia([video('v2', 30, 10), photo('a', 0), video('v1', 10, 5), photo('b', 20)]);
    assert.deepEqual(media.map((m) => [m.id, m.item.id]), [['p1', 'a'], ['c1', 'v1'], ['p2', 'b'], ['c2', 'v2']]);
  });

  test('samples frames spread over each clip, about one per 2.5 s, 2 to 6', () => {
    const media = selectEditorMedia([video('short', 0, 2), video('mid', 1, 10), video('long', 2, 120)]);
    const byItem = Object.fromEntries(media.map((m) => [m.item.id, m.frameTimesMs]));
    assert.deepEqual(byItem.short, [500, 1500]);
    assert.deepEqual(byItem.mid, [1250, 3750, 6250, 8750]);
    assert.equal(byItem.long.length, 6);
    for (const times of Object.values(byItem)) {
      assert.ok(times.every((t, i) => i === 0 || t > times[i - 1]));
    }
  });

  test('skips screenshots, clips under a second and items with no time', () => {
    const media = selectEditorMedia([
      photo('a', 0),
      photo('shot', 1, { mediaSubtypes: ['screenshot'] }),
      video('blip', 2, 0.6),
      { id: 'no-time', width: 1, height: 1 },
    ]);
    assert.deepEqual(media.map((m) => m.item.id), ['a']);
  });

  test('keeps one photo per burst, the favorite when there is one', () => {
    const t = (s) => T0 + s * 1000;
    const media = selectEditorMedia([
      { id: 'b1', creationTime: t(0) },
      { id: 'b2', creationTime: t(1), isFavorite: true },
      { id: 'b3', creationTime: t(2) },
      { id: 'later', creationTime: t(600) },
    ]);
    assert.deepEqual(media.map((m) => m.item.id), ['b2', 'later']);
  });

  test('stays within the image limit: clips lose frames before photos go', () => {
    const items = [];
    for (let i = 0; i < 20; i++) items.push(video(`v${i}`, i * 10, 30));
    for (let i = 0; i < 40; i++) items.push(photo(`p${i}`, i * 10 + 5));
    const media = selectEditorMedia(items);
    const frames = media.reduce((sum, m) => sum + (m.frameTimesMs ? m.frameTimesMs.length : 0), 0);
    const photos = media.filter((m) => m.kind === 'photo').length;
    assert.equal(media.filter((m) => m.kind === 'video').length, 20);
    assert.equal(photos, EDITOR_LIMITS.maxPhotos);
    assert.ok(frames + photos <= EDITOR_LIMITS.maxImages, `${frames + photos} images`);
    assert.ok(media.every((m) => m.kind === 'photo' || m.frameTimesMs.length >= 2));
  });

  test('caps clips at the clip limit, spread over the trip', () => {
    const items = [];
    for (let i = 0; i < 100; i++) items.push(video(`v${i}`, i, 3));
    const media = selectEditorMedia(items);
    assert.equal(media.length, EDITOR_LIMITS.maxClips);
    assert.equal(media[0].item.id, 'v1');
    assert.equal(media[media.length - 1].item.id, 'v98');
  });
});

describe('edit length', () => {
  test('is the shot lengths added up, less 0.5 s per crossfade', () => {
    // 4 + 2.5 + 4 + 4 + 3 = 17.5, less 4 crossfades
    assert.equal(editLengthSec(edit(GOOD_SHOTS), MEDIA), 15.5);
  });

  test('the longest reel uses every clip whole and every photo at 4 s', () => {
    assert.equal(longestReelSec([{ id: 'c1', kind: 'video', durationSec: 2.2 }, { id: 'c2', kind: 'video', durationSec: 3.1 }]), 4.8);
  });
});

describe('editToShots', () => {
  test('makes clip cuts and set-length photos for the renderer', () => {
    const files = new Map([
      ['c1', { kind: 'video', uri: 'file:///c1.mov', width: 1080, height: 1920 }],
      ['p1', { kind: 'photo', uri: 'file:///p1.jpg', width: 900, height: 1200 }],
    ]);
    const shots = editToShots({ shots: [{ id: 'c1', startSec: 3.25, endSec: 7 }, { id: 'p1', startSec: 0, endSec: 2.5 }] }, files);
    assert.deepEqual(shots, [
      { kind: 'video', uri: 'file:///c1.mov', width: 1080, height: 1920, clipStartMs: 3250, clipDurationMs: 3750 },
      { kind: 'photo', uri: 'file:///p1.jpg', width: 900, height: 1200, lengthMs: 2500 },
    ]);
  });
});

describe('checkEdit', () => {
  test('passes a good edit and reports its length', () => {
    const result = checkEdit(edit(GOOD_SHOTS), MEDIA);
    assert.deepEqual(result.problems, []);
    assert.equal(result.ok, true);
    assert.equal(result.lengthSec, 15.5);
  });

  test('rejects a cut past the end of its clip', () => {
    const shots = [...GOOD_SHOTS.slice(0, 2), { id: 'c2', startSec: 15, endSec: 20 }, ...GOOD_SHOTS.slice(3)];
    const result = checkEdit(edit(shots), MEDIA);
    assert.equal(result.ok, false);
    assert.match(result.problems.join(' '), /c2.*only 18.1 s long/);
  });

  test('rejects a shot that names media the editor was not shown', () => {
    const result = checkEdit(edit([...GOOD_SHOTS, { id: 'c9', startSec: 0, endSec: 2 }]), MEDIA);
    assert.equal(result.ok, false);
    assert.match(result.problems.join(' '), /"c9"/);
  });

  test('rejects two shots of the same moment and a photo used twice', () => {
    const shots = [
      { id: 'c1', startSec: 3, endSec: 7 },
      { id: 'p1', startSec: 0, endSec: 3 },
      { id: 'c1', startSec: 6, endSec: 10 },
      { id: 'p1', startSec: 0, endSec: 3 },
      { id: 'c2', startSec: 0, endSec: 4 },
    ];
    const problems = checkEdit(edit(shots), MEDIA).problems.join(' ');
    assert.match(problems, /same moment of c1/);
    assert.match(problems, /photo p1 a second time/);
  });

  test('rejects shots that are too short or too long', () => {
    const shots = [
      { id: 'c1', startSec: 0, endSec: 0.6 },
      { id: 'c2', startSec: 0, endSec: 12 },
      { id: 'p1', startSec: 0, endSec: 6 },
      { id: 'p2', startSec: 1, endSec: 3 },
    ];
    const problems = checkEdit(edit(shots), MEDIA).problems.join(' ');
    assert.match(problems, /Shot 1 \(c1\) is 0.6 s/);
    assert.match(problems, /Shot 2 \(c2\) is 12 s/);
    assert.match(problems, /photo for 6 s/);
    assert.match(problems, /startSec must be 0/);
  });

  test('holds the reel to its length goal, within half a second', () => {
    const tooShort = checkEdit(edit(GOOD_SHOTS.slice(0, 3)), MEDIA);
    assert.equal(tooShort.ok, false);
    assert.match(tooShort.problems.join(' '), /runs 9.5 s; it must be 15 s to 30 s/);

    // "Keep it under 10 seconds": the editor sets a goal of 8-10 s
    const short = checkEdit(edit(GOOD_SHOTS.slice(0, 3), { lengthGoal: { minSec: 8, maxSec: 10 } }), MEDIA);
    assert.deepEqual(short.problems, []);

    const over = checkEdit(edit(GOOD_SHOTS, { lengthGoal: { minSec: 8, maxSec: 10 } }), MEDIA);
    assert.equal(over.ok, false);
  });

  test('lets a trip with little footage make the longest reel it can', () => {
    const media = [{ id: 'c1', kind: 'video', durationSec: 2.2 }, { id: 'c2', kind: 'video', durationSec: 3.1 }];
    const result = checkEdit(edit([{ id: 'c1', startSec: 0, endSec: 2.2 }, { id: 'c2', startSec: 0, endSec: 3.1 }]), media);
    assert.deepEqual(result.problems, []);
    assert.equal(result.lengthSec, 4.8);
  });

  test('rejects goals over 60 s', () => {
    const result = checkEdit(edit(GOOD_SHOTS, { lengthGoal: { minSec: 50, maxSec: 90 } }), MEDIA);
    assert.match(result.problems.join(' '), /lengthGoal/);
  });

  test('wants 2 to 4 notes that never name clips by id or file name', () => {
    assert.match(checkEdit(edit(GOOD_SHOTS, { notes: ['Only one'] }), MEDIA).problems.join(' '), /2 to 4 notes/);
    const ids = checkEdit(edit(GOOD_SHOTS, { notes: ['Opened on c1', 'Ended on the street'] }), MEDIA);
    assert.match(ids.problems.join(' '), /Note 1 names a clip/);
    const files = checkEdit(edit(GOOD_SHOTS, { notes: ['Cut IMG_1234 short', 'Ended on IMG_5678.MOV'] }), MEDIA);
    assert.equal(files.problems.filter((p) => /names a clip/.test(p)).length, 2);
  });

  test('wants a short title', () => {
    assert.match(checkEdit(edit(GOOD_SHOTS, { title: ' ' }), MEDIA).problems.join(' '), /title is empty/);
    assert.match(checkEdit(edit(GOOD_SHOTS, { title: 'x'.repeat(41) }), MEDIA).problems.join(' '), /41 characters/);
  });

  test('rejects a missing or malformed edit without throwing', () => {
    assert.equal(checkEdit(null, MEDIA).ok, false);
    assert.equal(checkEdit({ title: 'x', shots: 'nope' }, MEDIA).ok, false);
    assert.equal(checkEdit(edit([{ id: 'c1', startSec: 'a', endSec: 3 }, { id: 'c2', startSec: 0, endSec: 3 }]), MEDIA).ok, false);
  });
});
