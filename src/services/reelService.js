import { NativeModules, Platform, Share, Linking } from 'react-native';
import * as ImageManipulator from 'expo-image-manipulator';
import * as MediaLibrary from 'expo-media-library';
import { REEL_DEFAULTS, buildReelPlan, prepWidthFor, selectReelPhotos } from '../utils/reelPlan';

const { ReelRenderer } = NativeModules;

const PREP_BATCH_SIZE = 3;
const PREP_TIMEOUT_MS = 20000;
const JPEG_QUALITY = 0.9;

// The renderer is native code: it only exists in builds made after it was added.
export function isReelRendererAvailable() {
  return Platform.OS === 'ios' && !!ReelRenderer?.render;
}

function withTimeout(promise, ms) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error('Timed out')), ms)),
  ]);
}

// Get a full-quality local copy of the photo, upright, shrunk to what the reel needs.
async function preparePhoto(photo) {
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

// Photos that can't be fetched (iCloud-only with no space, timeouts) are skipped.
async function preparePhotos(photos, onProgress) {
  const prepared = [];
  let done = 0;
  for (let i = 0; i < photos.length; i += PREP_BATCH_SIZE) {
    const batch = photos.slice(i, i + PREP_BATCH_SIZE);
    const results = await Promise.all(
      batch.map((photo) =>
        withTimeout(preparePhoto(photo), PREP_TIMEOUT_MS).catch((error) => {
          console.log('[Reel] Skipping photo', photo.id, error?.message);
          return null;
        })
      )
    );
    for (const result of results) {
      if (result) prepared.push(result);
    }
    done += batch.length;
    onProgress?.({ phase: 'preparing', current: done, total: photos.length });
  }
  return prepared;
}

/**
 * Make a reel for a trip, start to finish. `variant` 0, 1, 2... gives a
 * different mix of photos and motion each time.
 * Returns { uri, durationMs, photoCount, renderMs }.
 */
export async function createReel({ photos, title, subtitle, variant = 0, onProgress }) {
  if (!isReelRendererAvailable()) {
    throw new Error('This build of the app does not include the reel renderer.');
  }

  onProgress?.({ phase: 'choosing' });
  const picks = selectReelPhotos(photos, { variant });
  if (picks.length < REEL_DEFAULTS.minPhotos) {
    throw new Error(`A reel needs at least ${REEL_DEFAULTS.minPhotos} different photos.`);
  }

  const images = await preparePhotos(picks, onProgress);
  if (images.length < REEL_DEFAULTS.minPhotos) {
    throw new Error("Couldn't load enough of this trip's photos. They may be in iCloud only.");
  }

  onProgress?.({ phase: 'rendering' });
  const plan = buildReelPlan(images, { title, subtitle, variant });
  const result = await ReelRenderer.render(plan);

  return {
    uri: result.uri,
    durationMs: result.durationMs,
    renderMs: result.renderMs,
    photoCount: images.length,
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
