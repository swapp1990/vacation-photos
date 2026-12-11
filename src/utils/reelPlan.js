/**
 * Reel planning: which photos and video clips go into an auto-made reel, and
 * how long and how each shot moves. Pure functions with no Expo imports, so
 * they run under `node --test`. The native ReelRenderer (iOS) draws whatever
 * plan this returns.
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
  // Most shots in one reel, photos and clip cuts together
  maxPhotos: 12,
  // A reel needs at least this many shots, or minClips video shots
  minPhotos: 3,
  minClips: 2,
  // Photos taken this close together count as one burst; one of them is kept.
  burstGapMs: 4000,
  titleSlideMs: 3000,
  slideMs: 2200,
  lastSlideExtraMs: 600,
  transitionMs: 500,
  textFadeMs: 350,
  outroMs: 1600,
  outroText: 'Made with Vacation Photos',
  // Video clips. Short ones are used whole. Longer ones give one cut per
  // clipCutEveryMs of footage (up to maxCutsPerClip), each clipCutMs long,
  // spread over the clip but away from its often shaky first and last tenth.
  minClipMs: 1000,
  wholeClipMaxMs: 4500,
  clipCutMs: 3000,
  clipCutEveryMs: 7000,
  maxCutsPerClip: 3,
  // A clip is on screen at least this long, even if the cut is shorter
  minClipShownMs: 800,
};

export const NOT_ENOUGH_SHOTS_MESSAGE =
  `A reel needs at least ${REEL_DEFAULTS.minPhotos} photos or ${REEL_DEFAULTS.minClips} video clips.`;

// Video clips are not panned or zoomed; they just fill the frame.
const STILL = { fromScale: 1, toScale: 1, fromX: 0.5, fromY: 0.5, toX: 0.5, toY: 0.5 };

// Largest zoom motionFor() uses; photo prep keeps enough pixels for it.
export const MAX_ZOOM = 1.12;

export function isScreenshot(photo) {
  return Array.isArray(photo.mediaSubtypes) && photo.mediaSubtypes.includes('screenshot');
}

// The middle photo of a group, or of its favorites if it has any.
// `variant` moves the pick along, so "make it again" picks other shots.
export function pickOne(photos, variant = 0) {
  const favorites = photos.filter((p) => p.isFavorite);
  const pool = favorites.length > 0 ? favorites : photos;
  return pool[(Math.floor(pool.length / 2) + variant) % pool.length];
}

const clipMs = (video) => Math.floor((Number(video.duration) || 0) * 1000);

/**
 * How many cuts a clip of this length gives, before the reel's shot limit.
 */
export function clipCutCount(durationMs, options = {}) {
  const o = { ...REEL_DEFAULTS, ...options };
  if (durationMs <= o.wholeClipMaxMs) return 1;
  return Math.max(1, Math.min(o.maxCutsPerClip, Math.floor(durationMs / o.clipCutEveryMs)));
}

/**
 * Where to cut a clip: `count` cuts, [{ clipStartMs, clipDurationMs }], in
 * clip order, each inside the clip. A short clip is used whole. Another
 * `variant` takes the cuts from other parts of the clip.
 */
export function clipCuts(durationMs, count = 1, variant = 0, options = {}) {
  const o = { ...REEL_DEFAULTS, ...options };
  if (durationMs <= o.wholeClipMaxMs) {
    return [{ clipStartMs: 0, clipDurationMs: Math.max(0, Math.floor(durationMs)) }];
  }
  const from = durationMs * 0.1;
  const stretchMs = (durationMs * 0.8) / count;
  const cutMs = Math.min(o.clipCutMs, stretchMs);
  const position = [0.5, 0.2, 0.8][variant % 3];
  return Array.from({ length: count }, (_, i) => ({
    clipStartMs: Math.round(from + i * stretchMs + (stretchMs - cutMs) * position),
    clipDurationMs: Math.floor(cutMs),
  }));
}

/**
 * Choose the shots for a trip's reel, in time order:
 * [{ kind: 'photo', item }] and [{ kind: 'video', item, clipStartMs, clipDurationMs }].
 * Drops screenshots and very short clips, keeps one photo per burst, then
 * spreads the picks evenly over the trip. Favorites win within a burst and
 * within each stretch. Long clips give several cuts while the reel stays
 * within maxPhotos shots. A different `variant` (0, 1, 2...) picks different
 * photos and other parts of clips where it can.
 */
export function selectReelShots(items, options = {}) {
  const o = { ...REEL_DEFAULTS, ...options };
  const variant = o.variant ?? 0;

  const usable = (items || [])
    .filter((p) => p && p.id && !isScreenshot(p) && Number.isFinite(p.creationTime))
    .filter((p) => !isVideo(p) || clipMs(p) >= o.minClipMs)
    .sort((a, b) => a.creationTime - b.creationTime);

  // Photos taken close together form a burst; each video stands alone
  const groups = [];
  for (const item of usable) {
    const group = groups[groups.length - 1];
    const last = group && group[group.length - 1];
    if (last && !isVideo(item) && !isVideo(last)
      && item.creationTime - last.creationTime <= o.burstGapMs) {
      group.push(item);
    } else {
      groups.push([item]);
    }
  }
  const candidates = groups.map((group) => pickOne(group, variant));

  let picks = candidates;
  if (candidates.length > o.maxPhotos) {
    picks = [];
    for (let i = 0; i < o.maxPhotos; i++) {
      const start = Math.floor((i * candidates.length) / o.maxPhotos);
      const end = Math.floor(((i + 1) * candidates.length) / o.maxPhotos);
      picks.push(pickOne(candidates.slice(start, end), variant));
    }
  }

  // Fewer cuts from the clips with the most until the reel fits
  const counts = picks.map((item) => (isVideo(item) ? clipCutCount(clipMs(item), o) : 1));
  let total = counts.reduce((sum, count) => sum + count, 0);
  while (total > o.maxPhotos) {
    const most = counts.indexOf(Math.max(...counts));
    if (counts[most] <= 1) break;
    counts[most] -= 1;
    total -= 1;
  }

  const shots = [];
  picks.forEach((item, i) => {
    if (!isVideo(item)) {
      shots.push({ kind: 'photo', item });
      return;
    }
    for (const cut of clipCuts(clipMs(item), counts[i], variant, o)) {
      shots.push({ kind: 'video', item, ...cut });
    }
  });
  return shots;
}

// Enough to make a reel: minPhotos shots, or minClips video shots.
export function hasEnoughShots(shots, options = {}) {
  const o = { ...REEL_DEFAULTS, ...options };
  const list = shots || [];
  const clips = list.filter((shot) => shot.kind === 'video').length;
  return list.length >= o.minPhotos || clips >= o.minClips;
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
 * `shots`: prepared shots in reel order. Photos: { uri, width, height }
 * (kind 'photo' or none), optionally with a set lengthMs. Clips: { kind:
 * 'video', uri, width, height, clipStartMs, clipDurationMs }.
 * Each slide's durationMs includes the crossfade into the next slide, so
 * the next slide starts `transitionMs` before this one ends. A clip plays its
 * whole cut, and the crossfade comes out of the end of the cut.
 */
export function buildReelPlan(shots, options = {}) {
  const o = { ...REEL_DEFAULTS, ...options };
  if (!shots || shots.length === 0) {
    throw new Error('A reel needs at least one photo');
  }

  const last = shots.length - 1;
  let startMs = 0;
  const shown = [];
  const slides = shots.map((shot, index) => {
    const isClip = shot.kind === 'video';
    const overlapMs = index < last ? o.transitionMs : 0;
    let shownMs;
    if (isClip) {
      shownMs = Math.max(o.minClipShownMs, shot.clipDurationMs - overlapMs);
    } else if (Number.isFinite(shot.lengthMs)) {
      // A set length (from the AI editor) includes the crossfade out
      shownMs = Math.max(o.minClipShownMs, shot.lengthMs - overlapMs);
    } else {
      shownMs = index === 0 ? o.titleSlideMs : o.slideMs;
      if (index === last && o.outroText) shownMs += o.lastSlideExtraMs;
    }
    const slide = {
      kind: isClip ? 'video' : 'photo',
      uri: shot.uri,
      startMs,
      durationMs: shownMs + overlapMs,
      motion: isClip ? { ...STILL } : motionFor(index + (o.variant || 0), shot.width, shot.height),
    };
    if (isClip) slide.clipStartMs = shot.clipStartMs;
    shown.push(shownMs);
    startMs += shownMs;
    return slide;
  });
  const durationMs = startMs;

  // The title stays up for titleSlideMs, past a short first clip if need be,
  // but is gone before the outro starts.
  const outroStartMs = o.outroText ? Math.max(0, durationMs - o.outroMs) : durationMs;
  const titleEndMs = Math.min(o.titleSlideMs, Math.max(shown[0], outroStartMs));
  const title = o.title
    ? {
        text: o.title,
        subtitle: o.subtitle || '',
        size: 'large',
        startMs: 250,
        endMs: titleEndMs,
        fadeMs: o.textFadeMs,
      }
    : null;

  // endMs past the end keeps the outro fully visible on the last frame.
  const outro = o.outroText
    ? {
        text: o.outroText,
        subtitle: '',
        size: 'small',
        startMs: outroStartMs,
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
