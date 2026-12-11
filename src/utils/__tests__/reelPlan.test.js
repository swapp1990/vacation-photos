const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const {
  REEL_DEFAULTS,
  MAX_ZOOM,
  selectReelShots,
  hasEnoughShots,
  clipCuts,
  clipCutCount,
  prepWidthFor,
  motionFor,
  buildReelPlan,
} = require('../reelPlan.js');

// Photo-only selection, as the photo tests below expect
function selectReelPhotos(photos, options) {
  return selectReelShots(photos, options).map((shot) => shot.item);
}

const T0 = 1_780_000_000_000;
const MIN = 60_000;

function photo(id, minutes, extra = {}) {
  return { id, creationTime: T0 + minutes * MIN, width: 3024, height: 4032, ...extra };
}
function video(id, minutes, seconds, extra = {}) {
  return { id, creationTime: T0 + minutes * MIN, width: 1080, height: 1920, mediaType: 'video', duration: seconds, ...extra };
}

describe('selectReelPhotos', () => {
  test('keeps time order and every photo when there are few', () => {
    const picks = selectReelPhotos([photo('c', 20), photo('a', 0), photo('b', 10)]);
    assert.deepEqual(picks.map((p) => p.id), ['a', 'b', 'c']);
  });

  test('drops screenshots and photos without a time', () => {
    const picks = selectReelPhotos([
      photo('a', 0),
      photo('shot', 5, { mediaSubtypes: ['screenshot'] }),
      { id: 'no-time', width: 10, height: 10 },
      photo('b', 10),
    ]);
    assert.deepEqual(picks.map((p) => p.id), ['a', 'b']);
  });

  test('keeps one photo per burst, preferring a favorite', () => {
    const burst = [
      { id: 'b1', creationTime: T0 + 1000 },
      { id: 'b2', creationTime: T0 + 3000, isFavorite: true },
      { id: 'b3', creationTime: T0 + 5000 },
    ];
    const picks = selectReelPhotos([...burst, photo('later', 30)]);
    assert.deepEqual(picks.map((p) => p.id), ['b2', 'later']);
  });

  test('without a favorite, keeps the middle photo of a burst', () => {
    const burst = [
      { id: 'b1', creationTime: T0 },
      { id: 'b2', creationTime: T0 + 2000 },
      { id: 'b3', creationTime: T0 + 4000 },
    ];
    assert.deepEqual(selectReelPhotos(burst).map((p) => p.id), ['b2']);
  });

  test('spreads picks evenly over a long trip', () => {
    const many = Array.from({ length: 120 }, (_, i) => photo(`p${i}`, i * 10));
    const picks = selectReelPhotos(many, { maxPhotos: 12 });
    assert.equal(picks.length, 12);
    const indexes = picks.map((p) => Number(p.id.slice(1)));
    // One pick from each tenth of the trip, in order.
    indexes.forEach((value, i) => {
      assert.ok(value >= i * 10 && value < (i + 1) * 10, `pick ${i} was p${value}`);
    });
  });

  test('prefers a favorite within each stretch of the trip', () => {
    const many = Array.from({ length: 24 }, (_, i) =>
      photo(`p${i}`, i * 10, i === 1 ? { isFavorite: true } : {})
    );
    const picks = selectReelPhotos(many, { maxPhotos: 12 });
    assert.equal(picks[0].id, 'p1');
  });

  test('another variant picks other photos but keeps the trip order', () => {
    const many = Array.from({ length: 120 }, (_, i) => photo(`p${i}`, i * 10));
    const first = selectReelPhotos(many, { maxPhotos: 12 }).map((p) => p.id);
    const second = selectReelPhotos(many, { maxPhotos: 12, variant: 1 }).map((p) => p.id);
    assert.equal(second.length, 12);
    assert.notDeepEqual(second, first);
    const order = second.map((id) => Number(id.slice(1)));
    assert.deepEqual(order, [...order].sort((a, b) => a - b));
  });

  test('a favorite stays in every variant', () => {
    const many = Array.from({ length: 24 }, (_, i) =>
      photo(`p${i}`, i * 10, i === 1 ? { isFavorite: true } : {})
    );
    for (const variant of [0, 1, 2, 5]) {
      assert.equal(selectReelPhotos(many, { maxPhotos: 12, variant })[0].id, 'p1');
    }
  });

  test('handles empty input', () => {
    assert.deepEqual(selectReelPhotos([]), []);
    assert.deepEqual(selectReelPhotos(undefined), []);
  });
});

describe('prepWidthFor', () => {
  test('shrinks a large portrait photo to just cover the frame at max zoom', () => {
    const width = prepWidthFor(3024, 4032);
    const scale = width / 3024;
    assert.ok(4032 * scale >= REEL_DEFAULTS.height * MAX_ZOOM - 1);
    assert.ok(width < 3024);
  });

  test('a landscape photo keeps enough height for the frame', () => {
    const width = prepWidthFor(4032, 3024);
    assert.ok(3024 * (width / 4032) >= REEL_DEFAULTS.height * MAX_ZOOM - 1);
  });

  test('never enlarges a small photo', () => {
    assert.equal(prepWidthFor(1000, 1500), null);
    assert.equal(prepWidthFor(0, 0), null);
  });
});

describe('motionFor', () => {
  test('landscape photos pan sideways, alternating direction', () => {
    const a = motionFor(0, 4000, 3000);
    const b = motionFor(1, 4000, 3000);
    assert.ok(a.toX > a.fromX);
    assert.ok(b.toX < b.fromX);
    assert.equal(a.fromY, a.toY);
  });

  test('portrait photos zoom, alternating in and out', () => {
    const a = motionFor(0, 3000, 4000);
    const b = motionFor(1, 3000, 4000);
    assert.ok(a.toScale > a.fromScale);
    assert.ok(b.toScale < b.fromScale);
    assert.ok(Math.max(a.toScale, b.fromScale) <= MAX_ZOOM);
  });

  test('every value stays in range', () => {
    for (const [w, h] of [[4000, 3000], [3000, 4000], [2000, 2000]]) {
      for (const i of [0, 1]) {
        const m = motionFor(i, w, h);
        for (const key of ['fromX', 'fromY', 'toX', 'toY']) {
          assert.ok(m[key] >= 0 && m[key] <= 1, `${key}=${m[key]}`);
        }
        assert.ok(m.fromScale >= 1 && m.toScale >= 1);
      }
    }
  });
});

describe('buildReelPlan', () => {
  const images = [
    { uri: 'file:///a.jpg', width: 1500, height: 2000 },
    { uri: 'file:///b.jpg', width: 2600, height: 1950 },
    { uri: 'file:///c.jpg', width: 1500, height: 2000 },
  ];

  test('slides overlap by the crossfade and the plan ends with the last slide', () => {
    const plan = buildReelPlan(images, { title: 'Kyoto', subtitle: 'Apr 3 - Apr 9, 2026' });
    const { slides, transitionMs } = plan;
    for (let i = 0; i < slides.length - 1; i++) {
      const end = slides[i].startMs + slides[i].durationMs;
      assert.equal(end - slides[i + 1].startMs, transitionMs);
    }
    const last = slides[slides.length - 1];
    assert.equal(last.startMs + last.durationMs, plan.durationMs);
  });

  test('uses the title slide length first and the default length after', () => {
    const plan = buildReelPlan(images, { title: 'Kyoto' });
    assert.equal(plan.slides[0].startMs, 0);
    assert.equal(plan.slides[1].startMs, REEL_DEFAULTS.titleSlideMs);
    assert.equal(plan.slides[2].startMs, REEL_DEFAULTS.titleSlideMs + REEL_DEFAULTS.slideMs);
    assert.equal(
      plan.durationMs,
      REEL_DEFAULTS.titleSlideMs + 2 * REEL_DEFAULTS.slideMs + REEL_DEFAULTS.lastSlideExtraMs
    );
  });

  test('twelve photos make a reel under 30 seconds', () => {
    const twelve = Array.from({ length: 12 }, () => images[0]);
    const plan = buildReelPlan(twelve, { title: 'Kyoto' });
    assert.ok(plan.durationMs > 20_000 && plan.durationMs < 30_000, `${plan.durationMs}`);
  });

  test('title shows on the first slide; outro stays to the very end', () => {
    const plan = buildReelPlan(images, { title: 'Kyoto', subtitle: 'Apr 2026' });
    assert.equal(plan.title.text, 'Kyoto');
    assert.equal(plan.title.subtitle, 'Apr 2026');
    assert.ok(plan.title.endMs <= plan.slides[1].startMs + plan.transitionMs);
    assert.ok(plan.outro.endMs > plan.durationMs);
    assert.equal(plan.outro.text, REEL_DEFAULTS.outroText);
  });

  test('title and outro can be left out', () => {
    const plan = buildReelPlan(images, { outroText: '' });
    assert.equal(plan.title, null);
    assert.equal(plan.outro, null);
    assert.equal(plan.durationMs, REEL_DEFAULTS.titleSlideMs + 2 * REEL_DEFAULTS.slideMs);
  });

  test('a single photo still makes a valid plan', () => {
    const plan = buildReelPlan([images[0]], { title: 'Kyoto' });
    assert.equal(plan.slides.length, 1);
    assert.equal(plan.slides[0].durationMs, plan.durationMs);
  });

  test('another variant flips the motion directions', () => {
    const a = buildReelPlan(images);
    const b = buildReelPlan(images, { variant: 1 });
    assert.ok(a.slides[0].motion.toScale > a.slides[0].motion.fromScale);
    assert.ok(b.slides[0].motion.toScale < b.slides[0].motion.fromScale);
  });

  test('refuses an empty photo list', () => {
    assert.throws(() => buildReelPlan([]), /at least one photo/);
  });

  test('passes the frame settings through for the renderer', () => {
    const plan = buildReelPlan(images);
    assert.equal(plan.width, 1080);
    assert.equal(plan.height, 1920);
    assert.equal(plan.fps, 30);
    assert.ok(plan.bitRate > 0);
  });
});

describe('clip cuts', () => {
  test('a short clip is used whole', () => {
    assert.equal(clipCutCount(3000), 1);
    assert.deepEqual(clipCuts(2000), [{ clipStartMs: 0, clipDurationMs: 2000 }]);
  });

  test('a long clip gives one cut per 7 s of footage, at most 3', () => {
    assert.equal(clipCutCount(18_100), 2);
    assert.equal(clipCutCount(24_300), 3);
    assert.equal(clipCutCount(120_000), 3);
  });

  test('cuts lie inside the clip, in order, away from its first and last tenth', () => {
    for (const variant of [0, 1, 2]) {
      const cuts = clipCuts(24_300, 3, variant);
      assert.equal(cuts.length, 3);
      let previousEnd = 0;
      for (const cut of cuts) {
        assert.equal(cut.clipDurationMs, REEL_DEFAULTS.clipCutMs);
        assert.ok(cut.clipStartMs >= 24_300 * 0.1 - 1, `start ${cut.clipStartMs}`);
        assert.ok(cut.clipStartMs + cut.clipDurationMs <= 24_300 * 0.9 + 1, `end ${cut.clipStartMs + cut.clipDurationMs}`);
        assert.ok(cut.clipStartMs >= previousEnd, 'cuts overlap');
        previousEnd = cut.clipStartMs + cut.clipDurationMs;
      }
    }
  });

  test('another variant takes other parts of the clip', () => {
    assert.notDeepEqual(clipCuts(24_300, 3, 0), clipCuts(24_300, 3, 1));
  });
});

describe('selectReelShots with videos', () => {
  test('two long clips become several cuts, in time order', () => {
    const shots = selectReelShots([video('b', 3, 18.1), video('a', 0, 24.3)]);
    assert.deepEqual(shots.map((s) => s.item.id), ['a', 'a', 'a', 'b', 'b']);
    assert.ok(shots.every((s) => s.kind === 'video'));
    for (const shot of shots) {
      assert.ok(shot.clipStartMs + shot.clipDurationMs <= shot.item.duration * 1000);
    }
    assert.ok(hasEnoughShots(shots));
  });

  test('two short clips are enough for a reel, used whole', () => {
    const shots = selectReelShots([video('a', 0, 2.0), video('b', 0.1, 3.0)]);
    assert.deepEqual(shots.map((s) => [s.item.id, s.clipStartMs, s.clipDurationMs]), [['a', 0, 2000], ['b', 0, 3000]]);
    assert.ok(hasEnoughShots(shots));
  });

  test('one short clip, or a photo and a short clip, are not enough', () => {
    assert.equal(hasEnoughShots(selectReelShots([video('a', 0, 3)])), false);
    assert.equal(hasEnoughShots(selectReelShots([photo('p', 0), video('a', 5, 3)])), false);
    assert.equal(hasEnoughShots(selectReelShots([photo('p', 0), photo('q', 5), photo('r', 10)])), true);
  });

  test('clips under a second are left out', () => {
    const shots = selectReelShots([video('blip', 0, 0.6), photo('p', 1)]);
    assert.deepEqual(shots.map((s) => s.item.id), ['p']);
  });

  test('a video never joins a photo burst', () => {
    const t = (seconds) => seconds / 60;
    const shots = selectReelShots([photo('p1', t(0)), video('v', t(1), 3), photo('p2', t(2))]);
    assert.deepEqual(shots.map((s) => s.item.id), ['p1', 'v', 'p2']);
  });

  test('long clips give fewer cuts so the reel stays within the shot limit', () => {
    const photos = Array.from({ length: 10 }, (_, i) => photo(`p${i}`, i * 30));
    const shots = selectReelShots([...photos, video('v1', 100, 60), video('v2', 400, 60)]);
    assert.equal(shots.length, REEL_DEFAULTS.maxPhotos);
    assert.equal(shots.filter((s) => s.item.id === 'v1').length, 1);
    assert.equal(shots.filter((s) => s.item.id === 'v2').length, 1);
  });

  test('with room, long clips keep all their cuts next to photos', () => {
    const shots = selectReelShots([photo('p', 0), video('v', 30, 60), photo('q', 60)]);
    assert.deepEqual(shots.map((s) => s.item.id), ['p', 'v', 'v', 'v', 'q']);
  });
});

describe('buildReelPlan with clips', () => {
  const clipShot = (id, clipStartMs, clipDurationMs) => ({
    kind: 'video', uri: `file:///${id}.MOV`, width: 1080, height: 1920, clipStartMs, clipDurationMs,
  });
  const photoShot = { uri: 'file:///a.jpg', width: 1500, height: 2000 };

  test('a clip plays its whole cut, and the crossfade comes out of its end', () => {
    const plan = buildReelPlan([clipShot('a', 4000, 3000), photoShot, clipShot('b', 0, 2000)], { title: 'Salt Lake' });
    const [first, second, third] = plan.slides;
    assert.equal(first.kind, 'video');
    assert.equal(first.clipStartMs, 4000);
    assert.equal(first.durationMs, 3000);
    assert.equal(second.startMs, 3000 - plan.transitionMs);
    assert.equal(second.kind, 'photo');
    assert.equal(third.durationMs, 2000);
    assert.equal(third.startMs + third.durationMs, plan.durationMs);
    assert.deepEqual(first.motion, { fromScale: 1, toScale: 1, fromX: 0.5, fromY: 0.5, toX: 0.5, toY: 0.5 });
  });

  test('a very short clip still stays on screen a moment', () => {
    const plan = buildReelPlan([clipShot('a', 0, 1000), clipShot('b', 0, 3000)]);
    assert.equal(plan.slides[1].startMs, REEL_DEFAULTS.minClipShownMs);
  });

  test('the title stays up past a short first clip but is gone before the outro', () => {
    const plan = buildReelPlan([clipShot('a', 0, 2000), clipShot('b', 0, 3000)], { title: 'Burney' });
    assert.ok(plan.title.endMs > plan.slides[1].startMs, 'title ends with the first clip');
    assert.ok(plan.title.endMs <= plan.outro.startMs, 'title overlaps the outro');
    assert.ok(plan.title.endMs - plan.title.startMs >= 2000, 'title too short to read');
  });
});
