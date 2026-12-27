import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";

/**
 * Whether a thread can hold a voice conversation. `unsupported` hides every
 * voice entry point; `unavailable` shows them disabled with `reason`. A provider
 * with a realtime voice model talks itself; any other is dictated to and read aloud.
 */
export type VoiceAvailability =
  | { readonly kind: "unsupported" }
  | { readonly kind: "unavailable"; readonly reason: string }
  | { readonly kind: "ready"; readonly mode: "realtime" | "handsFree" };

const VOICE_UNSUPPORTED: VoiceAvailability = { kind: "unsupported" };

export function resolveVoiceAvailability(input: {
  /** The provider instance that runs (or will run) the thread's turns. */
  readonly provider: Pick<ServerProvider, "supportsVoice"> | null | undefined;
  readonly hasMessages: boolean;
  readonly hasSession: boolean;
  readonly canOperateThread?: boolean;
}): VoiceAvailability {
  if (!input.provider) return VOICE_UNSUPPORTED;
  if (input.canOperateThread === false) {
    return { kind: "unavailable", reason: "This connection cannot operate threads" };
  }
  const realtime = input.provider.supportsVoice === true;
  // Realtime voice hands requests to the thread's bound provider session, which only exists
  // once a turn has been sent. Hands-free voice needs the thread itself, so it outlives the send.
  if (!input.hasMessages || (realtime && !input.hasSession)) {
    return { kind: "unavailable", reason: "Send a message before starting voice" };
  }
  return { kind: "ready", mode: realtime ? "realtime" : "handsFree" };
}

/** The thread fields voice availability reads (orchestrator V2 thread shells). */
export interface VoiceThread {
  readonly providerInstanceId: ProviderInstanceId;
  readonly latestUserMessageAt: string | null;
  readonly activeProviderThreadId: string | null;
}

/**
 * The thread voice reads in a composer. A draft has no server thread yet, so it
 * follows the composer's provider selection and waits for its first message.
 */
export function composerVoiceThread(
  serverThread: VoiceThread | null,
  selectedInstanceId: ProviderInstanceId,
): VoiceThread {
  return (
    serverThread ?? {
      providerInstanceId: selectedInstanceId,
      latestUserMessageAt: null,
      activeProviderThreadId: null,
    }
  );
}

/** Voice follows the provider instance that owns the thread. */
export function resolveThreadVoiceAvailability(
  thread: VoiceThread,
  providers: ReadonlyArray<ServerProvider>,
  canOperateThread = true,
): VoiceAvailability {
  return resolveVoiceAvailability({
    provider: providers.find((provider) => provider.instanceId === thread.providerInstanceId),
    hasMessages: thread.latestUserMessageAt !== null,
    hasSession: thread.activeProviderThreadId !== null,
    canOperateThread,
  });
}
