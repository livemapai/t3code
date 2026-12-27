import { getLocale, getMessages, type M, mSource, msg, onLocaleChange } from "gt-react";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  VoiceModeController,
  describeVoiceEnd,
  makeVoiceSessionOpener,
  makeVoiceSessionValidator,
  type VoiceMediaStream,
  type VoiceModePhase,
  type VoiceModePlatform,
  type VoiceModeState,
  type VoicePeerConnection,
  type VoiceSessionTarget,
} from "@t3tools/client-runtime/voice-mode";
import * as Effect from "effect/Effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { useSyncExternalStore } from "react";

import { stackedThreadToast, toastManager } from "../components/ui/toast";
import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { isDictationActive } from "../speech/voiceInputSession";
import {
  handsFreeVoice,
  useHandsFreeVoiceActiveFor,
  useHandsFreeVoiceState,
} from "./handsFreeVoice";
import type { VoiceAvailability } from "./voiceAvailability";

function getMicrophone(): Promise<MediaStream> {
  const mediaDevices = typeof navigator === "undefined" ? undefined : navigator.mediaDevices;
  // Browsers only expose the microphone API on secure origins, so a remote
  // environment opened over plain HTTP has no `mediaDevices` at all.
  if (!mediaDevices?.getUserMedia) {
    return Promise.reject(
      new Error("Voice needs microphone access, which requires HTTPS when connecting remotely."),
    );
  }
  return mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  });
}

function playRemoteAudio(stream: VoiceMediaStream): () => void {
  const audio = new Audio();
  audio.autoplay = true;
  audio.srcObject = stream as MediaStream;
  void audio.play().catch(() => undefined);
  return () => {
    audio.pause();
    audio.srcObject = null;
  };
}

// The voice stream runs on the connection runtime, which owns the environment
// registry. Mounting keeps that runtime alive for the conversation.
const runOnConnectionRuntime = (
  effect: Effect.Effect<
    void,
    never,
    import("@t3tools/client-runtime/connection").EnvironmentRegistry.EnvironmentRegistry
  >,
) =>
  Effect.runFork(
    Effect.scoped(
      AtomRegistry.mount(appAtomRegistry, connectionAtomRuntime).pipe(
        Effect.andThen(AtomRegistry.getResult(appAtomRegistry, connectionAtomRuntime)),
        Effect.flatMap((context) => Effect.provideContext(effect, context)),
      ),
    ).pipe(Effect.orDie),
  );

// Voice errors are resolved synchronously, so the active locale's messages are kept here once loaded.
let loadedMessages: M = mSource;
const refreshMessages = async () => {
  const locale = getLocale();
  const next = await getMessages();
  if (locale === getLocale()) loadedMessages = next;
};
void refreshMessages();
onLocaleChange(() => void refreshMessages());
const m = ((message, values) => loadedMessages(message, values)) as M;

const openSession = makeVoiceSessionOpener(runOnConnectionRuntime, m);

const platform: VoiceModePlatform = {
  resolveMessage: m,
  // The DOM's overloaded addEventListener does not fit the structural `never`
  // listener in VoicePeerConnection, though the runtime shape matches.
  createPeerConnection: () => new RTCPeerConnection() as unknown as VoicePeerConnection,
  validateTarget: makeVoiceSessionValidator(runOnConnectionRuntime, m),
  getMicrophone,
  playRemoteAudio,
  openSession,
};

/** The app's single voice conversation. The microphone is exclusive, so there is one per client. */
export const voiceMode = new VoiceModeController(platform);

export function isVoiceTargetFor(
  state: VoiceModeState,
  target: VoiceSessionTarget | null,
): boolean {
  return (
    target !== null &&
    state.target !== null &&
    state.target.environmentId === target.environmentId &&
    state.target.threadId === target.threadId
  );
}

export function useVoiceModeState(): VoiceModeState {
  return useSyncExternalStore(voiceMode.subscribe, voiceMode.getState, voiceMode.getState);
}

/** The conversation phase on `target`; "idle" while voice is off or on another thread. */
export function useVoicePhaseFor(target: VoiceSessionTarget | null): VoiceModePhase {
  const getPhase = () => {
    const state = voiceMode.getState();
    return isVoiceTargetFor(state, target) ? state.phase : "idle";
  };
  return useSyncExternalStore(voiceMode.subscribe, getPhase, getPhase);
}

/**
 * Starts or stops voice on `target`. An unavailable thread explains why
 * instead of failing on the server.
 */
export function toggleThreadVoice(target: VoiceSessionTarget, availability: VoiceAvailability) {
  if (isVoiceActiveFor(target)) {
    stopVoice();
    return;
  }
  if (availability.kind === "unsupported") return;
  if (availability.kind === "unavailable") {
    toastManager.add({ type: "info", title: availability.reason });
    return;
  }
  if (isDictationActive()) {
    toastManager.add({ type: "info", title: m(msg("Another voice recording is already active.")) });
    return;
  }
  // The microphone is exclusive, so one conversation replaces the other.
  stopVoice();
  if (availability.mode === "handsFree") handsFreeVoice.start(target);
  else void voiceMode.start(target);
}

/** Whether either kind of voice conversation is on `target`. */
export function isVoiceActiveFor(target: VoiceSessionTarget): boolean {
  return voiceMode.isActiveFor(target) || handsFreeVoice.isActiveFor(target);
}

export function isAnyVoiceActive(): boolean {
  return voiceMode.getState().phase !== "idle" || handsFreeVoice.getState().phase !== "idle";
}

export function stopVoice(): void {
  voiceMode.stop();
  handsFreeVoice.stop();
}

export function toggleVoiceMuted(): void {
  if (voiceMode.getState().phase !== "idle") voiceMode.toggleMuted();
  else if (handsFreeVoice.getState().phase !== "idle") handsFreeVoice.toggleMuted();
}

export type VoiceConversationStatus =
  | "connecting"
  | "listening"
  | "sending"
  | "working"
  | "speaking";

export interface VoiceConversation {
  readonly target: VoiceSessionTarget;
  readonly status: VoiceConversationStatus;
  readonly muted: boolean;
}

/** The conversation running anywhere, of either kind, for showing where it is. */
export function useVoiceConversation(): VoiceConversation | null {
  const realtime = useVoiceModeState();
  const handsFree = useHandsFreeVoiceState();
  if (realtime.phase !== "idle" && realtime.target !== null) {
    return {
      target: realtime.target,
      status: realtime.phase === "connecting" ? "connecting" : "listening",
      muted: realtime.muted,
    };
  }
  if (handsFree.phase === "idle" || handsFree.target === null) return null;
  return {
    target: handsFree.target,
    status: handsFree.phase === "thinking" ? "working" : handsFree.phase,
    muted: handsFree.muted,
  };
}

/** Whether a conversation of either kind is on `target`; re-renders only when that changes. */
export function useVoiceConversationOn(target: VoiceSessionTarget): boolean {
  const getRealtime = () => voiceMode.isActiveFor(target);
  const realtime = useSyncExternalStore(voiceMode.subscribe, getRealtime, getRealtime);
  return useHandsFreeVoiceActiveFor(target) || realtime;
}

/** Whether a conversation runs anywhere, and whether it is muted, for app-wide controls. */
export function useAnyVoiceState(): { readonly engaged: boolean; readonly muted: boolean } {
  const realtime = useVoiceModeState();
  const handsFree = useHandsFreeVoiceState();
  if (realtime.phase !== "idle") return { engaged: true, muted: realtime.muted };
  return { engaged: handsFree.phase !== "idle", muted: handsFree.muted };
}

// Errors and provider-side ends surface once as a toast on the conversation's
// thread. A user stop leaves neither set, so it stays silent.
let lastPhase: VoiceModePhase = "idle";
voiceMode.subscribe((state) => {
  const previousPhase = lastPhase;
  lastPhase = state.phase;
  if (state.phase !== "idle" || state.target === null) return;
  if (state.error === null && state.endedReason === null) return;
  const threadRef = scopeThreadRef(
    EnvironmentId.make(state.target.environmentId),
    ThreadId.make(state.target.threadId),
  );
  if (state.error !== null) {
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title:
          previousPhase === "active"
            ? m(msg("Voice conversation ended"))
            : m(msg("Couldn't start voice")),
        description: state.error,
        data: { threadRef },
      }),
    );
  } else if (state.endedReason !== null) {
    toastManager.add({
      type: "info",
      title: describeVoiceEnd(state.endedReason, m),
      data: { threadRef },
    });
  }
  voiceMode.dismiss();
});
