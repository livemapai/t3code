/**
 * Hands-free voice for providers without a realtime voice model: dictate, send after a pause,
 * then read the final reply aloud before listening again.
 */

/** Dictation levels (smoothed RMS, 0..1) that count as speech and as silence; between is neither. */
const SPEECH_LEVEL = 0.1;
const SILENCE_LEVEL = 0.05;
/** Speech heard before a pause can end the utterance, so a cough or click does not send. */
const MIN_SPEECH_MS = 300;
const END_SILENCE_MS = 1200;

/**
 * Reports, once, when an utterance ends: after some speech, the first pause of
 * `END_SILENCE_MS`. Feed it every level sample with its time in milliseconds.
 */
export function createSpeechEndpoint(): (level: number, atMs: number) => boolean {
  let heardMs = 0;
  let lastAt: number | null = null;
  let silenceSince: number | null = null;
  let ended = false;
  return (level, atMs) => {
    const elapsed = lastAt === null ? 0 : Math.max(0, atMs - lastAt);
    lastAt = atMs;
    if (ended) return false;
    if (level >= SPEECH_LEVEL) {
      heardMs += elapsed;
      silenceSince = null;
      return false;
    }
    // A pause starts below the silence level; levels in between neither start nor break it.
    if (level > SILENCE_LEVEL && silenceSince === null) return false;
    silenceSince ??= atMs;
    if (heardMs < MIN_SPEECH_MS || atMs - silenceSince < END_SILENCE_MS) return false;
    ended = true;
    return true;
  };
}

export interface HandsFreeReply {
  readonly id: string;
  readonly text: string;
  readonly streaming: boolean;
}

export type HandsFreeTurnOutcome =
  | { readonly kind: "waiting" }
  | { readonly kind: "listen" }
  | { readonly kind: "speak"; readonly reply: HandsFreeReply };

/**
 * What the conversation does after sending: keep waiting while the turn runs, speak the reply
 * it settled on, or listen again when the turn ended without one. `before` is the thread's
 * latest assistant message when the request was sent; `sawBusy` whether the turn was seen running.
 */
export function resolveHandsFreeTurn(input: {
  readonly busy: boolean;
  readonly sawBusy: boolean;
  readonly before: string | null;
  readonly latest: HandsFreeReply | null;
}): HandsFreeTurnOutcome {
  if (input.busy) return { kind: "waiting" };
  const reply = input.latest !== null && input.latest.id !== input.before ? input.latest : null;
  if (reply === null) return input.sawBusy ? { kind: "listen" } : { kind: "waiting" };
  if (reply.streaming) return { kind: "waiting" };
  return reply.text.trim() ? { kind: "speak", reply } : { kind: "listen" };
}
