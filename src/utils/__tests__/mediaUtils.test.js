const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const {
  MEDIA_VERSION,
  mediaVersionToSave,
  isVideo,
  photosOnly,
  formatDuration,
  formatMediaCount,
  mergeMedia,
  toTripItem,
  keepClusterIds,
} = require('../mediaUtils.js');
const { clusterPhotos } = require('../clusteringUtils.js');
const { selectReelShots } = require('../reelPlan.js');

const DAY = 24 * 60 * 60 * 1000;
const T0 = Date.UTC(2026, 5, 3, 15, 0, 0); // Jun 3, 2026
const YOSEMITE = { latitude: 37.7456, longitude: -119.5936 };
const TOKYO = { latitude: 35.6895, longitude: 139.6917 };

function photo(id, dayOffset, location = YOSEMITE, extra = {}) {
  return { id, creationTime: T0 + dayOffset * DAY, location, mediaType: 'photo', ...extra };
}
function video(id, dayOffset, location = YOSEMITE, duration = 12.4) {
  return { id, creationTime: T0 + dayOffset * DAY, location, mediaType: 'video', duration };
}

describe('isVideo / photosOnly', () => {
  test('videos are told apart; items with no mediaType are photos', () => {
    assert.equal(isVideo(video('v', 0)), true);
    assert.equal(isVideo(photo('p', 0)), false);
    assert.equal(isVideo({ id: 'old-cache-item' }), false);
    assert.equal(isVideo(null), false);
  });

  test('photosOnly drops videos and keeps order', () => {
    const items = [photo('a', 0), video('v', 0), { id: 'b' }, photo('c', 1)];
    assert.deepEqual(photosOnly(items).map((p) => p.id), ['a', 'b', 'c']);
    assert.deepEqual(photosOnly(undefined), []);
  });
});

describe('mediaVersionToSave', () => {
  test('a full scan marks the cache current', () => {
    assert.equal(mediaVersionToSave('initial', undefined), MEDIA_VERSION);
  });
  test('a refresh or load-more on an older cache keeps it older, so videos still get added', () => {
    assert.equal(mediaVersionToSave('refresh', undefined), undefined);
    assert.equal(mediaVersionToSave('loadMore', 1), 1);
    assert.notEqual(mediaVersionToSave('refresh', undefined), MEDIA_VERSION);
  });
  test('a refresh on a current cache keeps it current', () => {
    assert.equal(mediaVersionToSave('refresh', MEDIA_VERSION), MEDIA_VERSION);
  });
});

describe('formatDuration', () => {
  test('matches the Photos app style', () => {
    assert.equal(formatDuration(2.4), '0:02');
    assert.equal(formatDuration(24.335), '0:24');
    assert.equal(formatDuration(65), '1:05');
    assert.equal(formatDuration(3723), '1:02:03');
  });

  test('bad input shows 0:00 instead of NaN', () => {
    assert.equal(formatDuration(undefined), '0:00');
    assert.equal(formatDuration(-3), '0:00');
  });
});

describe('formatMediaCount', () => {
  test('photos only, mixed, videos only, singular', () => {
    assert.equal(formatMediaCount([photo('a', 0), photo('b', 0)]), '2 photos');
    assert.equal(formatMediaCount([photo('a', 0), video('v', 0), video('w', 0)]), '1 photo · 2 videos');
    assert.equal(formatMediaCount([video('v', 0)]), '1 video');
    assert.equal(formatMediaCount([]), '0 photos');
  });
});

describe('mergeMedia', () => {
  test('adds only new ids, existing first', () => {
    const merged = mergeMedia([photo('a', 0), photo('b', 0)], [video('b', 0), video('v', 1)]);
    assert.deepEqual(merged.map((m) => m.id), ['a', 'b', 'v']);
    assert.equal(merged[1].mediaType, 'photo');
  });
});

describe('toTripItem', () => {
  const HOME = { latitude: 40.7608, longitude: -111.891 }; // Salt Lake City
  const asset = { id: 'v', mediaType: 'video', duration: 18.1, creationTime: T0 };

  test('far from home: kept, with place, distance and video fields', () => {
    const item = toTripItem(asset, { location: YOSEMITE, isFavorite: true }, HOME);
    assert.equal(item.mediaType, 'video');
    assert.equal(item.duration, 18.1);
    assert.equal(item.isFavorite, true);
    assert.deepEqual(item.location, YOSEMITE);
    assert.ok(item.distanceFromHome > 700 && item.distanceFromHome < 760, `got ${item.distanceFromHome}`);
  });

  test('near home: left out', () => {
    const nearHome = { latitude: 40.7668, longitude: -111.9059 };
    assert.equal(toTripItem(asset, { location: nearHome }, HOME), null);
  });

  test('no location: kept for the unknown-location trip', () => {
    const item = toTripItem(asset, { location: null }, HOME);
    assert.equal(item.location, null);
    assert.equal(item.distanceFromHome, null);
  });
});

describe('clusterPhotos with videos', () => {
  test('a video joins the trip of photos from the same place and days', () => {
    const items = [photo('a', 0), photo('b', 1), video('v', 1), photo('c', 2)];
    const trips = clusterPhotos(items);
    assert.equal(trips.length, 1);
    assert.deepEqual(trips[0].photos.map((p) => p.id).sort(), ['a', 'b', 'c', 'v']);
  });

  test('videos alone make their own trip', () => {
    const items = [photo('a', 0), photo('b', 1), video('v1', 30, TOKYO), video('v2', 30, TOKYO)];
    const trips = clusterPhotos(items);
    assert.equal(trips.length, 2);
    const tokyo = trips.find((t) => t.photos.some((p) => p.id === 'v1'));
    assert.deepEqual(tokyo.photos.map((p) => p.id).sort(), ['v1', 'v2']);
  });
});

describe('keepClusterIds', () => {
  const oldTrips = () => clusterPhotos([
    photo('y1', 0), photo('y2', 1), // Yosemite, Jun 3-4 -> cluster-0
    photo('t1', 60, TOKYO), photo('t2', 61, TOKYO), // Tokyo, Aug 2-3 -> cluster-1
  ]).map((t) => ({ ...t, locationName: t.photos[0].id.startsWith('y') ? 'Yosemite' : 'Tokyo' }));

  test('a video-only trip between two trips does not shift their ids', () => {
    const before = oldTrips();
    const idOf = (trips, itemId) => trips.find((t) => t.photos.some((p) => p.id === itemId)).id;

    // A video-only trip in between, on its own, would take cluster-1 and push Tokyo to cluster-2.
    const remade = clusterPhotos([
      ...before.flatMap((t) => t.photos),
      video('v1', 30, { latitude: 40.7608, longitude: -111.891 }),
    ]);
    assert.notEqual(idOf(remade, 't1'), idOf(before, 't1'), 'test setup: ids do shift without the fix');

    const kept = keepClusterIds(remade, before);
    assert.equal(idOf(kept, 'y1'), idOf(before, 'y1'));
    assert.equal(idOf(kept, 't1'), idOf(before, 't1'));
    assert.equal(idOf(kept, 'v1'), 'trip-v1');
    assert.equal(new Set(kept.map((t) => t.id)).size, kept.length, 'ids are unique');
  });

  test('a trip that kept its id keeps its place name; a new trip has none', () => {
    const before = oldTrips();
    const remade = clusterPhotos([...before.flatMap((t) => t.photos), video('v', 1)]);
    const kept = keepClusterIds(remade, before);
    const yosemite = kept.find((t) => t.photos.some((p) => p.id === 'v'));
    assert.equal(yosemite.locationName, 'Yosemite');
    assert.equal(yosemite.photos.length, 3);
  });

  test('when an old trip splits, only the bigger part keeps its id', () => {
    const before = [{ id: 'cluster-0', photos: [{ id: 'a' }, { id: 'b' }, { id: 'c' }], location: YOSEMITE, locationName: 'Yosemite' }];
    const remade = [
      { id: 'cluster-0', photos: [{ id: 'a' }], location: YOSEMITE, locationName: null },
      { id: 'cluster-1', photos: [{ id: 'b' }, { id: 'c' }], location: YOSEMITE, locationName: null },
    ];
    const kept = keepClusterIds(remade, before);
    assert.deepEqual(kept.map((t) => t.id), ['trip-a', 'cluster-0']);
    assert.equal(kept[1].locationName, 'Yosemite');
    assert.equal(kept[0].locationName, null);
  });

  test('a matched trip that moved far away does not keep the old place name', () => {
    const before = [{ id: 'cluster-0', photos: [{ id: 'a' }], location: YOSEMITE, locationName: 'Yosemite' }];
    const remade = [{ id: 'cluster-0', photos: [{ id: 'a' }, { id: 'b' }], location: TOKYO, locationName: null }];
    assert.equal(keepClusterIds(remade, before)[0].locationName, null);
  });

  test('the unknown-location trip keeps its special id', () => {
    const before = [{ id: 'cluster-unknown', photos: [{ id: 'x' }] }];
    const remade = [{ id: 'cluster-unknown', photos: [{ id: 'x' }, { id: 'v' }] }];
    assert.equal(keepClusterIds(remade, before)[0].id, 'cluster-unknown');
  });

  test('a fresh id never collides with one already in use', () => {
    const before = [{ id: 'trip-a', photos: [{ id: 'z' }], location: YOSEMITE }];
    const remade = [
      { id: 'cluster-0', photos: [{ id: 'z' }], location: YOSEMITE },
      { id: 'cluster-1', photos: [{ id: 'a' }], location: TOKYO },
    ];
    const kept = keepClusterIds(remade, before);
    assert.deepEqual(kept.map((t) => t.id), ['trip-a', 'trip-a-2']);
  });
});

describe('reels use videos as clips', () => {
  test('selectReelShots marks videos as clips and photos as photos', () => {
    const items = [photo('a', 0), video('v1', 0.5), photo('b', 1), video('v2', 1.5)];
    const shots = selectReelShots(items);
    assert.deepEqual(shots.map((s) => [s.kind, s.item.id]), [['photo', 'a'], ['video', 'v1'], ['photo', 'b'], ['video', 'v2']]);
  });
});
