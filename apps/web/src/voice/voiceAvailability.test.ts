import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { describe, expect, it } from "vite-plus/test";

import { composerVoiceThread, resolveThreadVoiceAvailability } from "./voiceAvailability";

const codex = ProviderInstanceId.make("codex");
const claude = ProviderInstanceId.make("claudeAgent");
const removed = ProviderInstanceId.make("removed");
const providers = [
  { instanceId: codex, supportsVoice: true },
  { instanceId: claude },
] as unknown as ReadonlyArray<ServerProvider>;

function thread(input: {
  readonly provider: ProviderInstanceId;
  readonly messages?: boolean;
  readonly session?: boolean;
}) {
  return {
    providerInstanceId: input.provider,
    latestUserMessageAt: input.messages ? "2026-09-22T00:00:00.000Z" : null,
    activeProviderThreadId: (input.session ?? input.messages) ? "provider-thread-1" : null,
  };
}

describe("resolveThreadVoiceAvailability", () => {
  it("hides voice while the thread's provider is unknown", () => {
    expect(
      resolveThreadVoiceAvailability(thread({ provider: removed, messages: true }), providers),
    ).toEqual({ kind: "unsupported" });
  });

  it("explains that a new thread needs a first message", () => {
    for (const provider of [codex, claude]) {
      expect(resolveThreadVoiceAvailability(thread({ provider }), providers)).toEqual({
        kind: "unavailable",
        reason: "Send a message before starting voice",
      });
      expect(
        resolveThreadVoiceAvailability(composerVoiceThread(null, provider), providers),
      ).toEqual({
        kind: "unavailable",
        reason: "Send a message before starting voice",
      });
    }
  });

  it("is ready once a Codex thread has run", () => {
    expect(
      resolveThreadVoiceAvailability(thread({ provider: codex, messages: true }), providers),
    ).toEqual({ kind: "ready", mode: "realtime" });
    expect(
      resolveThreadVoiceAvailability(
        thread({ provider: codex, messages: true, session: false }),
        providers,
      ),
    ).toEqual({ kind: "unavailable", reason: "Send a message before starting voice" });
    expect(
      resolveThreadVoiceAvailability(thread({ provider: codex, messages: true }), providers, false),
    ).toEqual({ kind: "unavailable", reason: "This connection cannot operate threads" });
  });

  it("offers hands-free voice to providers without realtime voice, with or without a session", () => {
    expect(
      resolveThreadVoiceAvailability(
        thread({ provider: claude, messages: true, session: false }),
        providers,
      ),
    ).toEqual({ kind: "ready", mode: "handsFree" });
  });
});
