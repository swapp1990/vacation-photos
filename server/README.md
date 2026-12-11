# Reel editor service

The AI editor behind the app's AI reels. The app sends small still frames from a trip's clips (and small copies of its photos) plus a few facts: length, when in the trip, brightness, motion, loudness per second. Claude Opus 5.5 looks at them and returns an edit: which moments, in what order, how long, a title, and 2–4 notes. Full videos never leave the phone, and the phone renders the reel.

Every edit is checked with the same rules the app uses (`src/utils/reelEdit.js`) before it is returned. An edit that breaks a rule goes back to the model once with the problems listed; a second bad edit is a `502 invalid_edit`. Frames are only held while a request runs, and they are never logged or stored.

## Run

```bash
npm install
cp .env.example .env   # then fill in ANTHROPIC_API_KEY and MONGODB_URI
npm start              # http://127.0.0.1:8787
npm test
```

For a quick local run without MongoDB, start it with `USAGE_STORE=memory npm start` (usage counts then reset on restart). To point a simulator build at it, put `EXPO_PUBLIC_REEL_EDITOR_URL=http://localhost:8787` in the app's `.env.local` before building.

## API

`POST /v1/edits` with header `x-device-id` and JSON `{ reelId, trip: { place, dates }, media, current, request, history }`. Leave out `current` for the first edit; send `current` with `request` for a change. It returns `{ edit, lengthSec, usage: { pro, freeReelsLeft } }`.

Errors are `{ error, message }`: `bad_request` 400, `limit_reached` 402, `too_large` 413, `rate_limited` 429, `invalid_edit` 502, `ai_unavailable` 503. The app shows the message, with a button to make the automatic reel instead.

`GET /health` returns `{ ok: true }`.

## Limits

These are set in `.env`, so they change without an app update:

| Variable | Default | Meaning |
|---|---|---|
| `FREE_AI_REELS` | 3 | AI reels a device gets before Pro; a reel's changes count as one reel |
| `EDITS_PER_REEL` | 20 | edits and changes in one reel (fair use, Pro too) |
| `DAILY_EDITS` | 60 | edits a device can make in a day (fair use, Pro too) |
| `PRO_DEVICE_IDS` | (none) | comma-separated device ids with Pro |
| `EDITOR_EFFORT` | medium | Claude effort level |

Each address may also send at most 40 requests per 10 minutes. The service listens on 127.0.0.1 and expects a reverse proxy (nginx) in front of it.

Each edit logs one line with token counts and an estimated cost, and no content.
