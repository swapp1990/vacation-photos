/**
 * Reel planning: which photos go into an auto-made reel, and how long and how
 * each one moves. Pure functions with no Expo imports, so they run under
 * `node --test`. The native ReelRenderer (iOS) draws whatever plan this returns.
 *
 * Motion values are relative: `scale` 1 means the photo just covers the
 * 9:16 frame, and `x`/`y` (0-1) say which part of the photo is in view
 * (0 = left/top edge, 1 = right/bottom edge, 0.5 = centered).
 */

import { isVideo } from './mediaUtils.js';

export const REEL_DEFAULTS = {
  width: 1080,
  height: 1920,
  fps: 30,
  bitRate: 10_000_000,
  maxPhotos: 12,
  minPhotos: 3,
  // Photos taken this close together count as one burst; one of them is kept.
  burstGapMs: 4000,
  titleSlideMs: 3000,
  slideMs: 2200,
  lastSlideExtraMs: 600,
  transitionMs: 500,
  textFadeMs: 350,
  outroMs: 1600,
  outroText: 'Made with Vacation Photos',
};

// Largest zoom motionFor() uses; photo prep keeps enough pixels for it.
export const MAX_ZOOM = 1.12;

function isScreenshot(photo) {
  return Array.isArray(photo.mediaSubtypes) && photo.mediaSubtypes.includes('screenshot');
}

// The middle photo of a group, or of its favorites if it has any.
// `variant` moves the pick along, so "make it again" picks other shots.
function pickOne(photos, variant = 0) {
  const favorites = photos.filter((p) => p.isFavorite);
  const pool = favorites.length > 0 ? favorites : photos;
  return pool[(Math.floor(pool.length / 2) + variant) % pool.length];
}

/**
 * Choose the photos for a trip's reel, in time order.
 * Drops videos and screenshots, keeps one photo per burst, then spreads the picks evenly
 * over the trip. Favorites win within a burst and within each stretch.
 * A different `variant` (0, 1, 2...) picks different photos where it can.
 */
export function selectReelPhotos(photos, options = {}) {
  const maxPhotos = options.maxPhotos ?? REEL_DEFAULTS.maxPhotos;
  const burstGapMs = options.burstGapMs ?? REEL_DEFAULTS.burstGapMs;
  const variant = options.variant ?? 0;

  const usable = (photos || [])
    // The renderer draws still images only, so trip videos stay out for now.
    .filter((p) => p && p.id && !isVideo(p) && !isScreenshot(p) && Number.isFinite(p.creationTime))
    .sort((a, b) => a.creationTime - b.creationTime);

  const bursts = [];
  for (const photo of usable) {
    const burst = bursts[bursts.length - 1];
    if (burst && photo.creationTime - burst[burst.length - 1].creationTime <= burstGapMs) {
      burst.push(photo);
    } else {
      bursts.push([photo]);
    }
  }
  const candidates = bursts.map((burst) => pickOne(burst, variant));

  if (candidates.length <= maxPhotos) return candidates;

  const picks = [];
  for (let i = 0; i < maxPhotos; i++) {
    const start = Math.floor((i * candidates.length) / maxPhotos);
    const end = Math.floor(((i + 1) * candidates.length) / maxPhotos);
    picks.push(pickOne(candidates.slice(start, end), variant));
  }
  return picks;
}

/**
 * Width to shrink a photo to before rendering, or null to keep its size.
 * Keeps at least one source pixel per output pixel at MAX_ZOOM.
 */
export function prepWidthFor(width, height, frame = REEL_DEFAULTS) {
  if (!width || !height) return null;
  const needed = Math.max(frame.width / width, frame.height / height) * MAX_ZOOM;
  if (needed >= 1) return null;
  return Math.round(width * needed);
}

/**
 * Pan/zoom for one slide. Landscape photos slide sideways across the frame;
 * portrait and square photos zoom slowly. Directions alternate so consecutive
 * slides don't all move the same way.
 */
export function motionFor(index, width, height) {
  const forward = index % 2 === 0;
  if (width > height) {
    return forward
      ? { fromScale: 1, toScale: 1.05, fromX: 0.3, fromY: 0.5, toX: 0.7, toY: 0.5 }
      : { fromScale: 1.05, toScale: 1, fromX: 0.7, fromY: 0.5, toX: 0.3, toY: 0.5 };
  }
  return forward
    ? { fromScale: 1, toScale: MAX_ZOOM, fromX: 0.5, fromY: 0.5, toX: 0.5, toY: 0.42 }
    : { fromScale: MAX_ZOOM, toScale: 1, fromX: 0.5, fromY: 0.42, toX: 0.5, toY: 0.5 };
}

/**
 * Build the render plan for ReelRenderer.
 * `images`: prepared photos, [{ uri, width, height }], in reel order.
 * Each slide's durationMs includes the crossfade into the next slide, so
 * the next slide starts `transitionMs` before this one ends.
 */
export function buildReelPlan(images, options = {}) {
  const o = { ...REEL_DEFAULTS, ...options };
  if (!images || images.length === 0) {
    throw new Error('A reel needs at least one photo');
  }

  const last = images.length - 1;
  let startMs = 0;
  const slides = images.map((image, index) => {
    let shownMs = index === 0 ? o.titleSlideMs : o.slideMs;
    if (index === last && o.outroText) shownMs += o.lastSlideExtraMs;
    const slide = {
      uri: image.uri,
      startMs,
      durationMs: shownMs + (index < last ? o.transitionMs : 0),
      motion: motionFor(index + (o.variant || 0), image.width, image.height),
    };
    startMs += shownMs;
    return slide;
  });
  const durationMs = startMs;

  const title = o.title
    ? {
        text: o.title,
        subtitle: o.subtitle || '',
        size: 'large',
        startMs: 250,
        endMs: o.titleSlideMs,
        fadeMs: o.textFadeMs,
      }
    : null;

  // endMs past the end keeps the outro fully visible on the last frame.
  const outro = o.outroText
    ? {
        text: o.outroText,
        subtitle: '',
        size: 'small',
        startMs: Math.max(0, durationMs - o.outroMs),
        endMs: durationMs + o.textFadeMs,
        fadeMs: o.textFadeMs,
      }
    : null;

  return {
    width: o.width,
    height: o.height,
    fps: o.fps,
    bitRate: o.bitRate,
    transitionMs: o.transitionMs,
    durationMs,
    slides,
    title,
    outro,
  };
}
