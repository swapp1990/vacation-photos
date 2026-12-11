/**
 * The AI editor's edits: which of a trip's photos and clips the editor gets
 * to see, and the rules every edit must pass before it is rendered. Pure
 * functions shared by the app and the reel editor service (server/), so both
 * check edits the same way. Tested with `node --test`.
 *
 * An edit is { title, lengthGoal: { minSec, maxSec }, shots, notes }.
 * Each shot is { id, startSec, endSec }. Ids name the media the editor was
 * shown: 'c1', 'c2'... for clips and 'p1', 'p2'... for photos. A clip shot
 * plays startSec to endSec of the clip. A photo shot has startSec 0 and
 * stays up for endSec seconds. Shot lengths include the 0.5 s crossfade into
 * the next shot.
 */

import { isVideo } from './mediaUtils.js';
import { REEL_DEFAULTS, buildReelPlan, isScreenshot, pickOne } from './reelPlan.js';

export const EDITOR_LIMITS = {
  // What the editor is shown
  maxClips: 40,
  maxPhotos: 24,
  maxImages: 90,
  frameEverySec: 2.5,
  minFramesPerClip: 2,
  maxFramesPerClip: 6,
  // What an edit may contain
  minShots: 2,
  maxShots: 24,
  minClipShotSec: 1,
  maxClipShotSec: 10,
  minPhotoShotSec: 1.5,
  maxPhotoShotSec: 4,
  defaultGoal: { minSec: 15, maxSec: 30 },
  minGoalSec: 3,
  maxReelSec: 60,
  // How far outside its goal a reel's length may land
  lengthSlackSec: 0.5,
  maxTitleChars: 40,
  minNotes: 2,
  maxNotes: 4,
  maxNoteChars: 140,
};

const MEDIA_ID = /\b[cp]\d{1,3}\b/i;
const FILE_NAME = /\b(IMG|VID|DSC|MOV)_?\d+|\.(mov|mp4|m4v|jpe?g|heic|png)\b/i;

const clipSec = (item) => Number(item.duration) || 0;

// Up to `count` items spread evenly over the list, keeping their order.
function spread(list, count) {
  if (list.length <= count) return list;
  if (count <= 0) return [];
  return Array.from({ length: count }, (_, i) => list[Math.floor(((i + 0.5) * list.length) / count)]);
}

/**
 * The photos and clips to show the editor, in time order:
 * [{ id: 'c1', kind: 'video', item, frameTimesMs }, { id: 'p1', kind: 'photo', item }].
 * Skips screenshots and clips under a second, keeps one photo per burst,
 * and stays within the clip, photo and image limits: clips lose frames
 * before photos are dropped.
 */
export function selectEditorMedia(items, options = {}) {
  const o = { ...EDITOR_LIMITS, ...options };
  const usable = (items || [])
    .filter((item) => item && item.id && !isScreenshot(item) && Number.isFinite(item.creationTime))
    .filter((item) => !isVideo(item) || clipSec(item) * 1000 >= REEL_DEFAULTS.minClipMs)
    .sort((a, b) => a.creationTime - b.creationTime);

  const clips = spread(usable.filter(isVideo), o.maxClips);

  const bursts = [];
  for (const photo of usable.filter((item) => !isVideo(item))) {
    const burst = bursts[bursts.length - 1];
    const last = burst && burst[burst.length - 1];
    if (last && photo.creationTime - last.creationTime <= REEL_DEFAULTS.burstGapMs) {
      burst.push(photo);
    } else {
      bursts.push([photo]);
    }
  }
  let photos = spread(bursts.map((burst) => pickOne(burst)), o.maxPhotos);

  const frameCounts = clips.map((clip) =>
    Math.max(o.minFramesPerClip, Math.min(o.maxFramesPerClip, Math.round(clipSec(clip) / o.frameEverySec)))
  );
  const total = () => frameCounts.reduce((sum, n) => sum + n, 0) + photos.length;
  while (total() > o.maxImages) {
    const most = frameCounts.indexOf(Math.max(...frameCounts));
    if (most < 0 || frameCounts[most] <= o.minFramesPerClip) break;
    frameCounts[most] -= 1;
  }
  if (total() > o.maxImages) {
    photos = spread(photos, Math.max(0, o.maxImages - frameCounts.reduce((sum, n) => sum + n, 0)));
  }

  const media = [
    ...clips.map((item, i) => {
      const ms = clipSec(item) * 1000;
      const count = frameCounts[i];
      return {
        kind: 'video',
        item,
        frameTimesMs: Array.from({ length: count }, (_, k) => Math.round(((k + 0.5) * ms) / count)),
      };
    }),
    ...photos.map((item) => ({ kind: 'photo', item })),
  ].sort((a, b) => a.item.creationTime - b.item.creationTime);

  let clipNumber = 0;
  let photoNumber = 0;
  return media.map((entry) => ({
    id: entry.kind === 'video' ? `c${++clipNumber}` : `p${++photoNumber}`,
    ...entry,
  }));
}

/**
 * Turn an edit into shots for buildReelPlan. `files` maps each media id to
 * its prepared file: { kind, uri, width, height }.
 */
export function editToShots(edit, files) {
  return edit.shots.map((shot) => {
    const file = files.get ? files.get(shot.id) : files[shot.id];
    if (!file) throw new Error(`No file for ${shot.id}`);
    const lengthMs = Math.round((shot.endSec - shot.startSec) * 1000);
    return file.kind === 'video'
      ? { ...file, kind: 'video', clipStartMs: Math.round(shot.startSec * 1000), clipDurationMs: lengthMs }
      : { ...file, kind: 'photo', lengthMs };
  });
}

/** How long the reel for this edit runs, in seconds, as the renderer will make it. */
export function editLengthSec(edit, media) {
  const kinds = new Map(media.map((m) => [m.id, m.kind]));
  const files = new Map(
    edit.shots.map((shot) => [shot.id, { kind: kinds.get(shot.id), uri: shot.id, width: 1, height: 1 }])
  );
  return buildReelPlan(editToShots(edit, files)).durationMs / 1000;
}

/** The longest reel this trip's media allows, in seconds. */
export function longestReelSec(media, limits = EDITOR_LIMITS) {
  let total = 0;
  let shots = 0;
  for (const m of media) {
    if (m.kind === 'video') {
      total += m.durationSec;
      shots += Math.max(1, Math.ceil(m.durationSec / limits.maxClipShotSec));
    } else {
      total += limits.maxPhotoShotSec;
      shots += 1;
    }
  }
  const transitions = Math.max(0, Math.min(shots, limits.maxShots) - 1);
  return Math.max(0, Math.round((total - (transitions * REEL_DEFAULTS.transitionMs) / 1000) * 10) / 10);
}

const isNumber = (value) => typeof value === 'number' && Number.isFinite(value);
const sec = (value) => `${Math.round(value * 10) / 10} s`;

/**
 * Check an edit against the media it was made from.
 * `media`: [{ id, kind: 'video' | 'photo', durationSec (clips) }].
 * Returns { ok, problems: [plain sentences], lengthSec }. The problems are
 * written so they can go back to the editor to fix.
 */
export function checkEdit(edit, media, limits = EDITOR_LIMITS) {
  const problems = [];
  if (!edit || typeof edit !== 'object') {
    return { ok: false, problems: ['The edit is missing.'], lengthSec: 0 };
  }

  const title = typeof edit.title === 'string' ? edit.title.trim() : '';
  if (!title) problems.push('The title is empty.');
  else if (title.length > limits.maxTitleChars) {
    problems.push(`The title is ${title.length} characters; keep it to ${limits.maxTitleChars}.`);
  }

  const notes = Array.isArray(edit.notes) ? edit.notes : [];
  if (notes.length < limits.minNotes || notes.length > limits.maxNotes) {
    problems.push(`Give ${limits.minNotes} to ${limits.maxNotes} notes; there are ${notes.length}.`);
  }
  notes.forEach((note, i) => {
    if (typeof note !== 'string' || !note.trim()) {
      problems.push(`Note ${i + 1} is empty.`);
    } else if (note.length > limits.maxNoteChars) {
      problems.push(`Note ${i + 1} is too long; keep notes under ${limits.maxNoteChars} characters.`);
    } else if (MEDIA_ID.test(note) || FILE_NAME.test(note)) {
      problems.push(`Note ${i + 1} names a clip by its id or file name; describe what is in it instead.`);
    }
  });

  const goal = edit.lengthGoal;
  const goalOk = goal && isNumber(goal.minSec) && isNumber(goal.maxSec)
    && goal.minSec >= limits.minGoalSec && goal.maxSec <= limits.maxReelSec && goal.minSec <= goal.maxSec;
  if (!goalOk) {
    problems.push(`lengthGoal must have ${limits.minGoalSec} <= minSec <= maxSec <= ${limits.maxReelSec}.`);
  }

  const byId = new Map(media.map((m) => [m.id, m]));
  const shots = Array.isArray(edit.shots) ? edit.shots : [];
  if (shots.length < limits.minShots || shots.length > limits.maxShots) {
    problems.push(`Use ${limits.minShots} to ${limits.maxShots} shots; there are ${shots.length}.`);
  }

  const usedPhotos = new Set();
  const cutsByClip = new Map();
  let shotsOk = true;
  shots.forEach((shot, i) => {
    const n = i + 1;
    const m = shot && byId.get(shot.id);
    if (!m) {
      problems.push(`Shot ${n} uses "${shot?.id}", which is not one of the clips or photos.`);
      shotsOk = false;
      return;
    }
    if (!isNumber(shot.startSec) || !isNumber(shot.endSec) || shot.endSec <= shot.startSec) {
      problems.push(`Shot ${n} (${shot.id}) needs startSec before endSec.`);
      shotsOk = false;
      return;
    }
    const length = shot.endSec - shot.startSec;
    if (m.kind === 'video') {
      if (shot.startSec < 0 || shot.endSec > m.durationSec + 0.05) {
        problems.push(`Shot ${n} (${shot.id}) runs ${sec(shot.startSec)}-${sec(shot.endSec)}, but that clip is only ${sec(m.durationSec)} long.`);
        shotsOk = false;
      }
      if (length < limits.minClipShotSec || length > limits.maxClipShotSec) {
        problems.push(`Shot ${n} (${shot.id}) is ${sec(length)}; clip shots must be ${limits.minClipShotSec}-${limits.maxClipShotSec} s.`);
      }
      if (!cutsByClip.has(shot.id)) cutsByClip.set(shot.id, []);
      cutsByClip.get(shot.id).push({ n, startSec: shot.startSec, endSec: shot.endSec });
    } else {
      if (shot.startSec !== 0) {
        problems.push(`Shot ${n} (${shot.id}) is a photo; its startSec must be 0.`);
      }
      if (length < limits.minPhotoShotSec || length > limits.maxPhotoShotSec) {
        problems.push(`Shot ${n} (${shot.id}) shows a photo for ${sec(length)}; photos stay ${limits.minPhotoShotSec}-${limits.maxPhotoShotSec} s.`);
      }
      if (usedPhotos.has(shot.id)) problems.push(`Shot ${n} uses photo ${shot.id} a second time.`);
      usedPhotos.add(shot.id);
    }
  });

  for (const [id, cuts] of cutsByClip) {
    const ordered = [...cuts].sort((a, b) => a.startSec - b.startSec);
    for (let i = 1; i < ordered.length; i++) {
      if (ordered[i].startSec < ordered[i - 1].endSec - 0.05) {
        problems.push(`Shots ${ordered[i - 1].n} and ${ordered[i].n} both use the same moment of ${id}.`);
      }
    }
  }

  let lengthSec = 0;
  if (shotsOk && shots.length > 0) {
    lengthSec = Math.round(editLengthSec(edit, media) * 10) / 10;
    if (goalOk) {
      // A trip with less footage than the goal makes the longest reel it can
      const longest = longestReelSec(media, limits);
      const minSec = Math.min(goal.minSec, longest * 0.8);
      if (lengthSec < minSec - limits.lengthSlackSec || lengthSec > goal.maxSec + limits.lengthSlackSec) {
        problems.push(`The reel runs ${sec(lengthSec)}; it must be ${sec(minSec)} to ${sec(goal.maxSec)}. Its length is the shot lengths added up, less 0.5 s for each crossfade.`);
      }
    }
    if (lengthSec > limits.maxReelSec) {
      problems.push(`The reel runs ${sec(lengthSec)}; the most is ${limits.maxReelSec} s.`);
    }
  }

  return { ok: problems.length === 0, problems, lengthSec };
}
