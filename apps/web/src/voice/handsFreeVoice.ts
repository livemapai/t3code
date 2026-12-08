import type { HandsFreeReply, VoiceSessionTarget } from "@t3tools/client-runtime/voice-mode";
import { useSyncExternalStore } from "react";

/**
 * listening: dictating the next request. sending: the request is being transcribed.
 * thinking: the provider is working on it. speaking: its reply is read aloud.
 */
export type HandsFreePhase = "idle" | "listening" | "sending" | "thinking" | "speaking";

export interface HandsFreeVoiceState {
  readonly phase: HandsFreePhase;
  readonly target: VoiceSessionTarget | null;
  readonly muted: boolean;
  /** The thread's latest assistant message id when the request was sent. */
  readonly before: string | null;
  /** The reply being read aloud. */
  readonly reply: HandsFreeReply | null;
}

const IDLE: HandsFreeVoiceState = {
  phase: "idle",
  target: null,
  muted: false,
  before: null,
  reply: null,
};

function sameTarget(a: VoiceSessionTarget | null, b: VoiceSessionTarget | null): boolean {
  return (
    a !== null && b !== null && a.environmentId === b.environmentId && a.threadId === b.threadId
  );
}

/**
 * The app's single hands-free conversation. The thread's composer drives it, since dictation
 * and sending belong to the composer; this only holds where the conversation is.
 */
class HandsFreeVoice {
  private state: HandsFreeVoiceState = IDLE;
  private readonly listeners = new Set<() => void>();

  getState = (): HandsFreeVoiceState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  isActiveFor(target: VoiceSessionTarget | null): boolean {
    return this.state.phase !== "idle" && sameTarget(this.state.target, target);
  }

  start(target: VoiceSessionTarget): void {
    this.set({ ...IDLE, phase: "listening", target, muted: this.state.muted });
  }

  stop(): void {
    if (this.state.phase === "idle") return;
    this.set({ ...IDLE, muted: this.state.muted });
  }

  /** Ends the conversation only if it is on `target`, such as when its thread closes. */
  stopFor(target: VoiceSessionTarget): void {
    if (this.isActiveFor(target)) this.stop();
  }

  toggleMuted(): void {
    this.set({ ...this.state, muted: !this.state.muted });
  }

  /** Moves the conversation on `target` from `from` to the next phase; a stale step is ignored. */
  advance(
    target: VoiceSessionTarget,
    from: HandsFreePhase,
    next: Pick<HandsFreeVoiceState, "phase"> &
      Partial<Pick<HandsFreeVoiceState, "before" | "reply">>,
  ): boolean {
    if (!this.isActiveFor(target) || this.state.phase !== from) return false;
    this.set({ ...this.state, before: null, reply: null, ...next });
    return true;
  }

  private set(next: HandsFreeVoiceState): void {
    this.state = next;
    // oxlint-disable-next-line unicorn/no-useless-spread -- A notification can mutate subscriptions re-entrantly; iterate a snapshot.
    for (const listener of [...this.listeners]) listener();
  }
}

export const handsFreeVoice = new HandsFreeVoice();

export function useHandsFreeVoiceState(): HandsFreeVoiceState {
  return useSyncExternalStore(
    handsFreeVoice.subscribe,
    handsFreeVoice.getState,
    handsFreeVoice.getState,
  );
}

/** Whether the conversation is on `target`; re-renders only when that changes. */
export function useHandsFreeVoiceActiveFor(target: VoiceSessionTarget | null): boolean {
  const getActive = () => handsFreeVoice.isActiveFor(target);
  return useSyncExternalStore(handsFreeVoice.subscribe, getActive, getActive);
}
