import { assert, describe, it } from "@effect/vitest";
import { MessageId, ProviderSessionId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { CodexSettings } from "@t3tools/contracts/settings";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import type * as ProviderContinuationRequests from "@t3tools/provider-core/server/ProviderContinuationRequests";
import * as AdapterHarness from "@t3tools/provider-testing/adapterHarness";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as ProviderReplayHarness from "../../../testkit/ProviderReplayHarness.ts";
import { ServerConfig } from "../../config.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as CodexSampleUsage from "../../usage/CodexSampleUsage.ts";
import * as CodexAdapter from "./CodexAdapter.ts";
import { CODEX_DEFAULT_INSTANCE_ID } from "./CodexAdapterSupport.ts";
import {
  codexRpcError,
  makeFakeCodexClient,
  type FakeCodexClientOptions,
} from "./CodexFakeClient.ts";

const layerVoiceTest = Layer.merge(AdapterHarness.testLayer(), ServerSettings.layerTest());
const DEFAULT_CODEX_SETTINGS = Schema.decodeSync(CodexSettings)({});
const nativeThreadId = "fake-codex-thread-1";
const childThreadId = "voice-child-thread";
const delegation = (input: string) =>
  `<realtime_delegation>\n  <input>${input}</input>\n</realtime_delegation>`;

const openVoiceHarness = Effect.fn("CodexAdapterVoice.test.openVoiceHarness")(function* (
  scenario: string,
  client: FakeCodexClientOptions = {},
) {
  const { client: fakeClient, controller } = yield* makeFakeCodexClient(client);
  const continuations =
    yield* Queue.unbounded<ProviderContinuationRequests.ProviderContinuationRequest>();
  const requests = yield* Queue.unbounded<string>();
  const serverConfig = yield* ProviderReplayHarness.makeReplayServerConfig(scenario).pipe(
    Effect.orDie,
  );
  const observedClient: typeof fakeClient = {
    ...fakeClient,
    raw: {
      ...fakeClient.raw,
      request: (method, params) =>
        fakeClient.raw.request(method, params).pipe(Effect.ensuring(Queue.offer(requests, method))),
    },
    request: ((method, payload) =>
      fakeClient
        .request(method, payload)
        .pipe(Effect.ensuring(Queue.offer(requests, method)))) as typeof fakeClient.request,
  };
  const adapter = yield* CodexAdapter.makeCodexAdapter({
    instanceId: CODEX_DEFAULT_INSTANCE_ID,
    settings: DEFAULT_CODEX_SETTINGS,
    environment: {},
    clientFactory: { open: () => Effect.succeed(observedClient) },
    digest: yield* Digest.Digest,
    fileSystem: yield* FileSystem.FileSystem,
    idAllocator: yield* IdAllocator.IdAllocatorV2,
    serverConfig,
    sampleUsage: yield* CodexSampleUsage.CodexSampleUsage.pipe(
      Effect.provide(CodexSampleUsage.layer),
      Effect.provideService(ServerConfig, serverConfig),
    ),
    continuationRequests: {
      offer: (request) => Queue.offer(continuations, request).pipe(Effect.asVoid),
    },
  });
  const harness = yield* AdapterHarness.open(adapter, {
    threadId: ThreadId.make(`thread-${scenario}`),
    providerSessionId: ProviderSessionId.make(`provider-session-${scenario}`),
    modelSelection: { instanceId: CODEX_DEFAULT_INSTANCE_ID, model: "gpt-5.4" },
    runtimePolicy: { runtimeMode: "full-access", interactionMode: "default", cwd: "/workspace" },
    promptSuggestions: Effect.succeed(false),
    backgroundCompaction: Effect.succeed(false),
  });
  const thread = yield* harness.ensureThread();
  const awaitRequest = (method: string): Effect.Effect<void> =>
    Queue.take(requests).pipe(
      Effect.flatMap((next) => (next === method ? Effect.void : awaitRequest(method))),
    );
  const voice = () =>
    harness.session.startVoiceSession!({
      providerThread: thread.currentProviderThread(),
      offerSdp: "v=offer\r\n",
    });
  /** Starts a voice conversation and waits until Codex acknowledged it. */
  const startVoice = voice().pipe(
    Stream.runDrain,
    Effect.forkScoped({ startImmediately: true }),
    Effect.tap(() => awaitRequest("thread/realtime/start")),
  );
  /** Codex, not T3, starts this turn for a spoken request; T3 then interrupts it. */
  const startNativeVoiceTurn = Effect.fnUntraced(function* (turnId: string, request: string) {
    yield* controller.emitTurnStarted({ threadId: nativeThreadId, turnId });
    yield* controller.emitItem({
      phase: "started",
      threadId: nativeThreadId,
      turnId,
      item: {
        type: "userMessage",
        id: `user-${turnId}`,
        content: [{ type: "text", text: delegation(request), text_elements: [] }],
      },
    });
    yield* awaitRequest("turn/interrupt");
  });
  const emitAnswer = (threadId: string, turnId: string, text: string) =>
    controller.emitItem({
      phase: "completed",
      threadId,
      turnId,
      item: { type: "agentMessage", id: `answer-${turnId}`, text, phase: "final_answer" },
    });
  /** The interrupt lost the race: Codex finished the work, a command and a subagent included. */
  const emitFinishedVoiceTurn = Effect.fnUntraced(function* (turnId: string) {
    yield* controller.emitItem({
      phase: "completed",
      threadId: nativeThreadId,
      turnId,
      item: {
        type: "collabAgentToolCall",
        id: "voice-child-spawn",
        tool: "spawnAgent",
        status: "completed",
        senderThreadId: nativeThreadId,
        receiverThreadIds: [childThreadId],
        prompt: "Report the child result.",
        model: "gpt-5.4",
        reasoningEffort: "low",
        agentsStates: { [childThreadId]: { status: "running", message: null } },
      },
    });
    yield* controller.emitTurnStarted({ threadId: childThreadId, turnId: "voice-child-turn" });
    yield* emitAnswer(childThreadId, "voice-child-turn", "VOICE_CHILD_DONE");
    yield* controller.completeTurn({ threadId: childThreadId, turnId: "voice-child-turn" });
    yield* controller.emitCommand({
      threadId: nativeThreadId,
      turnId,
      id: "voice-command",
      command: "pwd",
      status: "completed",
      aggregatedOutput: "/workspace\n",
    });
    yield* emitAnswer(nativeThreadId, turnId, "All green.");
  });
  return {
    harness,
    thread,
    controller,
    continuations,
    awaitRequest,
    voice,
    startVoice,
    startNativeVoiceTurn,
    emitFinishedVoiceTurn,
  };
});

describe("CodexAdapter voice", () => {
  it.effect.each(["request", "realtime"] as const)(
    "only displays intentional voice errors from a %s failure",
    (failure) =>
      Effect.gen(function* () {
        const detail =
          failure === "request" ? "private protocol payload" : "Voice service is unavailable";
        const { voice, controller } = yield* openVoiceHarness(`voice-error-${failure}`, {
          onRequest: (method, _params, ctrl, fallback) =>
            method !== "thread/realtime/start"
              ? fallback()
              : failure === "request"
                ? Effect.fail(codexRpcError(method, -32603, detail))
                : ctrl
                    .emitNotification("thread/realtime/error", {
                      threadId: nativeThreadId,
                      message: detail,
                    })
                    .pipe(Effect.as({})),
        });
        const error = yield* voice().pipe(Stream.runDrain, Effect.flip);
        assert.equal(error._tag, "ProviderAdapterProtocolError");
        if (error._tag === "ProviderAdapterProtocolError") {
          assert.equal(error.detail, failure === "request" ? "Voice conversation failed." : detail);
        }
        assert.deepEqual(
          controller.requests().find((request) => request.method === "thread/realtime/start")
            ?.params,
          {
            threadId: nativeThreadId,
            outputModality: "audio",
            transport: { type: "webrtc", sdp: "v=offer\r\n" },
            version: "v3",
            clientManagedHandoffs: true,
            includeStartupContext: false,
          },
        );
      }).pipe(Effect.scoped, Effect.provide(layerVoiceTest)),
  );

  it.effect("adopts a completed voice handoff without running its work again", () =>
    Effect.gen(function* () {
      const {
        harness,
        thread,
        controller,
        continuations,
        awaitRequest,
        startVoice,
        startNativeVoiceTurn,
        emitFinishedVoiceTurn,
      } = yield* openVoiceHarness("voice-adopt");
      yield* startVoice;
      yield* startNativeVoiceTurn("voice-raced", "already done");
      yield* emitFinishedVoiceTurn("voice-raced");
      yield* controller.completeTurn({ threadId: nativeThreadId, turnId: "voice-raced" });
      yield* awaitRequest("thread/realtime/appendSpeech");
      assert.deepEqual(
        controller.requests().find((request) => request.method === "thread/realtime/appendSpeech")
          ?.params,
        { threadId: nativeThreadId, text: "All green." },
      );

      const completed = yield* Queue.take(continuations);
      assert.equal(completed.detail, "already done");
      assert.equal(completed.delivery, "adapter_buffered");
      assert.equal(completed.origin, "voice");
      const { turn, terminal } = yield* thread.turn(completed.detail!, {
        messageId: completed.messageId!,
      });
      assert.equal(terminal.status, "completed");
      assert.isFalse(controller.requests().some((request) => request.method === "turn/start"));

      const answer = harness
        .eventsOf("message.updated")
        .find((event) => event.message.text === "All green.");
      assert.equal(answer?.message.runId, turn.runId);
      assert.isTrue(
        harness
          .eventsOf("turn_item.updated")
          .some(
            ({ turnItem }) =>
              turnItem.type === "command_execution" && turnItem.status === "completed",
          ),
      );
      const child = harness.subagents().at(-1);
      assert.equal(child?.status, "completed");
      assert.equal(child?.result, "VOICE_CHILD_DONE");
      assert.isFalse(yield* harness.session.hasPendingBackgroundWork!);

      const duplicate = yield* thread
        .startTurn(completed.detail!, { messageId: completed.messageId! })
        .pipe(Effect.flip);
      assert.include(String(duplicate.cause), "The work was not run again.");
    }).pipe(Effect.scoped, Effect.provide(layerVoiceTest)),
  );

  it.effect.each(["interrupted", "failed"] as const)(
    "resubmits a voice request whose native turn was %s",
    (status) =>
      Effect.gen(function* () {
        const { thread, controller, continuations, startVoice, startNativeVoiceTurn } =
          yield* openVoiceHarness(`voice-resubmit-${status}`);
        yield* startVoice;
        yield* startNativeVoiceTurn("voice-stopped", "run the tests");
        yield* controller.completeTurn({
          threadId: nativeThreadId,
          turnId: "voice-stopped",
          status,
        });
        const request = yield* Queue.take(continuations);
        assert.equal(request.origin, "voice");
        assert.equal(request.delivery, "message_text");
        assert.equal(request.detail, "run the tests");
        assert.equal(request.providerThreadId, thread.currentProviderThread().id);
      }).pipe(Effect.scoped, Effect.provide(layerVoiceTest)),
  );

  it.effect("adopts a voice handoff that completes after the call closed", () =>
    Effect.gen(function* () {
      const {
        harness,
        thread,
        controller,
        continuations,
        startVoice,
        startNativeVoiceTurn,
        emitFinishedVoiceTurn,
      } = yield* openVoiceHarness("voice-completes-after-close");
      const call = yield* startVoice;
      yield* startNativeVoiceTurn("voice-raced", "already done");
      yield* emitFinishedVoiceTurn("voice-raced");
      yield* controller.emitNotification("thread/realtime/closed", { threadId: nativeThreadId });
      assert.isTrue(Exit.isSuccess(yield* Fiber.await(call)));
      yield* controller.completeTurn({ threadId: nativeThreadId, turnId: "voice-raced" });

      const completed = yield* Queue.take(continuations);
      const { terminal } = yield* thread.turn(completed.detail!, {
        messageId: completed.messageId!,
      });
      assert.equal(terminal.status, "completed");
      assert.isTrue(
        harness.eventsOf("message.updated").some((event) => event.message.text === "All green."),
      );
    }).pipe(Effect.scoped, Effect.provide(layerVoiceTest)),
  );

  it.effect("records speech during a running turn as the user's steer", () =>
    Effect.gen(function* () {
      const { harness, thread, continuations, startVoice } = yield* openVoiceHarness(
        "voice-active-steer",
        {
          onTurnStart: Effect.fnUntraced(function* ({ threadId, turnId, controller }) {
            yield* controller.emitItem({
              phase: "started",
              threadId,
              turnId,
              item: {
                type: "userMessage",
                id: "user-active",
                content: [
                  { type: "text", text: delegation("also check types"), text_elements: [] },
                ],
              },
            });
            yield* controller.completeTurn({ threadId, turnId });
          }),
        },
      );
      yield* startVoice;
      const { turn } = yield* thread.turn("work");
      const spoken = harness
        .eventsOf("message.updated")
        .find((event) => event.message.text === "also check types");
      assert.equal(spoken?.message.runId, turn.runId);
      assert.equal(spoken?.message.createdBy, "user");
      assert.equal(yield* Queue.size(continuations), 0);
    }).pipe(Effect.scoped, Effect.provide(layerVoiceTest)),
  );

  it.effect("refuses to rerun a completed voice turn whose history is gone", () =>
    Effect.gen(function* () {
      const { thread, controller } = yield* openVoiceHarness("voice-missing-history");
      const missing = yield* thread
        .startTurn("already done", {
          messageId: MessageId.make(`voice-completed:${nativeThreadId}:voice-raced`),
          creationSource: "provider",
        })
        .pipe(Effect.flip);
      assert.include(String(missing.cause), "work was not run again");
      assert.isFalse(controller.requests().some((request) => request.method === "turn/start"));
    }).pipe(Effect.scoped, Effect.provide(layerVoiceTest)),
  );
});
