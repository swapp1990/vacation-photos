import { createServer } from './src/app.js';
import { anthropicModel, createEditor, MODEL } from './src/editor.js';
import { limitsFromEnv, memoryUsageStore, mongoUsageStore } from './src/usage.js';

// USAGE_STORE=memory keeps counts in memory (local runs only: they reset on restart)
const store = process.env.USAGE_STORE === 'memory'
  ? memoryUsageStore()
  : await mongoUsageStore(process.env.MONGODB_URI);

const limits = limitsFromEnv();
const makeEdit = createEditor({ ask: anthropicModel({ effort: process.env.EDITOR_EFFORT || 'medium' }) });
const log = { info: console.log, warn: console.warn, error: console.error };
const server = createServer({ makeEdit, store, limits, log });

const port = Number(process.env.PORT || 8787);
const host = process.env.HOST || '127.0.0.1';
server.listen(port, host, () => {
  console.log(
    `Reel editor on http://${host}:${port} · ${MODEL} · usage in ${store.kind} · ` +
    `free reels ${limits.freeReels}, ${limits.editsPerReel} edits per reel, ${limits.dailyEdits} a day, ${limits.proDeviceIds.size} Pro devices`
  );
});

const stop = async () => {
  server.close();
  await store.close();
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
