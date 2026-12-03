import { msg } from "gt-react-native";
import { m } from "../../i18n/messages";
import type { EnvironmentRegistry } from "@t3tools/client-runtime/connection";
import {
  VoiceModeController,
  makeVoiceSessionOpener,
  makeVoiceSessionValidator,
  type VoiceModePhase,
  type VoicePeerConnection,
} from "@t3tools/client-runtime/voice-mode";
import * as Effect from "effect/Effect";
import { AtomRegistry } from "effect/reactivity";
import { requireOptionalNativeModule } from "expo";
import { Alert, AppState, NativeModules, Platform } from "react-native";
import type * as WebRTC from "react-native-webrtc";

import { connectionAtomRuntime } from "../../connection/runtime";
import { appAtomRegistry } from "../../state/atom-registry";
import { setVoiceAudioActive } from "./voiceAudio";
import { observeVoiceLiveActivity } from "./voiceLiveActivity";

/**
 * False on binaries built before react-native-webrtc was added. Importing the
 * package there throws, so it only loads once a conversation starts.
 */
export const voiceModeSupported: boolean = NativeModules.WebRTCModule != null;

let webrtc: typeof WebRTC | null = null;
function loadWebRTC(): typeof WebRTC {
  webrtc ??= require("react-native-webrtc") as typeof WebRTC;
  return webrtc;
}

/** Runs the voice stream on the connection runtime, holding it for the conversation's lifetime. */
function runOnConnectionRuntime(
  effect: Effect.Effect<void, never, EnvironmentRegistry.EnvironmentRegistry>,
) {
  return Effect.runFork(
    Effect.gen(function* () {
      yield* AtomRegistry.mount(appAtomRegistry, connectionAtomRuntime);
      const context = yield* AtomRegistry.getResult(appAtomRegistry, connectionAtomRuntime);
      yield* Effect.provideContext(effect, context);
    }).pipe(Effect.scoped, Effect.orDie),
  );
}

/**
 * react-native-webrtc's published declarations drop its EventTarget base
 * (`lib/typescript` omits the vendored event-target-shim types), so the class
 * types without `addEventListener`. The runtime class extends the shim and
 * supports it, which is all the controller uses.
 */
function createPeerConnection(): VoicePeerConnection {
  return new (loadWebRTC().RTCPeerConnection)() as unknown as VoicePeerConnection;
}

const androidCallService =
  Platform.OS === "android"
    ? requireOptionalNativeModule<{
        start: (title: string, notificationText: string) => Promise<void>;
        stop: () => Promise<void>;
      }>("T3VoiceConversation")
    : null;

export const voiceMode = new VoiceModeController({
  resolveMessage: m,
  validateTarget: makeVoiceSessionValidator(runOnConnectionRuntime, m),
  ...(androidCallService && {
    prepareBackgroundAudio: () =>
      androidCallService.start(m(msg("Voice")), m(msg("Return to chat"))),
  }),
  createPeerConnection,
  getMicrophone: () => loadWebRTC().mediaDevices.getUserMedia({ audio: true }),
  // Native WebRTC plays remote audio tracks through its own audio device; there is nothing to attach.
  playRemoteAudio: () => () => undefined,
  openSession: makeVoiceSessionOpener(runOnConnectionRuntime, m),
});

void observeVoiceLiveActivity(voiceMode);

let previousPhase: VoiceModePhase = "idle";
let routedAudio = false;

voiceMode.subscribe(({ phase }) => {
  if (phase === previousPhase) return;
  previousPhase = phase;
  if (phase === "active" && !routedAudio) {
    routedAudio = true;
    // WebRTC resets iOS routing when its audio unit starts, so route after activation.
    setVoiceAudioActive(true, (error) => {
      voiceMode.stop();
      if (error !== undefined)
        Alert.alert(
          m(msg("Voice audio failed")),
          error instanceof Error ? error.message : m(msg("Could not activate audio.")),
        );
    }).catch(() => undefined);
  }
  if (phase === "idle") {
    void androidCallService?.stop().catch(() => undefined);
    if (routedAudio) {
      routedAudio = false;
      setVoiceAudioActive(false).catch(() => undefined);
    }
  }
});

// Permission and foreground-service setup must finish while the app is visible.
// Older Android binaries keep their foreground-only behavior until updated.
AppState.addEventListener("change", (state) => {
  if (state !== "background") return;
  if (
    voiceMode.getState().phase === "connecting" ||
    (Platform.OS === "android" && !androidCallService)
  ) {
    voiceMode.stop();
  }
});
