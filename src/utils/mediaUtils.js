/**
 * Helpers for trips that hold both photos and videos.
 *
 * A trip's `photos` list holds every item from the photo library, photos and
 * videos alike. Videos carry `mediaType: 'video'` and `duration` (seconds).
 * Items cached before videos were supported have no `mediaType`: they are photos.
 */

import { getDistanceKm, KM_FROM_HOME } from './clusteringUtils.js';

// Bump when the cache must be rebuilt or extended. 2: trips include videos.
export const MEDIA_VERSION = 2;

// The mediaVersion a photo load should save. A full scan reads photos and
// videos, so its cache is current. A refresh or load-more only adds to the
// saved trips, so it keeps the stored version: an older cache then still gets
// its one-time video step.
export function mediaVersionToSave(mode, storedVersion) {
  return mode === 'initial' ? MEDIA_VERSION : storedVersion;
}

// A matched trip keeps its old place name only if it is still about where it was.
const SAME_PLACE_KM = 25;

export const isVideo = (item) => !!item && item.mediaType === 'video';

export const photosOnly = (items) => (items || []).filter((item) => item && !isVideo(item));

// Photos-app style length: 2.4 -> "0:02", 65 -> "1:05", 3723 -> "1:02:03".
export function formatDuration(seconds) {
  const total = Math.max(0, Math.round(Number(seconds) || 0));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = String(total % 60).padStart(2, '0');
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, '0')}:${secs}`
    : `${minutes}:${secs}`;
}

const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

// "12 photos", "12 photos · 3 videos", "2 videos".
export function formatCounts(photos, videos) {
  if (!videos) return plural(photos || 0, 'photo');
  if (!photos) return plural(videos, 'video');
  return `${plural(photos, 'photo')} · ${plural(videos, 'video')}`;
}

export function formatMediaCount(items) {
  const list = items || [];
  const videos = list.filter(isVideo).length;
  return formatCounts(list.length - videos, videos);
}

// Adds items whose id isn't in `existing` yet, keeping `existing` first.
export function mergeMedia(existing, added) {
  const seen = new Set((existing || []).map((item) => item.id));
  const fresh = (added || []).filter((item) => item && !seen.has(item.id));
  return [...(existing || []), ...fresh];
}

/**
 * The trip item for a scanned photo-library asset, by the same rule the photo
 * scan uses: no location -> kept with `location: null` (it goes to the
 * unknown-location trip); taken near home -> null (left out).
 */
export function toTripItem(asset, info, home) {
  const location = info?.location;
  if (!location || location.latitude == null) {
    return { ...asset, isFavorite: !!info?.isFavorite, location: null, distanceFromHome: null };
  }
  const distanceFromHome = getDistanceKm(
    home.latitude, home.longitude, Number(location.latitude), Number(location.longitude)
  );
  if (distanceFromHome < KM_FROM_HOME) return null;
  return { ...asset, isFavorite: !!info.isFavorite, location, distanceFromHome };
}

const isUnknownTrip = (cluster) => cluster.id === 'cluster-unknown';

function closeTo(a, b) {
  if (!a || !b) return false;
  return getDistanceKm(
    Number(a.latitude), Number(a.longitude), Number(b.latitude), Number(b.longitude)
  ) <= SAME_PLACE_KM;
}

/**
 * Gives re-made trips the ids they had before. Trip ids are positions in time
 * order, so adding media (a video-only trip, older photos) shifts them, and
 * names the user edited, saved by trip id, would land on the wrong trip.
 *
 * Each old trip's id goes to the new trip that shares the most items with it.
 * A new trip sharing nothing gets a fresh id made from its first item. The
 * unknown-location trip always keeps its own id. A trip that kept its id also
 * keeps its place name when it is still in about the same place.
 * Returns new trip objects in the same order.
 */
export function keepClusterIds(newClusters, oldClusters) {
  const oldByItem = new Map();
  for (const old of oldClusters || []) {
    if (isUnknownTrip(old)) continue;
    for (const item of old.photos || []) oldByItem.set(item.id, old);
  }

  // How many items each new trip shares with each old trip.
  const pairs = [];
  newClusters.forEach((cluster, index) => {
    if (isUnknownTrip(cluster)) return;
    const shared = new Map();
    for (const item of cluster.photos || []) {
      const old = oldByItem.get(item.id);
      if (old) shared.set(old, (shared.get(old) || 0) + 1);
    }
    for (const [old, count] of shared) pairs.push({ index, old, count });
  });
  pairs.sort((a, b) => b.count - a.count);

  const matched = new Map();
  const usedOld = new Set();
  for (const { index, old } of pairs) {
    if (matched.has(index) || usedOld.has(old)) continue;
    matched.set(index, old);
    usedOld.add(old);
  }

  const takenIds = new Set([...usedOld].map((old) => old.id));
  return newClusters.map((cluster, index) => {
    if (isUnknownTrip(cluster)) return { ...cluster };

    const old = matched.get(index);
    if (old) {
      const keepName = !cluster.locationName && old.locationName && closeTo(cluster.location, old.location);
      return { ...cluster, id: old.id, locationName: keepName ? old.locationName : cluster.locationName };
    }

    const base = `trip-${cluster.photos?.[0]?.id ?? index}`;
    let id = base;
    for (let n = 2; takenIds.has(id); n++) id = `${base}-${n}`;
    takenIds.add(id);
    return { ...cluster, id };
  });
}
