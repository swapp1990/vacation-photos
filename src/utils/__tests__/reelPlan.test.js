const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const {
  REEL_DEFAULTS,
  MAX_ZOOM,
  selectReelPhotos,
  prepWidthFor,
  motionFor,
  buildReelPlan,
} = require('../reelPlan.js');

const T0 = 1_780_000_000_000;
const MIN = 60_000;

function photo(id, minutes, extra = {}) {
  return { id, creationTime: T0 + minutes * MIN, width: 3024, height: 4032, ...extra };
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
