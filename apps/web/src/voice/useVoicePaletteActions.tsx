import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ServerProvider } from "@t3tools/contracts/server";
import { useGT } from "gt-react";
import { AudioLinesIcon, MicIcon, MicOffIcon } from "lucide-react";
import { ITEM_ICON_CLASS, type CommandPaletteActionItem } from "../components/CommandPalette.logic";
import { useEnvironmentScope } from "../state/session";
import { resolveThreadVoiceAvailability, type VoiceThread } from "./voiceAvailability";
import {
  isVoiceActiveFor,
  stopVoice,
  toggleThreadVoice,
  toggleVoiceMuted,
  useAnyVoiceState,
} from "./voiceMode";

export function useVoicePaletteActions(
  activeThread:
    | (VoiceThread & { readonly environmentId: EnvironmentId; readonly id: ThreadId })
    | null,
  providers: ReadonlyArray<ServerProvider>,
): CommandPaletteActionItem[] {
  const gt = useGT();
  const voiceState = useAnyVoiceState();
  const actionItems: CommandPaletteActionItem[] = [];
  const canStartVoice = useEnvironmentScope(
    activeThread?.environmentId ?? null,
    AuthOrchestrationOperateScope,
  );
  const voiceEngaged = voiceState.engaged;
  const voiceTarget = activeThread
    ? scopeThreadRef(activeThread.environmentId, activeThread.id)
    : null;
  const voiceOnActiveThread = voiceTarget !== null && isVoiceActiveFor(voiceTarget);
  if (activeThread !== null && voiceTarget !== null && !voiceOnActiveThread) {
    const voiceAvailability = resolveThreadVoiceAvailability(
      activeThread,
      providers,
      canStartVoice,
    );
    if (voiceAvailability.kind !== "unsupported") {
      actionItems.push({
        kind: "action",
        value: "action:voice-start",
        searchTerms: ["voice", "talk", "speak", "conversation", "microphone", "realtime"],
        title: gt`Start voice conversation`,
        description:
          voiceAvailability.kind === "unavailable" ? voiceAvailability.reason : undefined,
        disabled: voiceAvailability.kind === "unavailable",
        icon: <AudioLinesIcon className={ITEM_ICON_CLASS} />,
        shortcutCommand: "voice.toggle",
        run: async () => {
          toggleThreadVoice(voiceTarget, voiceAvailability);
        },
      });
    }
  }
  // Stop and mute act on the one conversation, wherever it runs.
  if (voiceEngaged) {
    actionItems.push(
      {
        kind: "action",
        value: "action:voice-stop",
        searchTerms: ["voice", "stop", "end", "conversation", "hang up"],
        title: gt`Stop voice conversation`,
        icon: <AudioLinesIcon className={ITEM_ICON_CLASS} />,
        // F8 toggles the current thread, so it only stops a conversation held here.
        ...(voiceOnActiveThread ? { shortcutCommand: "voice.toggle" as const } : {}),
        run: async () => {
          stopVoice();
        },
      },
      {
        kind: "action",
        value: "action:voice-mute",
        searchTerms: ["voice", "mute", "unmute", "microphone"],
        title: voiceState.muted ? gt`Unmute voice` : gt`Mute voice`,
        icon: voiceState.muted ? (
          <MicIcon className={ITEM_ICON_CLASS} />
        ) : (
          <MicOffIcon className={ITEM_ICON_CLASS} />
        ),
        shortcutCommand: "voice.toggleMute",
        run: async () => {
          toggleVoiceMuted();
        },
      },
    );
  }
  return actionItems;
}
