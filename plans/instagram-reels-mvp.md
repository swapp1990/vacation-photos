# Auto-made Instagram Reels from a trip (MVP)

Branch: `feature/instagram-reels-mvp`

## Goal

On a trip, one tap makes a vertical video (1080x1920, 9:16) of the trip's best photos, with
slow pan/zoom, crossfades and a title card. The user watches it in the app, then saves it to
Photos or sends it to Instagram.

## Decisions

- **Rendered on the phone, not on a server.** Photos never leave the device, there is no server
  bill, and it works offline. The renderer is a small Swift module (`ReelRenderer`, AVFoundation +
  Core Image) next to the existing CloudKit module. The cost: it is native code, so testing it needs
  a new development build (see Testing).
- **No music in the video.** The user adds a song in Instagram's Reels editor, which has the licensed
  catalog and trending audio. Bundling music would raise licensing questions for no gain.
- **Photo choice is automatic and explainable**, not ML: drop screenshots, keep one photo per burst
  (shots seconds apart), spread picks evenly over the trip, prefer favorites, keep time order.
- **Instagram hand-off uses no Meta SDK**: save to Photos, then open Instagram's library link with the
  saved video; the iOS share sheet is the fallback. Meta's official Reels share needs a Facebook App ID,
  which we don't have yet.
- **Small "Made with Vacation Photos" line on the last second.** It's a distribution lever; drop it
  in `reelPlan.js` (`outro`) if it feels wrong.

## MVP (this branch)

| Piece | File |
|---|---|
| Photo choice + timing/motion plan (pure JS, unit-tested) | `src/utils/reelPlan.js` |
| Photo prep, native render call, save, share, Instagram link | `src/services/reelService.js` |
| Make / preview / save / share screen | `src/components/ReelModal.js`, `src/styles/reelModalStyles.js` |
| "Reel" button on the trip header | `App.js` |
| Video renderer | `native-modules/ios/ReelRenderer.swift`, `ReelRendererBridge.m` (copied into `ios/VacationPhotos/`) |
| Preview player | `expo-video` |
| Favorites flag on loaded photos | `src/hooks/usePhotoLoading.js` |

Reel shape: up to 12 photos, first photo 3.0 s with the title (city + dates), others 2.2 s,
0.5 s crossfades, so about 25-28 s. 30 fps H.264, ~10 Mbps.

## Later (not in the MVP)

- Pick/reorder/remove photos before rendering; regenerate with a different mix.
- Styles (fast cuts, beat-synced, polaroid, map intro), aspect choice (4:5 feed post).
- Face-aware framing (the app already has face detection) and blur/duplicate scoring.
- Trip video clips mixed in with photos.
- Render progress bar from native (event emitter).
- Meta's official "Share to Reels" with a Facebook App ID; caption/hashtag suggestions.
- Log the release in the Impressions Agency changelog when it ships (`channel: product`).

## Testing on the phone

This adds native code, so the TestFlight/App Store build can't run it. From this Windows PC:

1. `eas login`, then `eas build --profile development --platform ios` (cloud build; a local
   `--local` iOS build needs a Mac). Install it on the iPhone from the link EAS prints.
2. `npx expo start --dev-client` on the PC, phone on the same Wi-Fi, open the project in the dev app.
3. After that, JS changes reload live; only Swift changes need another build.

Unit tests for the plan: `npm test`.
