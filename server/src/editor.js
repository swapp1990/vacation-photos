import Anthropic from '@anthropic-ai/sdk';
import { checkEdit } from '../../src/utils/reelEdit.js';
import { EDIT_SCHEMA, SYSTEM_PROMPT, fixText, requestText, tripContent } from './prompt.js';

export const MODEL = 'claude-opus-5-5';

// Claude Opus 5.5, $ per million tokens; cache writes are 5-minute writes (1.25x)
const PRICE = { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 };

export class EditorError extends Error {
  constructor(code, message, problems = []) {
    super(message);
    this.name = 'EditorError';
    this.code = code;
    this.problems = problems;
  }
}

/** One request to Claude, streamed so long thinking can't time it out. */
export function anthropicModel({ client = new Anthropic(), model = MODEL, effort = 'medium' } = {}) {
  return async (content) => {
    const stream = client.beta.messages.stream({
      model,
      max_tokens: 16000,
      // A declined request is retried on the model Anthropic picks for it
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      system: SYSTEM_PROMPT,
      output_config: { effort, format: { type: 'json_schema', schema: EDIT_SCHEMA } },
      messages: [{ role: 'user', content }],
    });
    return stream.finalMessage();
  };
}

function costUsd(usage = {}) {
  const dollars =
    (usage.input_tokens || 0) * PRICE.input +
    (usage.output_tokens || 0) * PRICE.output +
    (usage.cache_read_input_tokens || 0) * PRICE.cacheRead +
    (usage.cache_creation_input_tokens || 0) * PRICE.cacheWrite;
  return Math.round(dollars) / 1e6;
}

function addUsage(total, usage = {}) {
  for (const key of ['input_tokens', 'output_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens']) {
    total[key] = (total[key] || 0) + (usage[key] || 0);
  }
  return total;
}

const round2 = (n) => Math.round(n * 100) / 100;

function normalize(edit) {
  return {
    title: edit.title.trim(),
    lengthGoal: { minSec: edit.lengthGoal.minSec, maxSec: edit.lengthGoal.maxSec },
    shots: edit.shots.map((s) => ({ id: s.id, startSec: round2(s.startSec), endSec: round2(s.endSec) })),
    notes: edit.notes.map((note) => note.trim()),
  };
}

/** The edit in a reply, or the reason there isn't a usable one. */
function readReply(message) {
  if (message.stop_reason === 'refusal') {
    throw new EditorError('unavailable', 'The AI editor declined to edit this trip.');
  }
  if (message.stop_reason === 'max_tokens') {
    return { edit: null, problems: ['The reply was cut off before the edit was complete.'] };
  }
  const text = message.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
  try {
    return { edit: JSON.parse(text), problems: [] };
  } catch {
    return { edit: null, problems: ['The reply was not a JSON edit.'] };
  }
}

/**
 * Make an edit, or change the current one. Every edit is checked against the
 * trip's media; one that breaks a rule goes back once with the problems, and
 * a second bad edit fails with code 'invalid_edit'.
 * `ask(content)` sends one user message and returns Claude's reply.
 */
export function createEditor({ ask = anthropicModel() } = {}) {
  return async function makeEdit({ trip, media, current = null, request = null, history = [] }) {
    const facts = media.map((m) => ({ id: m.id, kind: m.kind, durationSec: m.durationSec }));
    const trip_ = tripContent({ trip, media });
    const task = requestText({ current, request, history });
    const usage = {};
    let lastProblems = [];
    let lastEdit = null;

    for (let attempt = 1; attempt <= 2; attempt++) {
      const content = [...trip_, { type: 'text', text: task }];
      if (attempt > 1) {
        const previous = lastEdit ? `Your edit was:\n${JSON.stringify(lastEdit)}\n\n` : '';
        content.push({ type: 'text', text: previous + fixText(lastProblems) });
      }
      const message = await ask(content);
      addUsage(usage, message.usage);
      const reply = readReply(message);
      const check = reply.edit ? checkEdit(reply.edit, facts) : { ok: false, problems: reply.problems };
      if (check.ok) {
        return {
          edit: normalize(reply.edit),
          lengthSec: check.lengthSec,
          attempts: attempt,
          model: message.model,
          usage,
          costUsd: costUsd(usage),
        };
      }
      lastEdit = reply.edit;
      lastProblems = check.problems;
    }
    const error = new EditorError('invalid_edit', "The AI editor's edit didn't fit this trip's clips.", lastProblems);
    error.usage = usage;
    error.costUsd = costUsd(usage);
    throw error;
  };
}
