import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { AudioLinesIcon, MicOffIcon, SquareIcon } from "lucide-react";

import { useShownThreadRouteTarget } from "../../hooks/useShownThreadRouteTarget";
import { useThreadShell } from "../../state/entities";
import { buildThreadRouteParams } from "../../threadRoutes";
import { stopVoice, toggleVoiceMuted, useVoiceConversation } from "../../voice/voiceMode";
import { Button } from "../ui/button";

/**
 * While a voice conversation's thread is off screen, shows which thread it is on, with a way
 * back and its mute and stop controls. On its thread, the composer's strip does this instead.
 */
export function GlobalVoiceConversationIndicator({ hidden = false }: { hidden?: boolean }) {
  const gt = useGT();
  const navigate = useNavigate();
  const conversation = useVoiceConversation();
  const { shownTarget, modalOpen } = useShownThreadRouteTarget();
  const threadRef = conversation
    ? scopeThreadRef(
        EnvironmentId.make(conversation.target.environmentId),
        ThreadId.make(conversation.target.threadId),
      )
    : null;
  const thread = useThreadShell(threadRef);
  if (hidden || !conversation || !threadRef) return null;
  const onScreen =
    !modalOpen &&
    shownTarget?.kind === "server" &&
    scopedThreadKey(shownTarget.threadRef) === scopedThreadKey(threadRef);
  if (onScreen) return null;

  const status = conversation.muted
    ? gt`Muted`
    : {
        connecting: gt`Connecting…`,
        listening: gt`Listening`,
        sending: gt`Sending…`,
        working: gt`Working…`,
        speaking: gt`Speaking`,
      }[conversation.status];
  return (
    <div className="pointer-events-none fixed inset-x-0 top-3 z-100 flex justify-center px-4">
      <div
        data-voice-conversation-indicator=""
        className="pointer-events-auto flex max-w-full items-center gap-1 rounded-full bg-popover p-0.5 shadow-lg/5 [-webkit-app-region:no-drag]"
      >
        <Button
          type="button"
          size="sm-pill"
          variant="ghost"
          onClick={() =>
            void navigate({
              to: "/$environmentId/$threadId",
              params: buildThreadRouteParams(threadRef),
            })
          }
          className="min-w-0 shrink"
        >
          {conversation.muted ? <MicOffIcon aria-hidden /> : <AudioLinesIcon aria-hidden />}
          <span className="truncate">{thread?.title ?? gt`Untitled thread`}</span>
          <span className="shrink-0 text-muted-foreground">{status}</span>
        </Button>
        <Button type="button" size="sm-pill" variant="ghost" onClick={toggleVoiceMuted}>
          {conversation.muted ? gt`Unmute` : gt`Mute`}
        </Button>
        <Button type="button" size="sm-pill" variant="ghost" onClick={stopVoice}>
          <SquareIcon aria-hidden />
          {gt`Stop`}
        </Button>
      </div>
    </div>
  );
}
