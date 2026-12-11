import { NativeModules, Platform, Share, Linking } from 'react-native';
import * as ImageManipulator from 'expo-image-manipulator';
import * as MediaLibrary from 'expo-media-library';
import {
  NOT_ENOUGH_SHOTS_MESSAGE,
  buildReelPlan,
  hasEnoughShots,
  prepWidthFor,
  selectReelShots,
} from '../utils/reelPlan';

const { ReelRenderer } = NativeModules;

const PREP_BATCH_SIZE = 3;
export const PREP_TIMEOUT_MS = 20000;
// A clip may have to come down from iCloud first
export const CLIP_PREP_TIMEOUT_MS = 90000;
const JPEG_QUALITY = 0.9;

// The renderer is native code: it only exists in builds made after it was added.
export function isReelRendererAvailable() {
  return Platform.OS === 'ios' && !!ReelRenderer?.render;
}

export function withTimeout(promise, ms) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error('Timed out')), ms)),
  ]);
}

// Get a full-quality local copy of the photo, upright, shrunk to what the reel needs.
export async function preparePhoto(photo) {
  const info = await MediaLibrary.getAssetInfoAsync(photo.id);
  const source = info.localUri || info.uri;
  if (!source) throw new Error('No local file');

  const width = info.width || photo.width;
  const height = info.height || photo.height;
  const targetWidth = prepWidthFor(width, height);
  const actions = targetWidth ? [{ resize: { width: targetWidth } }] : [];

  const result = await ImageManipulator.manipulateAsync(source, actions, {
    compress: JPEG_QUALITY,
    format: ImageManipulator.SaveFormat.JPEG,
  });
  return { id: photo.id, uri: result.uri, width: result.width, height: result.height };
}

// The clip's file on the phone, downloaded from iCloud first if needed.
export async function prepareClip(video) {
  const info = await MediaLibrary.getAssetInfoAsync(video.id);
  if (!info.localUri) throw new Error('No local file');
  return {
    id: video.id,
    uri: info.localUri,
    width: info.width || video.width,
    height: info.height || video.height,
  };
}

/**
 * Get every photo and clip the shots use, then return the shots ready for
 * buildReelPlan. Cuts from one video share its file. Photos and clips that
 * can't be fetched (iCloud-only with no space, timeouts) are left out.
 */
async function prepareShots(shots, onProgress) {
  const items = [...new Map(shots.map((shot) => [shot.item.id, shot])).values()];
  const prepared = new Map();
  let done = 0;
  for (let i = 0; i < items.length; i += PREP_BATCH_SIZE) {
    const batch = items.slice(i, i + PREP_BATCH_SIZE);
    await Promise.all(
      batch.map(async ({ kind, item }) => {
        const isClip = kind === 'video';
        try {
          const result = await withTimeout(
            isClip ? prepareClip(item) : preparePhoto(item),
            isClip ? CLIP_PREP_TIMEOUT_MS : PREP_TIMEOUT_MS
          );
          prepared.set(item.id, result);
        } catch (error) {
          console.log(`[Reel] Skipping ${isClip ? 'clip' : 'photo'}`, item.id, error?.message);
        }
      })
    );
    done += batch.length;
    onProgress?.({ phase: 'preparing', current: done, total: items.length });
  }

  return shots
    .filter((shot) => prepared.has(shot.item.id))
    .map((shot) => {
      const file = prepared.get(shot.item.id);
      return shot.kind === 'video'
        ? { ...file, kind: 'video', clipStartMs: shot.clipStartMs, clipDurationMs: shot.clipDurationMs }
        : { ...file, kind: 'photo' };
    });
}

/**
 * Make a reel for a trip, start to finish. `variant` 0, 1, 2... gives a
 * different mix of photos, clip moments and motion each time.
 * Returns { uri, durationMs, photoCount, videoCount, sound, renderMs }.
 * `sound` is 'kept' when clips brought their sound, 'none' when there was
 * none to keep, 'failed' when it couldn't be added (the reel is then silent).
 */
export async function createReel({ photos, title, subtitle, variant = 0, onProgress }) {
  if (!isReelRendererAvailable()) {
    throw new Error('This build of the app does not include the reel renderer.');
  }

  onProgress?.({ phase: 'choosing' });
  const picks = selectReelShots(photos, { variant });
  if (!hasEnoughShots(picks)) {
    throw new Error(NOT_ENOUGH_SHOTS_MESSAGE);
  }

  const shots = await prepareShots(picks, onProgress);
  if (!hasEnoughShots(shots)) {
    throw new Error("Couldn't load enough of this trip's photos and videos. They may be in iCloud only.");
  }

  onProgress?.({ phase: 'rendering' });
  const plan = buildReelPlan(shots, { title, subtitle, variant });
  const result = await ReelRenderer.render(plan);
  if (result.sound === 'failed') {
    console.warn('[Reel] Clip sound could not be added:', result.soundError);
  }

  const used = new Map(picks.filter((p) => shots.some((s) => s.id === p.item.id)).map((p) => [p.item.id, p.kind]));
  const kinds = [...used.values()];
  return {
    uri: result.uri,
    durationMs: result.durationMs,
    renderMs: result.renderMs,
    photoCount: kinds.filter((kind) => kind === 'photo').length,
    videoCount: kinds.filter((kind) => kind === 'video').length,
    sound: result.sound || 'none',
  };
}

// Save the reel to the camera roll. Returns the new asset (its id is what Instagram needs).
export async function saveReelToPhotos(uri) {
  const permission = await MediaLibrary.getPermissionsAsync();
  if (!permission.granted) {
    const request = await MediaLibrary.requestPermissionsAsync();
    if (!request.granted) throw new Error('Photo library access is needed to save the reel.');
  }
  return MediaLibrary.createAssetAsync(uri);
}

// iOS share sheet with the video file (Instagram, Messages, AirDrop...).
export async function shareReel(uri) {
  const result = await Share.share({ url: uri });
  return result.action === Share.sharedAction;
}

/**
 * Open Instagram with a saved video selected. Uses Instagram's library link,
 * which needs no Meta app ID; returns false if Instagram didn't open.
 */
export async function openReelInInstagram(assetId) {
  const url = `instagram://library?LocalIdentifier=${encodeURIComponent(assetId)}`;
  try {
    if (!(await Linking.canOpenURL('instagram://app'))) return false;
    await Linking.openURL(url);
    return true;
  } catch (error) {
    console.log('[Reel] Could not open Instagram', error?.message);
    return false;
  }
}
