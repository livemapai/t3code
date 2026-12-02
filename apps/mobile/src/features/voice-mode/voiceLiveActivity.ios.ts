import type { VoiceModeController, VoiceModeState } from "@t3tools/client-runtime/voice-mode";
import Constants from "expo-constants";
import type { LiveActivity } from "expo-widgets";
import { msg } from "gt-react-native";

import { m } from "../../i18n/messages";
import type { VoiceConversationProps } from "../../widgets/VoiceConversation";

export async function observeVoiceLiveActivity(
  voice: Pick<VoiceModeController, "subscribe" | "getState">,
): Promise<void> {
  if (Constants.expoConfig?.extra?.iosPersonalTeamBuild === true) return;
  // Some binaries have no widget extension. Its availability must not affect audio.
  await import("../../widgets/VoiceConversation")
    .then(({ default: factory }) => {
      factory.dismissEnded();
      for (const previous of factory.getInstances()) {
        void previous.end("immediate").catch(() => undefined);
      }

      let activity: LiveActivity<VoiceConversationProps> | null = null;
      let lastMuted: boolean | null = null;
      let pending = Promise.resolve();
      const sync = (state: VoiceModeState) => {
        const muted = state.phase === "active" ? state.muted : null;
        if (muted === lastMuted) return;
        const wasActive = lastMuted !== null;
        lastMuted = muted;
        if (muted === null) {
          void activity?.end("immediate").catch(() => undefined);
          activity = null;
          return;
        }
        const props = {
          muted,
          title: m(msg("Voice")),
          status: muted ? m(msg("Muted")) : m(msg("Listening")),
        };
        if (!wasActive) {
          try {
            activity = factory.start(props);
          } catch {
            // ActivityKit can be disabled by the user. Retry on the next call.
          }
        } else if (activity) {
          const current = activity;
          pending = pending
            .then(() => (current === activity ? current.update(props) : undefined))
            .catch(() => undefined);
        }
      };
      voice.subscribe(sync);
      sync(voice.getState());
    })
    .catch(() => undefined);
}
