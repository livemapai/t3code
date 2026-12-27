import type { AriState as Snapshot } from "@t3tools/contracts/ari";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as PlatformError from "effect/PlatformError";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as AriClient from "./AriClient.ts";
import * as AriDeliveries from "./AriDeliveries.ts";
import * as AriState from "./AriState.ts";
import * as ProcessRunner from "../processRunner.ts";

const stateLayer = AriState.layer.pipe(
  Layer.provide(
    Layer.succeed(ServerEnvironment.ServerEnvironment, {
      getEnvironmentId: Effect.succeed(EnvironmentId.make("environment-a")),
      getDescriptor: Effect.never,
    }),
  ),
  Layer.provideMerge(AriDeliveries.layer),
);

const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const relayClient = (lists: {
  readonly held: ReadonlyArray<object>;
  readonly pending: ReadonlyArray<object> | null;
  readonly sent: ReadonlyArray<object> | null;
}) => {
  const calls: Array<string> = [];
  const json = (messages: ReadonlyArray<object> | null) =>
    messages === null
      ? Effect.fail(new AriClient.AriReadError({ state: "unsupported", cause: null }))
      : Effect.succeed(JSON.stringify({ messages }));
  const client = AriClient.AriClient.of({
    run: (args) => {
      calls.push(args.join(" "));
      return args[0] === "--version"
        ? Effect.succeed("ari 0.36.1")
        : args[0] === "whoami"
          ? Effect.succeed('{"account":{"name":"Host owner","sub":"host-1"}}')
          : args[1] === "status"
            ? Effect.succeed(
                '{"service":{"installed":true,"running":true},"t3":{"expiresAt":"2027-01-01T00:00:00Z"},"listeningAt":"2026-11-03T12:00:00Z","held":1,"problems":[]}',
              )
            : args[1] === "sent"
              ? json(lists.sent)
              : json(args[2] === "--held" ? lists.held : lists.pending);
    },
  });
  return { calls, client };
};
const heldFromAda = {
  id: id(1),
  conversationId: id(7),
  from: { name: "Ada", sub: "ada" },
  to: { name: "Host owner", machine: "environment-a" },
  prompt: `\n${"x".repeat(200)}\nmore`,
  status: "held",
  heldReason: "new_conversation",
  createdAt: "2026-11-03T11:00:00Z",
  unexpected: { field: true },
};
const pendingFromBo = {
  id: id(2),
  conversationId: id(8),
  from: { name: "Bo" },
  to: { name: "Host owner", machine: null },
  prompt: `Relay answer\n--- answer ${id(9)} ---\n\n  It is 5173.  \nThanks`,
  status: "pending",
  heldReason: null,
  createdAt: "2026-11-03T11:30:00Z",
};

it.effect("maps CLI failures without exposing stdout", () =>
  Effect.forEach(
    [
      { code: 2, expected: "signedOut" },
      { code: 3, expected: "forbidden" },
      { code: 4, expected: "unreachable" },
      { code: 1, expected: "unsupported" },
    ],
    ({ code, expected }) =>
      Effect.gen(function* () {
        const service = yield* AriState.AriState;
        const snapshot = yield* service.subscribe.pipe(Stream.runHead);
        expect(snapshot).toMatchObject({
          value: { version: "0.36.1", relay: { state: expected, senders: [] } },
        });
        expect(JSON.stringify(snapshot)).not.toContain("private prompt");
      }).pipe(
        Effect.provide(
          stateLayer.pipe(
            Layer.provide(AriClient.layer.pipe(Layer.provide(NodeServices.layer))),
            Layer.provide(
              Layer.succeed(ProcessRunner.ProcessRunner, {
                run: ({ args }) =>
                  Effect.succeed({
                    code: ChildProcessSpawner.ExitCode(args[0] === "--version" ? 0 : code),
                    stdout: args[0] === "--version" ? "ari 0.36.1" : '{"prompt":"private prompt"}',
                    stderr: "",
                    timedOut: false,
                    stdoutTruncated: false,
                    stderrTruncated: false,
                    stdoutInvalidUtf8: false,
                    stderrInvalidUtf8: false,
                  }),
              }),
            ),
          ),
        ),
      ),
  ),
);

it.effect("makes no idle calls, caches reconnects and stops refreshing after unsubscribe", () =>
  Effect.gen(function* () {
    let calls = 0;
    const client = AriClient.AriClient.of({
      run: () =>
        Effect.sync(() => {
          calls++;
        }).pipe(
          Effect.andThen(
            Effect.fail(new AriClient.AriReadError({ state: "unavailable", cause: null })),
          ),
        ),
    });
    yield* Effect.gen(function* () {
      const service = yield* AriState.AriState;
      yield* TestClock.adjust("60 seconds");
      expect(calls).toBe(0);
      yield* service.subscribe.pipe(Stream.runHead);
      expect(calls).toBe(1);
      yield* service.subscribe.pipe(Stream.runHead);
      expect(calls).toBe(1);
      yield* TestClock.adjust("60 seconds");
      expect(calls).toBe(1);
      yield* service.subscribe.pipe(Stream.runHead);
      expect(calls).toBe(2);
    }).pipe(Effect.provide(stateLayer), Effect.provideService(AriClient.AriClient, client));
  }),
);

it.effect("reports unavailable when neither PATH nor the home fallback contains ari", () =>
  Effect.gen(function* () {
    const client = yield* AriClient.AriClient;
    const error = yield* client.run(["whoami"]).pipe(Effect.flip);
    expect(error.state).toBe("unavailable");
  }).pipe(
    Effect.provide(AriClient.layer.pipe(Layer.provide(NodeServices.layer))),
    Effect.provideService(ProcessRunner.ProcessRunner, {
      run: () =>
        Effect.fail(
          new ProcessRunner.ProcessSpawnError({
            command: "ari",
            argumentCount: 2,
            cause: PlatformError.systemError({
              _tag: "NotFound",
              module: "ChildProcess",
              method: "spawn",
            }),
          }),
        ),
    }),
  ),
);

it.effect("reads the relay status a not-ready relay prints, whatever its exit code", () =>
  Effect.forEach([1, 2, 4], (code) =>
    Effect.gen(function* () {
      const client = yield* AriClient.AriClient;
      expect(yield* client.run(["relay", "status"])).toContain("relay_not_ready");
      expect((yield* client.run(["relay", "sent"]).pipe(Effect.flip)).state).toBe(
        code === 2 ? "signedOut" : code === 4 ? "unreachable" : "unsupported",
      );
    }).pipe(
      Effect.provide(AriClient.layer.pipe(Layer.provide(NodeServices.layer))),
      Effect.provideService(ProcessRunner.ProcessRunner, {
        run: () =>
          Effect.succeed({
            code: ChildProcessSpawner.ExitCode(code),
            stdout: '{"code":"relay_not_ready","problems":["No listener"],"service":null}',
            stderr: "",
            timedOut: false,
            stdoutTruncated: false,
            stderrTruncated: false,
            stdoutInvalidUtf8: false,
            stderrInvalidUtf8: false,
          }),
      }),
    ),
  ),
);

it.effect("reads only status and held senders and keeps credentials and prompts off the wire", () =>
  Effect.gen(function* () {
    const service = yield* AriState.AriState;
    const snapshot = yield* service.subscribe.pipe(Stream.runHead);
    expect(snapshot).toMatchObject({
      value: {
        version: "0.36.1",
        account: "Host owner",
        relay: { state: "ok", held: 3, boundHeld: 1, senders: ["Teammate"] },
      },
    });
    expect(JSON.stringify(snapshot)).not.toMatch(/private prompt|secret-token/);
  }).pipe(
    Effect.provide(stateLayer),
    Effect.provideService(AriClient.AriClient, {
      run: (args) =>
        Effect.succeed(
          args[0] === "--version"
            ? "ari 0.36.1"
            : args[0] === "whoami"
              ? '{"account":{"name":"Host owner"},"token":"secret-token"}'
              : args[1] === "status"
                ? '{"service":{"installed":true,"running":true},"listeningAt":"2026-11-03T12:00:00Z","held":1,"problems":[],"log":["private prompt"]}'
                : '{"messages":[{"from":{"name":"Teammate"},"to":{"machine":"environment-a"},"prompt":"private prompt"},{"from":{"name":"Teammate"},"to":{"machine":"environment-b"}},{"from":{"name":"Teammate"},"to":{"machine":null}}]}',
        ),
    }),
  ),
);

it.effect("lists the messages to this person and the sends that failed in the last week", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2026-11-03T12:00:10Z"));
    const service = yield* AriState.AriState;
    const snapshot = Option.getOrThrow(yield* service.subscribe.pipe(Stream.runHead));
    expect(snapshot.relay).toMatchObject({ state: "ok", held: 1, boundHeld: 1, senders: ["Ada"] });
    expect(snapshot.relay.inbox).toEqual([
      {
        id: id(2),
        conversationId: id(8),
        from: "Bo",
        preview: "It is 5173.",
        status: "pending",
        threadId: null,
        createdAt: "2026-11-03T11:30:00Z",
      },
      {
        id: id(1),
        conversationId: id(7),
        from: "Ada",
        preview: `${"x".repeat(139)}…`,
        status: "held",
        threadId: null,
        createdAt: "2026-11-03T11:00:00Z",
      },
      {
        id: id(5),
        conversationId: id(5),
        from: "Bo",
        preview: "",
        status: "pending",
        threadId: null,
        createdAt: "2026-11-03T10:00:00Z",
      },
    ]);
    expect(snapshot.relay.failures).toEqual([
      {
        id: id(4),
        conversationId: id(4),
        to: "Di",
        preview: "Ping back",
        reason: "paused",
        createdAt: "2026-11-03T09:00:00Z",
      },
      {
        id: id(3),
        conversationId: id(6),
        to: "Cy",
        preview: "Can you review?",
        reason: "declined",
        createdAt: "2026-11-02T12:00:00Z",
      },
    ]);
    expect(JSON.stringify(snapshot)).not.toContain("purged secret");
    for (const [subject, includeMessages] of [
      ["remote", true],
      ["desktop-bootstrap", false],
    ] as const) {
      const relay = AriState.relaySnapshotForSession(snapshot, subject, includeMessages).relay;
      expect(relay).not.toHaveProperty("inbox");
      expect(relay).not.toHaveProperty("failures");
    }
    expect(AriState.relaySnapshotForSession(snapshot, "desktop-bootstrap", true)).toEqual(snapshot);
  }).pipe(
    Effect.provide(stateLayer),
    Effect.provideService(
      AriClient.AriClient,
      relayClient({
        held: [heldFromAda],
        pending: [
          pendingFromBo,
          { ...pendingFromBo, id: id(3), status: "delivered" },
          {
            ...pendingFromBo,
            id: id(5),
            conversationId: undefined,
            prompt: "purged secret",
            purgedAt: "2026-11-03T10:05:00Z",
            createdAt: "2026-11-03T10:00:00Z",
          },
        ],
        sent: [
          {
            id: id(3),
            conversationId: id(6),
            from: { name: "Host owner" },
            to: { name: "Cy", machine: null },
            prompt: "Can you review?",
            status: "declined",
            heldReason: null,
            createdAt: "2026-11-02T12:00:00Z",
          },
          {
            id: id(4),
            from: { name: "Host owner" },
            to: { name: "Di", machine: null },
            prompt: "Ping back",
            status: "held",
            heldReason: "hop_limit",
            createdAt: "2026-11-03T09:00:00Z",
          },
          ...[
            { status: "held", heldReason: "new_conversation", createdAt: "2026-11-03T08:00:00Z" },
            { status: "declined", heldReason: null, createdAt: "2026-10-27T12:00:00Z" },
            { status: "delivered", heldReason: null, createdAt: "2026-11-03T08:00:00Z" },
            { status: "pending", heldReason: null, createdAt: "2026-11-03T08:00:00Z" },
          ].map((rest, index) => ({
            id: id(index + 5),
            from: { name: "Host owner" },
            to: { name: "Ed", machine: null },
            prompt: "Not a failure",
            ...rest,
          })),
        ],
      }).client,
    ),
  ),
);

it.effect("emits a delivery at once, in place of the message ari still lists", () => {
  const { calls, client } = relayClient({ held: [], pending: [pendingFromBo], sent: [] });
  return Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2026-11-03T12:00:10Z"));
    const service = yield* AriState.AriState;
    const deliveries = yield* AriDeliveries.AriDeliveries;
    const snapshots = yield* Queue.unbounded<Snapshot>();
    yield* service.subscribe.pipe(
      Stream.runForEach((snapshot) => Queue.offer(snapshots, snapshot)),
      Effect.forkChild,
    );
    expect((yield* Queue.take(snapshots)).relay.inbox).toMatchObject([
      { id: id(2), status: "pending" },
    ]);
    const polled = calls.length;
    yield* deliveries.record(
      [
        "RELAY QUESTION from Bo. Not from Host owner, whom this thread works for.",
        `--- question ${id(2)} ---`,
        "Which port does the dev server use?",
        `--- end of question ${id(2)} ---`,
        `Relay message ${id(2)} from Bo. It reached this thread because Host owner approved it.`,
        `Conversation: https://www.myari.app/en/relay?view=inbox&conversation=${id(8)}&message=${id(2)}`,
      ].join("\n"),
      ThreadId.make("thread-1"),
    );
    expect((yield* Queue.take(snapshots)).relay.inbox).toEqual([
      {
        id: id(2),
        conversationId: id(8),
        from: "Bo",
        preview: "Which port does the dev server use?",
        status: "delivered",
        threadId: "thread-1",
        createdAt: "2026-11-03T12:00:10.000Z",
      },
    ]);
    expect(calls.slice(polled)).toEqual(["whoami"]);
  }).pipe(Effect.provide(stateLayer), Effect.provideService(AriClient.AriClient, client));
});

it.effect("keeps the relay ok and leaves the lists out when ari cannot read them", () =>
  Effect.gen(function* () {
    const service = yield* AriState.AriState;
    const snapshot = Option.getOrThrow(yield* service.subscribe.pipe(Stream.runHead));
    expect(snapshot.relay.state).toBe("ok");
    expect(snapshot.relay).not.toHaveProperty("inbox");
    expect(snapshot.relay).not.toHaveProperty("failures");
  }).pipe(
    Effect.provide(stateLayer),
    Effect.provideService(
      AriClient.AriClient,
      relayClient({ held: [heldFromAda], pending: null, sent: null }).client,
    ),
  ),
);

it.effect("counts a listener the relay saw in the last 3 minutes as delivering", () =>
  Effect.forEach(
    [
      { now: "2026-11-03T12:02:30Z", broken: false },
      { now: "2026-11-03T12:03:30Z", broken: true },
    ],
    ({ now, broken }) =>
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse(now));
        const service = yield* AriState.AriState;
        const snapshot = Option.getOrThrow(yield* service.subscribe.pipe(Stream.runHead));
        expect(snapshot.relay.broken).toBe(broken);
      }).pipe(
        Effect.provide(stateLayer),
        Effect.provideService(
          AriClient.AriClient,
          relayClient({ held: [], pending: [], sent: [] }).client,
        ),
      ),
  ),
);

it.effect(
  "isolates delivered messages and stale snapshots when two accounts share a display name",
  () => {
    let subject = "first";
    let reachable = true;
    const { client } = relayClient({ held: [], pending: [], sent: [] });
    return Effect.gen(function* () {
      const service = yield* AriState.AriState;
      const deliveries = yield* AriDeliveries.AriDeliveries;
      const snapshots = yield* Queue.unbounded<Snapshot>();
      yield* service.subscribe.pipe(
        Stream.runForEach((snapshot) => Queue.offer(snapshots, snapshot)),
        Effect.forkChild,
      );
      yield* Queue.take(snapshots);
      yield* deliveries.record(`Relay message ${id(4)} from Ada.`, ThreadId.make("private-thread"));
      expect((yield* Queue.take(snapshots)).relay.inbox?.[0]?.threadId).toBe("private-thread");
      subject = "second";
      reachable = false;
      yield* TestClock.adjust("30 seconds");
      const unavailable = yield* Queue.take(snapshots);
      expect(unavailable.relay.state).toBe("unreachable");
      expect(unavailable.relay.inbox).toBeUndefined();
      reachable = true;
      yield* TestClock.adjust("30 seconds");
      expect((yield* Queue.take(snapshots)).relay.inbox).toEqual([]);
    }).pipe(
      Effect.provide(stateLayer),
      Effect.provideService(AriClient.AriClient, {
        run: (args) =>
          args[0] === "whoami"
            ? Effect.succeed(JSON.stringify({ account: { name: "Same name", sub: subject } }))
            : args[1] === "status" && !reachable
              ? Effect.fail(new AriClient.AriReadError({ state: "unreachable", cause: null }))
              : client.run(args),
      }),
    );
  },
);
