import http from 'node:http';
import crypto from 'node:crypto';
import { EDITOR_LIMITS } from '../../src/utils/reelEdit.js';
import { EditorError } from './editor.js';
import { allowance, today } from './usage.js';

const MAX_BODY_BYTES = 16 * 1024 * 1024;
const MAX_IMAGE_CHARS = 300_000;
const MAX_TEXT = 300;
const MAX_HISTORY = 12;
const RATE_WINDOW_MS = 10 * 60_000;
const RATE_MAX = 40;

export class RequestError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const bad = (message) => new RequestError(400, 'bad_request', message);
const isNum = (v, min, max) => typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;
const isText = (v, max) => typeof v === 'string' && v.length <= max;
const isJpeg = (v) => typeof v === 'string' && v.length <= MAX_IMAGE_CHARS && v.startsWith('/9j/') && /^[A-Za-z0-9+/]+=*$/.test(v);

/**
 * Check an edit request and return just the fields the editor uses.
 * Frames are small JPEGs in base64; nothing else from the phone is passed on.
 */
export function readEditRequest(body) {
  if (!body || typeof body !== 'object') throw bad('Expected a JSON object.');
  const { reelId, trip = {}, media, current = null, request = null, history = [] } = body;
  if (typeof reelId !== 'string' || !/^[A-Za-z0-9-]{8,64}$/.test(reelId)) throw bad('reelId is missing or malformed.');
  if (!isText(trip.place ?? '', 120) || !isText(trip.dates ?? '', 60)) throw bad('trip is malformed.');
  if (!Array.isArray(media) || media.length === 0 || media.length > EDITOR_LIMITS.maxClips + EDITOR_LIMITS.maxPhotos) {
    throw bad('media must list 1 to 64 clips and photos.');
  }

  const ids = new Set();
  let images = 0;
  const clean = media.map((m, i) => {
    const where = `media[${i}]`;
    if (!m || typeof m.id !== 'string' || !/^[cp]\d{1,3}$/.test(m.id) || ids.has(m.id)) throw bad(`${where}.id is malformed or repeated.`);
    ids.add(m.id);
    const kind = m.id.startsWith('c') ? 'video' : 'photo';
    if (m.kind !== kind) throw bad(`${where}.kind doesn't match its id.`);
    if (!['portrait', 'landscape', 'square'].includes(m.orientation)) throw bad(`${where}.orientation is malformed.`);
    if (m.takenAt != null && !isText(m.takenAt, 40)) throw bad(`${where}.takenAt is malformed.`);
    const base = { id: m.id, kind, orientation: m.orientation, takenAt: m.takenAt || null, favorite: m.favorite === true };

    if (kind === 'photo') {
      if (!isJpeg(m.image)) throw bad(`${where}.image must be a small base64 JPEG.`);
      images += 1;
      return { ...base, image: m.image };
    }
    if (!isNum(m.durationSec, 0.5, 3600)) throw bad(`${where}.durationSec is malformed.`);
    if (!Array.isArray(m.frames) || m.frames.length === 0 || m.frames.length > EDITOR_LIMITS.maxFramesPerClip) {
      throw bad(`${where}.frames must have 1 to ${EDITOR_LIMITS.maxFramesPerClip} frames.`);
    }
    const frames = m.frames.map((f, k) => {
      if (!f || !isNum(f.atSec, 0, m.durationSec + 0.1) || !isNum(f.brightness, 0, 1)
        || !(f.motion == null || isNum(f.motion, 0, 1)) || !isJpeg(f.image)) {
        throw bad(`${where}.frames[${k}] is malformed.`);
      }
      return { atSec: f.atSec, brightness: f.brightness, motion: f.motion ?? null, image: f.image };
    });
    images += frames.length;
    const loudness = m.loudnessDb ?? [];
    if (!Array.isArray(loudness) || loudness.length > 3601 || !loudness.every((db) => isNum(db, -200, 10))) {
      throw bad(`${where}.loudnessDb is malformed.`);
    }
    return { ...base, durationSec: m.durationSec, frames, loudnessDb: loudness };
  });
  if (images > EDITOR_LIMITS.maxImages) throw bad(`At most ${EDITOR_LIMITS.maxImages} images.`);

  if (current !== null && (typeof current !== 'object' || !Array.isArray(current.shots)
    || current.shots.length > EDITOR_LIMITS.maxShots || JSON.stringify(current).length > 8000)) {
    throw bad('current is malformed.');
  }
  if (current && !(typeof request === 'string' && request.trim() && request.length <= MAX_TEXT)) {
    throw bad(`A change needs a request of 1 to ${MAX_TEXT} characters.`);
  }
  if (!Array.isArray(history) || history.length > MAX_HISTORY || !history.every((h) => isText(h, MAX_TEXT))) {
    throw bad('history is malformed.');
  }

  return {
    reelId,
    trip: { place: trip.place || '', dates: trip.dates || '' },
    media: clean,
    current,
    request: current ? request.trim() : null,
    history,
    images,
  };
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new RequestError(413, 'too_large', 'Request is too large.'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function rateLimiter({ windowMs = RATE_WINDOW_MS, max = RATE_MAX } = {}) {
  const hits = new Map();
  return (key, now = Date.now()) => {
    const recent = (hits.get(key) || []).filter((t) => now - t < windowMs);
    recent.push(now);
    hits.set(key, recent);
    if (hits.size > 10_000) hits.clear();
    return recent.length <= max;
  };
}

function send(res, status, body) {
  const json = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(json) });
  res.end(json);
}

// Device ids are only logged hashed
const tag = (deviceId) => crypto.createHash('sha256').update(deviceId).digest('hex').slice(0, 8);

/**
 * The reel editor's HTTP server.
 *   GET  /health     → { ok: true }
 *   POST /v1/edits   (header x-device-id) → { edit, lengthSec, usage }
 * Errors are { error: code, message }: bad_request 400, limit_reached 402,
 * too_large 413, rate_limited 429, invalid_edit 502, ai_unavailable 503.
 */
export function createServer({ makeEdit, store, limits, log = console, rate = rateLimiter() }) {
  return http.createServer(async (req, res) => {
    const started = Date.now();
    try {
      const path = (req.url || '').split('?')[0];
      if (req.method === 'GET' && path === '/health') {
        send(res, 200, { ok: true });
        return;
      }
      if (req.method !== 'POST' || path !== '/v1/edits') {
        send(res, 404, { error: 'not_found', message: 'Not found.' });
        return;
      }
      // nginx sets X-Real-IP; the service itself only listens on 127.0.0.1
      const ip = String(req.headers['x-real-ip'] || req.socket.remoteAddress || '');
      if (!rate(ip)) {
        throw new RequestError(429, 'rate_limited', 'Too many requests. Wait a few minutes and try again.');
      }
      const deviceId = String(req.headers['x-device-id'] || '');
      if (!/^[A-Za-z0-9-]{8,64}$/.test(deviceId)) throw bad('x-device-id header is missing or malformed.');

      let body;
      try {
        body = JSON.parse(await readBody(req));
      } catch (error) {
        if (error instanceof RequestError) throw error;
        throw bad('Body is not JSON.');
      }
      const input = readEditRequest(body);

      const day = today();
      const used = await store.get(deviceId, input.reelId, day);
      const allowed = allowance(used, { deviceId }, limits);
      if (!allowed.allowed) {
        log.info(`[edit] ${tag(deviceId)} limit: ${allowed.message}`);
        send(res, 402, { error: 'limit_reached', message: allowed.message });
        return;
      }

      const result = await makeEdit(input);
      await store.record(deviceId, input.reelId, day);
      log.info(
        `[edit] ${tag(deviceId)} reel=${input.reelId.slice(0, 8)} ${input.current ? 'change' : 'first'} ` +
        `media=${input.media.length} images=${input.images} shots=${result.edit.shots.length} ` +
        `length=${result.lengthSec}s attempts=${result.attempts} model=${result.model} ` +
        `in=${result.usage.input_tokens} cache_read=${result.usage.cache_read_input_tokens} ` +
        `cache_write=${result.usage.cache_creation_input_tokens} out=${result.usage.output_tokens} ` +
        `cost=$${result.costUsd.toFixed(4)} ms=${Date.now() - started}`
      );
      send(res, 200, {
        edit: result.edit,
        lengthSec: result.lengthSec,
        usage: { pro: allowed.pro, freeReelsLeft: allowed.freeReelsLeft },
      });
    } catch (error) {
      if (error instanceof RequestError) {
        send(res, error.status, { error: error.code, message: error.message });
        return;
      }
      if (error instanceof EditorError && error.code === 'invalid_edit') {
        log.warn(`[edit] invalid edit twice (cost $${(error.costUsd || 0).toFixed(4)}): ${error.problems.join(' | ')}`);
        send(res, 502, { error: 'invalid_edit', message: "The AI editor couldn't make an edit that fits this trip. Try again." });
        return;
      }
      log.error(`[edit] failed after ${Date.now() - started} ms:`, error?.status || '', error?.message);
      send(res, 503, { error: 'ai_unavailable', message: 'The AI editor is unavailable right now. Try again in a few minutes.' });
    }
  });
}
