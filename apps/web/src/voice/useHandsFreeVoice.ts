import {
  createSpeechEndpoint,
  resolveHandsFreeTurn,
  type HandsFreeReply,
  type VoiceSessionTarget,
} from "@t3tools/client-runtime/voice-mode";
import type { ReadAloudSettings } from "@t3tools/contracts/readAloud";
import { msg, useMessages } from "gt-react";
import { useEffect, useLayoutEffect, useRef } from "react";

import { toastManager } from "../components/ui/toast";
import { useClientSettings } from "../hooks/useSettings";
import { useStableCallback } from "../hooks/useStableCallback";
import { readAloudController } from "../speech/readAloud";
import type { useEnvironmentSpeechInput } from "../speech/useEnvironmentSpeechInput";
import { handsFreeVoice, useHandsFreeVoiceState, type HandsFreePhase } from "./handsFreeVoice";

/** Replies are read with the Read Aloud voice, or the system voice while Read Aloud is off. */
function voiceReadAloudSettings(settings: ReadAloudSettings): ReadAloudSettings {
  return settings.provider === "off" ? { ...settings, provider: "system" } : settings;
}

/**
 * Resolves once nothing is being read. A speed change or a jump restarts the same reading, and
 * the user may read another reply; listening waits for those instead of hearing them.
 */
function untilReadAloudIdle(): Promise<void> {
  return new Promise((resolve) => {
    const idle = () => {
      const { status } = readAloudController.getSnapshot();
      return status === "idle" || status === "error";
    };
    if (idle()) {
      resolve();
      return;
    }
    const unsubscribe = readAloudController.subscribe(() => {
      if (!idle()) return;
      unsubscribe();
      resolve();
    });
  });
}

/**
 * Drives the hands-free conversation on the composer's thread: dictates until a pause, sends
 * the draft, waits for the turn to settle, then reads the reply aloud and listens again.
 * Returns the phase on this thread and a way to send before the pause is heard.
 */
export function useHandsFreeVoice(input: {
  readonly target: VoiceSessionTarget;
  readonly speech: ReturnType<typeof useEnvironmentSpeechInput>;
  /** Sends the composer's draft, which holds the dictated request; false if nothing was sent. */
  readonly send: () => boolean;
  readonly busy: boolean;
  /** The thread's latest assistant message, with its read-aloud id. */
  readonly latestReply: HandsFreeReply | null;
}): {
  readonly phase: HandsFreePhase;
  readonly canSendNow: boolean;
  readonly sendNow: () => void;
} {
  const state = useHandsFreeVoiceState();
  const { speech, busy } = input;
  // The store keeps one target object for the whole conversation, so effects can depend on it.
  const target = handsFreeVoice.isActiveFor(input.target) ? state.target : null;
  const phase = target ? state.phase : "idle";
  // A recording that heard nothing can simply listen again.
  const speechPhase =
    speech.state.phase === "error" && speech.state.errorCode === "no-speech"
      ? "idle"
      : speech.state.phase;
  const readAloudSettings = useClientSettings((settings) => settings.readAloud);

  const m = useMessages();

  const latestRef = useRef({ ...input, readAloudSettings, m });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publishes committed props to the dictation and playback callbacks
  useLayoutEffect(() => {
    latestRef.current = { ...input, readAloudSettings, m };
  });
  // The draft whose recording the conversation started. The composer can move to another
  // thread's draft, so the recording is cancelled by this owner, not the composer's current one.
  const ownerRef = useRef<string | null>(null);
  const cancelRecording = useStableCallback(() => {
    const owner = ownerRef.current;
    if (owner !== null) latestRef.current.speech.cancelOwner(owner);
  });

  const sendNow = useStableCallback(() => {
    if (!target || speech.state.phase !== "recording") return;
    if (!handsFreeVoice.advance(target, "listening", { phase: "sending" })) return;
    latestRef.current.speech.submitAfterDictation(() => {
      const reply = latestRef.current.latestReply;
      if (
        !handsFreeVoice.advance(target, "sending", { phase: "thinking", before: reply?.id ?? null })
      )
        return;
      // A blocked or rejected send leaves the draft for the user and listens again.
      if (!latestRef.current.send())
        handsFreeVoice.advance(target, "thinking", { phase: "listening" });
    });
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- ending the conversation, or leaving its thread, releases the microphone
  useEffect(() => {
    if (!target) return;
    return () => {
      cancelRecording();
      ownerRef.current = null;
      handsFreeVoice.stopFor(target);
    };
  }, [target, cancelRecording]);

  // A start that never reached recording, such as one that opened voice setup, ends the
  // conversation instead of retrying it.
  const attemptRef = useRef<{ recorded: boolean } | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opens dictation, an external microphone session, whenever the conversation listens
  useEffect(() => {
    if (!target || phase !== "listening") {
      attemptRef.current = null;
      return;
    }
    if (speechPhase === "error") {
      // An error left by an earlier recording is cleared; one while listening ends the conversation.
      if (attemptRef.current === null) latestRef.current.speech.cancel();
      else handsFreeVoice.stop();
      return;
    }
    if (speechPhase !== "idle") {
      if (speechPhase === "recording" && attemptRef.current) attemptRef.current.recorded = true;
      if (state.muted) {
        attemptRef.current = null;
        cancelRecording();
      }
      return;
    }
    if (state.muted) return;
    if (attemptRef.current && !attemptRef.current.recorded) {
      handsFreeVoice.stop();
      return;
    }
    const attempt = { recorded: false };
    attemptRef.current = attempt;
    ownerRef.current = latestRef.current.speech.ownerKey;
    void latestRef.current.speech.tryStart().then((started) => {
      // Setup, a disabled composer, or another recording took over; each explains itself.
      if (!started && attemptRef.current === attempt) handsFreeVoice.stopFor(target);
    });
  }, [target, phase, speechPhase, state.muted, cancelRecording]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens to the microphone level for the pause that ends a request
  useEffect(() => {
    if (phase !== "listening" || speechPhase !== "recording") return;
    const ended = createSpeechEndpoint();
    return latestRef.current.speech.subscribeLevel((level) => {
      if (ended(level, performance.now())) sendNow();
    });
  }, [phase, speechPhase, sendNow]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows dictation finishing: an empty transcript listens again, a failed one ends the conversation
  useEffect(() => {
    if (!target || phase !== "sending") return;
    if (speechPhase === "idle") handsFreeVoice.advance(target, "sending", { phase: "listening" });
    else if (speechPhase === "error") handsFreeVoice.stop();
  }, [target, phase, speechPhase]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a turn started another way, such as a typed message, is answered aloud too
  useEffect(() => {
    if (!target || phase !== "listening" || !busy) return;
    cancelRecording();
    const reply = latestRef.current.latestReply;
    // A reply still streaming belongs to this turn, so it is not one to skip.
    const before = reply && !reply.streaming ? reply.id : null;
    handsFreeVoice.advance(target, "listening", { phase: "thinking", before });
  }, [target, phase, busy, cancelRecording]);

  const sawBusyRef = useRef(false);
  const reply = input.latestReply;
  const replyId = reply?.id ?? null;
  const replyText = reply?.text ?? "";
  const replyStreaming = reply?.streaming ?? false;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows the thread's run, which the server settles, to know when to speak
  useEffect(() => {
    if (!target || phase !== "thinking") {
      sawBusyRef.current = false;
      return;
    }
    if (busy) sawBusyRef.current = true;
    const outcome = resolveHandsFreeTurn({
      busy,
      sawBusy: sawBusyRef.current,
      before: state.before,
      latest: replyId === null ? null : { id: replyId, text: replyText, streaming: replyStreaming },
    });
    if (outcome.kind === "listen")
      handsFreeVoice.advance(target, "thinking", { phase: "listening" });
    else if (outcome.kind === "speak")
      handsFreeVoice.advance(target, "thinking", { phase: "speaking", reply: outcome.reply });
  }, [phase, busy, state.before, replyId, replyText, replyStreaming, target]);

  const speaking = phase === "speaking" ? state.reply : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- plays the reply through the read-aloud player, an external audio session
  useEffect(() => {
    if (!target || !speaking) return;
    let current = true;
    void readAloudController
      .start(
        speaking.id,
        speaking.text,
        voiceReadAloudSettings(latestRef.current.readAloudSettings),
      )
      .catch(() => undefined)
      .then(untilReadAloudIdle)
      .then(() => {
        if (!current) return;
        const result = readAloudController.getSnapshot();
        if (result.id === speaking.id && result.status === "error")
          toastManager.add({
            type: "error",
            title: latestRef.current.m(msg("Could not read the reply aloud")),
            description: result.error,
          });
        handsFreeVoice.advance(target, "speaking", { phase: "listening" });
      });
    return () => {
      current = false;
      if (readAloudController.getSnapshot().id === speaking.id) readAloudController.stop();
    };
  }, [speaking, target]);

  return {
    phase,
    canSendNow: phase === "listening" && speech.state.phase === "recording",
    sendNow,
  };
}
