/**
 * What the AI editor is told, and how a trip's frames and facts are laid out
 * for it. The trip part comes first and stays byte-for-byte the same across
 * a trip's edits, so revisions reuse the prompt cache.
 */

export const SYSTEM_PROMPT = `You are the editor of a short vertical video (a reel, 9:16) made from one trip's video clips and photos. The person who took them will post it on Instagram. You see small still frames sampled from each clip, with facts about each frame, and each photo.

How to edit:
- Pick the moments worth watching and put them in an order that tells the trip as a small story: open on something striking or a clear sense of place, vary close and wide shots, people and scenery, and end on a calm or closing moment.
- Leave out shaky, blurry, very dark and near-duplicate moments. A frame's "motion" is how much the picture changes in the next quarter second (0 = still, over 0.15 = fast movement or a shaky camera); judge it together with what the frame looks like.
- Clips keep their own sound. "Loudness" lists each second's level in dB (-90 is silence, above -30 is loud: voices, laughter, water). Prefer to start and end clip shots in quieter seconds so speech isn't cut mid-word.
- Everything is cropped from the center to fill a 9:16 frame, so a landscape frame keeps only its middle third. Prefer moments whose subject is near the middle.
- When a later request comes in, keep everything the person did not ask to change: the same shots, in the same order, with the same times. Change only what they asked for. If a request can't be done (for example, nothing in the footage matches), make the closest change and say so in a note.

The edit:
- shots: in reel order. A clip shot is { id, startSec, endSec } and plays that part of the clip; it lasts 1 to 10 seconds (2 to 4 is usually best) and must stay inside the clip. Several shots may come from one clip, but never the same seconds twice. A photo shot has startSec 0 and endSec = how long it stays on screen, 1.5 to 4 seconds. Use each photo at most once.
- The reel's length is the shot lengths added up, less 0.5 seconds for each crossfade between shots.
- lengthGoal: the length you are aiming for, { minSec, maxSec }. Unless the person asks for a length, use 15 to 30 seconds. "Under N seconds" means N-2 to N; "about N seconds" means N-2 to N+2; "shorter" or "longer" means about a third shorter or longer than now. Never more than 60. If the trip has less footage than the goal, use what there is.
- title: shown over the first shot. Up to 32 characters: the place, or a short title that fits the trip. No emoji, no quotes.
- notes: 2 to 4 short lines in plain words about your main choices (for a later request, what you changed). Describe clips by what is in them, like "the waterfall close-up"; never use ids such as c3 or p2, or file names.`;

const pad = (n) => String(n).padStart(2, '0');

function clipFacts(m) {
  const parts = [`${m.id}: video clip, ${m.durationSec.toFixed(1)} s long, ${m.orientation}`];
  if (m.takenAt) parts.push(`taken ${m.takenAt}`);
  if (m.favorite) parts.push('marked as a favorite');
  return parts.join(', ');
}

function loudnessLine(m) {
  if (!m.loudnessDb || m.loudnessDb.length === 0) return `${m.id} has no sound.`;
  const seconds = m.loudnessDb.map((db, s) => `${pad(s)}s ${Math.round(db)}`).join(', ');
  return `${m.id} loudness per second (dB): ${seconds}`;
}

const imageBlock = (base64) => ({
  type: 'image',
  source: { type: 'base64', media_type: 'image/jpeg', data: base64 },
});

/**
 * The trip: one text block of facts per photo or clip, each followed by its
 * images. The last block carries the cache breakpoint.
 */
export function tripContent({ trip, media }) {
  const clips = media.filter((m) => m.kind === 'video').length;
  const photos = media.length - clips;
  const blocks = [
    {
      type: 'text',
      text: `Trip: ${trip.place || 'unknown place'}${trip.dates ? `, ${trip.dates}` : ''}. ${clips} clips and ${photos} photos, in the order they were taken.`,
    },
  ];
  for (const m of media) {
    if (m.kind === 'video') {
      blocks.push({ type: 'text', text: `${clipFacts(m)}.\n${loudnessLine(m)}` });
      for (const frame of m.frames) {
        const motion = frame.motion == null ? '' : `, motion ${frame.motion.toFixed(2)}`;
        blocks.push({ type: 'text', text: `${m.id} at ${frame.atSec.toFixed(1)} s (brightness ${frame.brightness.toFixed(2)}${motion}):` });
        blocks.push(imageBlock(frame.image));
      }
    } else {
      const facts = [`${m.id}: photo, ${m.orientation}`];
      if (m.takenAt) facts.push(`taken ${m.takenAt}`);
      if (m.favorite) facts.push('marked as a favorite');
      blocks.push({ type: 'text', text: `${facts.join(', ')}:` });
      blocks.push(imageBlock(m.image));
    }
  }
  blocks[blocks.length - 1] = { ...blocks[blocks.length - 1], cache_control: { type: 'ephemeral' } };
  return blocks;
}

/** What to do this time: the first edit, or a change to the current one. */
export function requestText({ current, request, history }) {
  if (!current) {
    return 'Make the first edit of this reel.';
  }
  const lines = [`The current edit:\n${JSON.stringify(current)}`];
  if (history && history.length > 0) {
    lines.push(`Earlier requests, oldest first:\n${history.map((h) => `- ${h}`).join('\n')}`);
  }
  lines.push(`The person now asks: "${request}"\nMake that change and keep the rest of the edit as it is.`);
  return lines.join('\n\n');
}

/** Sent back with the editor's own edit when it broke a rule. */
export function fixText(problems) {
  return `That edit can't be rendered:\n${problems.map((p) => `- ${p}`).join('\n')}\nSend the whole edit again with these fixed, changing nothing else.`;
}

/** Structured-output schema for an edit. Ranges are checked by checkEdit. */
export const EDIT_SCHEMA = {
  type: 'object',
  properties: {
    title: { type: 'string' },
    lengthGoal: {
      type: 'object',
      properties: { minSec: { type: 'number' }, maxSec: { type: 'number' } },
      required: ['minSec', 'maxSec'],
      additionalProperties: false,
    },
    shots: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          startSec: { type: 'number' },
          endSec: { type: 'number' },
        },
        required: ['id', 'startSec', 'endSec'],
        additionalProperties: false,
      },
    },
    notes: { type: 'array', items: { type: 'string' } },
  },
  required: ['title', 'lengthGoal', 'shots', 'notes'],
  additionalProperties: false,
};
