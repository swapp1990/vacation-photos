import { NativeModules } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as ImageManipulator from 'expo-image-manipulator';
import * as MediaLibrary from 'expo-media-library';
import { NOT_ENOUGH_SHOTS_MESSAGE, buildReelPlan, hasEnoughShots, selectReelShots } from '../utils/reelPlan';
import { checkEdit, editToShots, selectEditorMedia } from '../utils/reelEdit';
import { getDeviceId } from '../utils/deviceId';
import {
  CLIP_PREP_TIMEOUT_MS,
  PREP_TIMEOUT_MS,
  isReelRendererAvailable,
  prepareClip,
  preparePhoto,
  withTimeout,
} from './reelService';

/**
 * The AI editor, on the phone's side. With the user's consent, it samples
 * small frames from a trip's clips (and shrinks its photos), sends them with
 * a few facts to the reel editor service (server/), and renders the edit
 * that comes back. Full videos never leave the phone.
 */

const { ReelRenderer } = NativeModules;

// Set EXPO_PUBLIC_REEL_EDITOR_URL in .env.local to use a local service
export const REEL_EDITOR_URL =
  process.env.EXPO_PUBLIC_REEL_EDITOR_URL || 'https://vacationphotos.swapp1990.org/api/reel-editor';

const CHOICE_KEY = 'vp_ai_editor_choice';
const IMAGE_SIZE = 384;
const IMAGE_QUALITY = 0.6;
const FETCH_BATCH_SIZE = 3;
const REQUEST_TIMEOUT_MS = 150000;

export class ReelEditorError extends Error {
  // code: 'offline' | 'limit' | 'unavailable' | 'invalid_edit' | 'no_media'
  constructor(code, message) {
    super(message);
    this.name = 'ReelEditorError';
    this.code = code;
  }
}

export function isEditorAvailable() {
  return isReelRendererAvailable() && !!ReelRenderer?.sampleClip;
}

/** 'on' after "Use AI editor", 'off' after "Not now", null before either. */
export async function getEditorChoice() {
  const value = await AsyncStorage.getItem(CHOICE_KEY);
  return value === 'on' || value === 'off' ? value : null;
}

export async function setEditorChoice(choice) {
  await AsyncStorage.setItem(CHOICE_KEY, choice);
}

export function newReelId() {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

function orientation(width, height) {
  if (!width || !height || Math.abs(width - height) < 0.05 * Math.max(width, height)) return 'square';
  return width > height ? 'landscape' : 'portrait';
}

// "day 2, 4:05 PM": when in the trip, without the calendar date.
function takenAtLabel(time, firstTime) {
  const date = new Date(time);
  const startOfDay = (t) => {
    const d = new Date(t);
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  };
  const day = Math.round((startOfDay(time) - startOfDay(firstTime)) / 86_400_000) + 1;
  const hours = date.getHours();
  const minutes = String(date.getMinutes()).padStart(2, '0');
  return `day ${day}, ${hours % 12 || 12}:${minutes} ${hours < 12 ? 'AM' : 'PM'}`;
}

// A small JPEG of the photo for the editor to look at.
async function photoForEditor(photo) {
  const info = await MediaLibrary.getAssetInfoAsync(photo.id);
  const source = info.localUri || info.uri;
  if (!source) throw new Error('No local file');
  const width = info.width || photo.width;
  const height = info.height || photo.height;
  const resize = width >= height ? { width: IMAGE_SIZE } : { height: IMAGE_SIZE };
  const result = await ImageManipulator.manipulateAsync(source, [{ resize }], {
    compress: IMAGE_QUALITY,
    format: ImageManipulator.SaveFormat.JPEG,
    base64: true,
  });
  return { base64: result.base64, width, height };
}

/**
 * Get a trip ready for the editor: fetch the chosen clips and photos (from
 * iCloud if need be), sample each clip's frames and shrink each photo.
 * Progress: { phase: 'fetching' | 'watching', current, total }.
 * Returns { media (what the service gets), facts, files, skipped }.
 * Items that can't be fetched are left out and counted in `skipped`.
 */
export async function analyzeTrip(items, { onProgress, isCancelled = () => false } = {}) {
  // Same bar as the automatic reel, checked before anything is sent
  if (!hasEnoughShots(selectReelShots(items))) {
    throw new ReelEditorError('no_media', NOT_ENOUGH_SHOTS_MESSAGE);
  }
  const chosen = selectEditorMedia(items);
  if (chosen.length === 0) {
    throw new ReelEditorError('no_media', 'This trip has no photos or clips the editor can use.');
  }
  const firstTime = chosen[0].item.creationTime;

  // Fetch every clip file and shrink every photo
  const fetched = new Map();
  let skipped = 0;
  let done = 0;
  for (let i = 0; i < chosen.length; i += FETCH_BATCH_SIZE) {
    if (isCancelled()) return null;
    const batch = chosen.slice(i, i + FETCH_BATCH_SIZE);
    await Promise.all(
      batch.map(async (entry) => {
        try {
          const result = entry.kind === 'video'
            ? await withTimeout(prepareClip(entry.item), CLIP_PREP_TIMEOUT_MS)
            : await withTimeout(photoForEditor(entry.item), PREP_TIMEOUT_MS);
          fetched.set(entry.id, result);
        } catch (error) {
          skipped++;
          console.log(`[Editor] Skipping ${entry.kind}`, entry.id, error?.message);
        }
      })
    );
    done += batch.length;
    onProgress?.({ phase: 'fetching', current: done, total: chosen.length });
  }

  // Watch each clip: frames, motion and loudness
  const clips = chosen.filter((entry) => entry.kind === 'video' && fetched.has(entry.id));
  const samples = new Map();
  for (let i = 0; i < clips.length; i++) {
    if (isCancelled()) return null;
    const entry = clips[i];
    onProgress?.({ phase: 'watching', current: i + 1, total: clips.length });
    try {
      samples.set(entry.id, await ReelRenderer.sampleClip(fetched.get(entry.id).uri, {
        timesMs: entry.frameTimesMs,
        maxSize: IMAGE_SIZE,
        quality: IMAGE_QUALITY,
      }));
    } catch (error) {
      skipped++;
      console.log('[Editor] Could not watch clip', entry.id, error?.message);
    }
  }

  const media = [];
  const files = new Map();
  for (const entry of chosen) {
    const base = {
      id: entry.id,
      kind: entry.kind,
      takenAt: takenAtLabel(entry.item.creationTime, firstTime),
      favorite: !!entry.item.isFavorite,
    };
    if (entry.kind === 'video') {
      const sample = samples.get(entry.id);
      if (!sample || sample.frames.length === 0) continue;
      const file = fetched.get(entry.id);
      const first = sample.frames[0];
      media.push({
        ...base,
        orientation: orientation(first.width, first.height),
        durationSec: Math.round(sample.durationMs) / 1000,
        frames: sample.frames.map((f) => ({
          atSec: f.timeMs / 1000,
          brightness: f.brightness,
          motion: f.motion ?? null,
          image: f.base64,
        })),
        loudnessDb: sample.loudnessDb,
      });
      files.set(entry.id, { kind: 'video', uri: file.uri, width: file.width, height: file.height });
    } else {
      const photo = fetched.get(entry.id);
      if (!photo) continue;
      media.push({ ...base, orientation: orientation(photo.width, photo.height), image: photo.base64 });
      // The full-size photo is prepared only if an edit uses it
      files.set(entry.id, { kind: 'photo', item: entry.item });
    }
  }
  if (media.length === 0) {
    throw new ReelEditorError('no_media', "Couldn't load this trip's photos and clips. They may be in iCloud only.");
  }
  const facts = media.map((m) => ({ id: m.id, kind: m.kind, durationSec: m.durationSec }));
  return { media, facts, files, skipped };
}

/**
 * Ask the editor for the first edit (no `current`), or for a change to the
 * current edit. Returns { edit, lengthSec, usage }. Errors are
 * ReelEditorErrors with the service's message.
 */
export async function requestEdit({ reelId, trip, analysis, current = null, request = null, history = [], signal }) {
  const deviceId = await getDeviceId();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  const cancel = () => controller.abort();
  signal?.addEventListener?.('abort', cancel);

  let response;
  try {
    response = await fetch(`${REEL_EDITOR_URL}/v1/edits`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-device-id': deviceId },
      body: JSON.stringify({ reelId, trip, media: analysis.media, current, request, history }),
      signal: controller.signal,
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new ReelEditorError('offline', "Couldn't reach the AI editor. Check your connection and try again.");
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener?.('abort', cancel);
  }

  const json = await response.json().catch(() => null);
  if (response.ok && json?.edit) return json;
  const code = { limit_reached: 'limit', invalid_edit: 'invalid_edit' }[json?.error] || 'unavailable';
  throw new ReelEditorError(code, json?.message || 'The AI editor is unavailable right now. Try again in a few minutes.');
}

/**
 * Render an edit on the phone. The edit is checked against the trip's media
 * first; one that doesn't fit is never rendered.
 * Returns { uri, durationMs, renderMs, photoCount, videoCount, sound }.
 */
export async function renderEdit({ edit, analysis, subtitle, onProgress }) {
  const check = checkEdit(edit, analysis.facts);
  if (!check.ok) {
    console.warn('[Editor] Edit failed the check:', check.problems.join(' | '));
    throw new ReelEditorError('invalid_edit', "The AI editor's edit didn't fit this trip's clips. Try again.");
  }

  const files = new Map();
  for (const id of new Set(edit.shots.map((shot) => shot.id))) {
    const file = analysis.files.get(id);
    if (file.kind === 'photo') {
      // Prepared once, then kept for later versions
      if (!file.prepared) file.prepared = await withTimeout(preparePhoto(file.item), PREP_TIMEOUT_MS);
      files.set(id, { kind: 'photo', uri: file.prepared.uri, width: file.prepared.width, height: file.prepared.height });
    } else {
      files.set(id, file);
    }
  }

  onProgress?.({ phase: 'rendering' });
  const plan = buildReelPlan(editToShots(edit, files), { title: edit.title, subtitle });
  const result = await ReelRenderer.render(plan);
  if (result.sound === 'failed') {
    console.warn('[Editor] Clip sound could not be added:', result.soundError);
  }
  const used = [...files.values()];
  return {
    uri: result.uri,
    durationMs: result.durationMs,
    renderMs: result.renderMs,
    photoCount: used.filter((f) => f.kind === 'photo').length,
    videoCount: used.filter((f) => f.kind === 'video').length,
    sound: result.sound || 'none',
  };
}
