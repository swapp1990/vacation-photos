import { MongoClient } from 'mongodb';

/**
 * Usage limits, per device. The numbers come from the server's environment,
 * so they change without an app update:
 *   FREE_AI_REELS   AI reels a device gets before Pro (each reel's edits
 *                   and changes count as one reel)
 *   EDITS_PER_REEL  edits and changes in one reel (fair use, Pro too)
 *   DAILY_EDITS     edits a device can make in a day (fair use, Pro too)
 *   PRO_DEVICE_IDS  comma-separated devices with Pro
 */
export function limitsFromEnv(env = process.env) {
  const int = (value, fallback) => {
    const n = Number.parseInt(value, 10);
    return Number.isFinite(n) && n >= 0 ? n : fallback;
  };
  return {
    freeReels: int(env.FREE_AI_REELS, 3),
    editsPerReel: int(env.EDITS_PER_REEL, 20),
    dailyEdits: int(env.DAILY_EDITS, 60),
    proDeviceIds: new Set((env.PRO_DEVICE_IDS || '').split(',').map((s) => s.trim()).filter(Boolean)),
  };
}

export const today = (now = new Date()) => now.toISOString().slice(0, 10);

/**
 * Whether this device may make another edit in this reel.
 * Returns { allowed, message, pro, freeReelsLeft }.
 */
export function allowance(used, { deviceId }, limits) {
  const pro = limits.proDeviceIds.has(deviceId);
  const newReel = used.reelEdits === 0;
  const reelsAfter = used.reelsStarted + (newReel ? 1 : 0);
  const freeReelsLeft = pro ? null : Math.max(0, limits.freeReels - reelsAfter);
  const deny = (message) => ({ allowed: false, message, pro, freeReelsLeft: pro ? null : Math.max(0, limits.freeReels - used.reelsStarted) });

  if (used.dayEdits >= limits.dailyEdits) {
    return deny("You've made all of today's AI edits. Try again tomorrow.");
  }
  if (used.reelEdits >= limits.editsPerReel) {
    return deny(`This reel has had its ${limits.editsPerReel} AI edits. Close it and start a new one to keep going.`);
  }
  if (newReel && !pro && used.reelsStarted >= limits.freeReels) {
    return deny(`You've made your ${limits.freeReels} free AI reels. More AI reels come with Pro.`);
  }
  return { allowed: true, message: null, pro, freeReelsLeft };
}

/** Counts kept in memory: for tests and local runs. Lost on restart. */
export function memoryUsageStore() {
  const devices = new Map();
  const device = (id) => {
    if (!devices.has(id)) devices.set(id, { reels: new Map(), days: new Map() });
    return devices.get(id);
  };
  return {
    kind: 'memory',
    async get(deviceId, reelId, day) {
      const d = device(deviceId);
      return { reelsStarted: d.reels.size, reelEdits: d.reels.get(reelId) || 0, dayEdits: d.days.get(day) || 0 };
    },
    async record(deviceId, reelId, day) {
      const d = device(deviceId);
      d.reels.set(reelId, (d.reels.get(reelId) || 0) + 1);
      d.days.set(day, (d.days.get(day) || 0) + 1);
    },
    async close() {},
  };
}

/** Counts in MongoDB: one document per device. */
export async function mongoUsageStore(uri) {
  const client = new MongoClient(uri);
  await client.connect();
  const collection = client.db().collection('reel_editor_usage');
  await collection.createIndex({ deviceId: 1 }, { unique: true });
  return {
    kind: 'mongo',
    async get(deviceId, reelId, day) {
      const doc = await collection.findOne({ deviceId });
      return {
        reelsStarted: Object.keys(doc?.reels || {}).length,
        reelEdits: doc?.reels?.[reelId] || 0,
        dayEdits: doc?.days?.[day] || 0,
      };
    },
    async record(deviceId, reelId, day) {
      await collection.updateOne(
        { deviceId },
        { $inc: { [`reels.${reelId}`]: 1, [`days.${day}`]: 1 }, $set: { updatedAt: new Date() } },
        { upsert: true }
      );
    },
    async close() {
      await client.close();
    },
  };
}
