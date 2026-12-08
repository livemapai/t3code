import {
  createSpeechEndpoint,
  resolveHandsFreeTurn,
  type HandsFreeReply,
  type VoiceSessionTarget,
} from "@t3tools/client-runtime/voice-mode";
import type { ReadAloudSettings } from "@t3tools/contracts";
import { msg } from "gt-react";
import { useEffect, useLayoutEffect, useRef } from "react";

import { toastManager } from "../components/ui/toast";
import { useClientSettings } from "../hooks/useSettings";
import { useStableCallback } from "../hooks/useStableCallback";
import { m } from "../i18n/messages";
import { readAloudController } from "../speech/readAloud";
import type { useEnvironmentSpeechInput } from "../speech/useEnvironmentSpeechInput";
import { handsFreeVoice, useHandsFreeVoiceState, type HandsFreePhase } from "./handsFreeVoice";

/** Replies are read with the Read Aloud voice, or the system voice while Read Aloud is off. */
function voiceReadAloudSettings(settings: ReadAloudSettings): ReadAloudSettings {
  return settings.provider === "off" ? { ...settings, provider: "system" } : settings;
}

/**
 * Drives the hands-free conversation on the composer's thread: dictates until a pause, sends
 * the draft, waits for the turn to settle, then reads the reply aloud and listens again.
 * Returns the phase on this thread and a way to send before the pause is heard.
 */
export function useHandsFreeVoice(input: {
  readonly target: VoiceSessionTarget;
  readonly speech: ReturnType<typeof useEnvironmentSpeechInput>;
  /** Sends the composer's draft, which holds the dictated request. */
  readonly send: () => void;
  readonly busy: boolean;
  /** The thread's latest assistant message, with its read-aloud id. */
  readonly latestReply: HandsFreeReply | null;
}): { readonly phase: HandsFreePhase; readonly sendNow: () => void } {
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

  const latestRef = useRef({ ...input, readAloudSettings });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publishes committed props to the dictation and playback callbacks
  useLayoutEffect(() => {
    latestRef.current = { ...input, readAloudSettings };
  });

  const sendNow = useStableCallback(() => {
    if (!target || !handsFreeVoice.advance(target, "listening", { phase: "sending" })) return;
    latestRef.current.speech.submitAfterDictation(() => {
      const before = latestRef.current.latestReply?.id ?? null;
      if (handsFreeVoice.advance(target, "sending", { phase: "thinking", before }))
        latestRef.current.send();
    });
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- leaving the thread ends its conversation and releases the microphone and speaker
  useEffect(() => {
    if (!target) return;
    return () => {
      latestRef.current.speech.cancel();
      handsFreeVoice.stopFor(target);
    };
  }, [target]);

  // A start that never reached recording, such as one that opened voice setup, ends the
  // conversation instead of retrying it.
  const attemptRef = useRef<{ recorded: boolean } | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opens dictation, an external microphone session, whenever the conversation listens
  useEffect(() => {
    if (phase !== "listening") {
      attemptRef.current = null;
      return;
    }
    if (speechPhase === "error") {
      handsFreeVoice.stop();
      return;
    }
    if (speechPhase !== "idle") {
      if (speechPhase === "recording" && attemptRef.current) attemptRef.current.recorded = true;
      if (state.muted) {
        attemptRef.current = null;
        latestRef.current.speech.cancel();
      }
      return;
    }
    if (state.muted) return;
    if (attemptRef.current && !attemptRef.current.recorded) {
      handsFreeVoice.stop();
      return;
    }
    if (!latestRef.current.speech.available) {
      toastManager.add({
        type: "info",
        title: m(msg("Set up voice input to start a voice conversation.")),
      });
      handsFreeVoice.stop();
      return;
    }
    attemptRef.current = { recorded: false };
    void latestRef.current.speech.start();
  }, [phase, speechPhase, state.muted]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens to the microphone level for the pause that ends a request
  useEffect(() => {
    if (phase !== "listening" || speechPhase !== "recording") return;
    const ended = createSpeechEndpoint();
    return latestRef.current.speech.subscribeLevel((level) => {
      if (ended(level, performance.now())) sendNow();
    });
  }, [phase, speechPhase, sendNow]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- an empty transcript sends nothing, so the conversation listens again
  useEffect(() => {
    if (target && phase === "sending" && speechPhase === "idle")
      handsFreeVoice.advance(target, "sending", { phase: "listening" });
  }, [phase, speechPhase, target]);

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
      .then(() => {
        if (!current) return;
        const result = readAloudController.getSnapshot();
        if (result.id === speaking.id && result.status === "error")
          toastManager.add({
            type: "error",
            title: m(msg("Could not read the reply aloud")),
            description: result.error,
          });
        handsFreeVoice.advance(target, "speaking", { phase: "listening" });
      });
    return () => {
      current = false;
      if (readAloudController.getSnapshot().id === speaking.id) readAloudController.stop();
    };
  }, [speaking, target]);

  return { phase, sendNow };
}
