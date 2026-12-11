# Agentic Video Editing for Trip Reels

**Status: APPROVED** (December 11, 2026)

Builds on: [Instagram Reels MVP](instagram-reels-mvp.md) (`feature/instagram-reels-mvp`)

## 1. Problem Statement

Today the **Reel** button turns a trip's photos into a vertical video using fixed rules. It takes up to 12 photos with the same timing each, and the only control is "New mix". Trip videos, often the liveliest moments, are ignored completely. People want a reel that feels like someone watched their footage and cut the best parts, without having to learn a video editor.

## 2. Solution Overview

An AI editor watches a trip's videos and photos, picks the best moments, trims them, puts them in a story order and renders the reel on the phone. It explains its main choices in a few short lines. Then it takes direction in plain words ("shorter", "open with the waterfall", "more of us, less scenery") and re-edits, for as many rounds as the user wants, with undo.

The editor sees only small still frames sampled from each clip, plus basic facts: when and where it was shot, its length, how much it moves, and how loud it is. Full videos never leave the phone, and rendering stays on the phone as it does today. Users opt in once, after a plain notice. Anyone who says no gets the automatic reel, which now includes videos.

**Decisions (confirmed December 11, 2026):**

1. **Where the AI runs: on our backend.** An AI model there looks at the frames, which gives the best edit quality. We decided against running fully on-device with the phone's built-in model: it would keep the "nothing leaves your phone" promise, but that model can't judge images well and only runs on newer iPhones.
2. **Free vs. Pro: a few free AI reels, then Pro.** Each AI edit costs money. Free users get a few AI reels to try it; Pro gets unlimited use within a fair-use limit. The exact numbers are set on the server.
3. **Clip sound: kept.** Each clip keeps its own sound, with short fades between shots. Instagram still lets the user add music and lower the original sound there.

## 3. Comparison Table

| Aspect | Reel today | Agentic reel |
|---|---|---|
| Goal | Quick slideshow of trip photos | An edited story of the trip's best moments |
| Media | Up to 12 photos | Videos and photos, trimmed to highlights |
| Who decides | Fixed rules: spread over time, prefer favorites, skip bursts | An AI editor that looks at the footage and explains its choices |
| Interaction | One tap; "New mix" reshuffles | One tap, then plain-language changes and undo |
| Length | About 25–28 s, fixed | 15–30 s by default; user can ask for shorter or longer, up to 60 s |
| Sound | Silent (music added in Instagram) | Clips keep their own sound, with fades; music still added in Instagram |
| What leaves the phone | Nothing | Small still frames and clip facts, only after opt-in |
| Output | 1080x1920 video; Save, Share, Post to Instagram | Same |

## 4. User Flow

```
1. Open the "Yosemite · Jun 3–6" trip (14 videos, 62 photos) and tap "Reel".

2. First time only, a notice:
   "To edit your videos, we send small still frames from them to our AI editor.
    Full videos stay on your phone. Frames are deleted after editing."
   [Use AI editor]   [Not now]

3. The screen shows progress:
   "Getting 3 clips from iCloud…" then "Watching your clips… 9 of 14"

4. About 40 s later the preview plays: a 24 s reel. Under it, "Editor's notes":
   • Opened on the Tunnel View reveal
   • Cut the shaky walk up the trail; kept the laugh at the top
   • Ended on the sunset photo with your trip title

5. Below the notes: chips [Shorter] [More energy] [More people] [Calmer]
   and a box: "Tell the editor…"

6. Type: "open with the waterfall close-up and keep it under 15 seconds"

7. "Re-editing…" for about 15 s, then a new preview. Notes:
   • Moved the waterfall close-up to the start
   • Trimmed 4 shots; now 14 s

8. Tap Undo: the 24 s version comes back right away.

9. Tap "Post to Instagram", Save or Share, exactly as today.
```

## 5. Scope

### In Scope (P0 - Must Have)

- **Videos in trips.** Videos join trips by the same place-and-date grouping as photos. The trip view shows them with a length badge and plays them.
- **iCloud-only videos** are downloaded when the editor needs them, with progress shown. A clip that fails to download is skipped, and the editor's notes say which one.
- **Consent before anything leaves the phone.** The notice appears once, the choice is remembered, and it can be changed in Settings. "Not now" makes the automatic reel (now with videos) instead.
- **The AI editor picks moments** from videos and photos: where each clip starts and ends, the order, how long each shot lasts, and the title card text. It avoids shaky, blurry, dark and near-duplicate moments.
- **Editor's notes:** 2–4 plain lines explaining the main choices. Clips are described by what's in them, never by file names.
- **Plain-language changes,** through suggestion chips or free text. At least 10 rounds in a row work in one sitting. Each round keeps what the user didn't ask to change.
- **Undo** goes back at least 5 versions.
- **Rendering stays on the phone:**
  - 1080x1920, 30 fps.
  - Landscape and portrait clips both fill the frame, cropped around people or the main subject.
  - Clip sound is kept, with short fades between shots.
  - Title card and the existing "Made with Vacation Photos" ending.
- **Length:** 15–30 s by default, never over 60 s. A requested length is met within ±2 s.
- **Every edit is checked before rendering.** Each cut must point to a real clip and a real time range in it. An invalid edit is retried once; if it fails again, the user sees an error, not a broken video.
- **Visible errors.** Offline, AI unavailable or usage limit reached each show a clear message with a "Make automatic reel instead" button. The app never swaps in the automatic reel silently.
- **Usage limits** are counted per user, with the numbers set on the server, so they can change without an app update.
- **Save, Share and Post to Instagram** work on the AI reel exactly as they do today.

### Should Have (P1)

- Voice input for directions.
- A strip of shots under the preview: tap one to remove it, or ask for "more like this".
- Slow motion on action moments and speed-up on long stretches.
- On-screen captions from what people say in the clips.
- Live Photos used as 2–3 s motion clips.
- The edit is saved with the trip, so the user can reopen it and keep editing later.
- A render progress bar.

### Out of Scope (v2+)

- Choosing music or cutting to the beat (Instagram covers music).
- Uploading full videos, or rendering on a server.
- Reels that span several trips (for example "my year").
- A frame-accurate manual timeline editor.
- Filters, color grading, stickers and effects.
- Posting to Instagram without the user tapping.
- Android.

## 6. Risks & Mitigations

| Risk | Impact | Mitigation |
|---|---|---|
| Sending frames to an AI looks like breaking the app's "your photos stay on your phone" promise | High | Opt-in with plain wording; small frames that are deleted after the edit; App Privacy details and privacy policy updated; the automatic reel stays fully on-device |
| App Review rejects the app for sharing personal data with a third-party AI without clear permission | High | Consent screen before the first upload that names what is sent and to whom; privacy manifest and App Store privacy details updated in the same release |
| Rendering many 4K clips runs out of memory, overheats or crashes the phone | High | Render from scaled-down copies of the clips; test 30+ 4K clips on the oldest supported iPhone; cancel cleanly when the sheet closes |
| Adding videos changes how existing photo trips are grouped, or breaks today's reel | High | Photo-only trips keep the same trips and the same automatic reel as today; regression checks on trip counts and dates |
| AI cost per reel is too high for trips with many clips | Med | Cap the frames per clip and per trip; use low-resolution frames; enforce usage limits; log the cost of every reel |
| Downloading iCloud videos and analyzing them takes minutes | Med | Show progress for each step; analyze clips in parallel; start with clips already on the phone; cap at the 40 most relevant clips |
| The AI picks bad moments or misreads a request | Med | Editor's notes make every choice visible; undo is always one tap away; requests are checked against the result (for example, the length) |
| Downloading iCloud videos over cellular uses a lot of the user's data | Low | Ask first before downloading more than 200 MB on cellular |
| Frames show sensitive moments (children, private scenes) | Med | Frames and edits are not stored on the server after the request and are never used for training; retention is written in the privacy policy |

## 7. Success Criteria Checklist

### Videos in Trips
- [ ] A trip with videos shows each video with its length, and it plays in the trip view.
- [ ] Videos land in the same trip as photos taken at the same place and dates.
- [ ] A trip made only of videos (no photos) appears and can make a reel.
- [ ] An iCloud-only video shows download progress when the editor needs it.

### Consent & Privacy
- [ ] No frame leaves the phone before the user taps "Use AI editor".
- [ ] "Not now" makes the automatic reel, and no AI request is sent.
- [ ] The consent choice is remembered across app restarts and can be changed in Settings.
- [ ] Frames are gone from the server once the edit request finishes.

### First AI Edit
- [ ] A trip with videos gets a reel that includes at least one video moment.
- [ ] The reel is 15–30 s long unless the user asked for another length.
- [ ] Editor's notes show 2–4 lines and no file names.
- [ ] Every cut in the edit lies inside its clip's real length (checked before rendering).
- [ ] Shaky or very dark stretches of a test clip are left out.

### Revisions
- [ ] "Under 15 seconds" produces a reel of 13–15 s.
- [ ] "Open with the waterfall" makes the waterfall shot the first one.
- [ ] 10 revisions in a row each produce a playable reel.
- [ ] Undo steps back through at least 5 earlier versions in order.
- [ ] Shots the user didn't mention stay in place after a change.

### Rendering
- [ ] The output is 1080x1920 at 30 fps and plays in Photos and Instagram.
- [ ] Landscape and portrait clips both fill the frame with no black bars.
- [ ] Clip sound plays, with no clicks at cuts.
- [ ] The title card and the ending line appear as they do today.

### Errors & Limits
- [ ] Offline shows a clear message and a "Make automatic reel instead" button.
- [ ] An invalid edit from the AI is rejected and retried; the user never sees a broken video.
- [ ] Reaching the usage limit shows the limit message and offers the automatic reel.
- [ ] Closing the sheet mid-edit stops the work and leaves no partial video in Photos.

### Performance
- [ ] The first AI reel is ready within 60 s for a trip with 20 on-phone clips, on an iPhone 15 Pro over Wi-Fi.
- [ ] A revision is ready within 20 s.
- [ ] A 30-clip trip of 4K video renders without a crash or memory warning.

### No Regressions
- [ ] Photo-only trips have the same trips, counts and dates as before.
- [ ] The automatic reel for a photo-only trip uses the same photos and timing as today.
- [ ] Save, Share, Post to Instagram and New mix work on both reel types.
- [ ] Sharing a trip, the App Clip and face detection work as before.
- [ ] All existing unit tests pass.

## 8. End-to-End Test List

Test library: the simulator's sample trips, plus one test trip of at least 20 real videos (a mix of landscape, portrait, shaky, dark and silent clips) with location and dates.

**E2E-1: Videos appear in trips**
1. Do: Add the test trip's videos to the simulator, then open the app.
2. Verify: The test trip appears with its videos, each showing its length.
3. Verify: Photo-only sample trips show the same counts and dates as before.

**E2E-2: Consent declined**
1. Do: Fresh install. Open the test trip and tap Reel, then "Not now".
2. Verify: The automatic reel renders and includes video moments.
3. Verify: The server log shows no AI request from this device.

**E2E-3: First AI edit**
1. Do: Tap Reel, then "Use AI editor".
2. Verify: Progress shows clip counts moving.
3. Verify: The reel is 15–30 s, has at least 3 video moments and plays.
4. Verify: The notes show 2–4 lines with no file names.
5. Verify: The edit log shows every cut inside its clip's length.

**E2E-4: Revisions follow directions**
1. Do: Type "keep it under 15 seconds".
2. Verify: The new reel is 13–15 s.
3. Do: Type "open with the waterfall".
4. Verify: The first shot is from the waterfall clip; the other shots keep their order.

**E2E-5: Many rounds and undo**
1. Do: Make 10 changes in a row, using chips and typed text.
2. Verify: Each round produces a playable reel.
3. Do: Tap Undo 5 times.
4. Verify: Each step brings back the previous version, in order.

**E2E-6: Mixed orientations**
1. Do: Make a reel from a trip with both landscape and portrait clips.
2. Verify: Every frame is filled, with no black bars, and people stay in frame.

**E2E-7: iCloud-only clips**
1. Do: Use a trip where some clips are only in iCloud.
2. Verify: Download progress shows, then the edit continues.
3. Do: Cut the network partway through a download.
4. Verify: That clip is skipped, the notes name it, and the reel still renders.

**E2E-8: Offline**
1. Do: Turn on airplane mode, open a trip and tap Reel, then "Use AI editor".
2. Verify: A clear offline message and a "Make automatic reel instead" button.
3. Do: Tap that button.
4. Verify: The automatic reel renders.

**E2E-9: Invalid AI edit**
1. Do: Use the test switch that makes the AI return a cut past a clip's end.
2. Verify: The edit is rejected and retried.
3. Verify: When the retry is also invalid, an error shows. No crash, no broken video.

**E2E-10: Usage limit**
1. Do: Set the server limit to 1, then make 2 AI reels.
2. Verify: The second shows the limit message and offers the automatic reel.

**E2E-11: Existing reel unchanged**
1. Do: Open a photo-only sample trip and tap Reel.
2. Verify: The photos and length match today's reel.
3. Do: Tap New mix, Save and Share.
4. Verify: All three work as before.

**E2E-12: Performance**
1. Do: On an iPhone 15 Pro over Wi-Fi, make an AI reel for a 20-clip trip, then one revision.
2. Verify: The first reel is ready within 60 s and the revision within 20 s.
3. Do: Make a reel from a 30-clip 4K trip.
4. Verify: No crash and no memory warning in the device log.

**E2E-13: Privacy on the server**
1. Do: Make an AI reel, then check the server's storage and logs.
2. Verify: No frames are stored after the request finishes, and logs hold no images.

## 9. Manual Testing Checklist (Post-Deploy)

### Quick Smoke Test (2 min)
- [ ] Open a recent trip with videos: the videos show with their lengths.
- [ ] Tap Reel, then "Use AI editor": a reel plays within about a minute.
- [ ] The editor's notes read naturally and match what's in the reel.

### Feature Check (5 min)
- [ ] Tap "Shorter": the new reel is clearly shorter.
- [ ] Type a specific request ("start with the beach"): the reel follows it.
- [ ] Undo twice: the earlier versions come back.
- [ ] Mix landscape and portrait clips: no black bars, faces not cut off.
- [ ] Clip sound plays, with smooth fades between shots.

### Routing/Integration (3 min)
- [ ] Post to Instagram: the reel opens in Instagram's editor.
- [ ] Save: the reel appears in Photos.
- [ ] Airplane mode: a clear message and the automatic reel option.
- [ ] Settings: the AI editor can be turned off, after which Reel makes the automatic reel.

### No Regressions (2 min)
- [ ] Photo-only trips look the same as before.
- [ ] The automatic reel and New mix still work.
- [ ] Sharing a trip still works.
