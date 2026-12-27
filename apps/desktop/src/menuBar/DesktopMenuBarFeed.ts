import { resolveRemoteWebSocketConnectionUrl } from "@t3tools/client-runtime/authorization";
import { appendOrchestrationProtocol } from "@t3tools/client-runtime/connection";
import { fetchRemoteEnvironmentDescriptor } from "@t3tools/client-runtime/environment";
import type { AriState } from "@t3tools/contracts/ari";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  ORCHESTRATION_V2_WS_METHODS,
  type OrchestrationV2ShellStreamItem,
} from "@t3tools/contracts/orchestrationV2";
import { WS_METHODS, WsRpcGroup } from "@t3tools/contracts/rpc";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as RpcClient from "effect/rpc/RpcClient";
import * as RpcSerialization from "effect/rpc/RpcSerialization";
import * as Socket from "effect/socket/Socket";

import { makeComponentLogger } from "../app/DesktopObservability.ts";
import * as DesktopBackendPool from "../backend/DesktopBackendPool.ts";
import * as DesktopLocalEnvironmentAuth from "../backend/DesktopLocalEnvironmentAuth.ts";

// The server pings every 5 seconds; a socket silent for longer than this is gone.
const PING_TIMEOUT = "15 seconds";
const SOCKET_OPEN_TIMEOUT = "15 seconds";
const RECONNECT_SCHEDULE = Schedule.min([
  Schedule.exponential("1 second"),
  Schedule.spaced("1 minute"),
]);

export type MenuBarFeedUpdate =
  | { readonly _tag: "ari"; readonly environmentId: EnvironmentId; readonly state: AriState }
  | {
      readonly _tag: "shell";
      readonly environmentId: EnvironmentId;
      readonly item: OrchestrationV2ShellStreamItem;
    };

class DesktopMenuBarFeedError extends Schema.TaggedError<DesktopMenuBarFeedError>()(
  "DesktopMenuBarFeedError",
  {
    stage: Schema.Literals(["backend", "connect", "subscribe"]),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `The menu bar feed from the local server failed at ${this.stage}.`;
  }
}

export class DesktopMenuBarFeed extends Context.Service<
  DesktopMenuBarFeed,
  {
    /**
     * The primary local server's Ari state and thread shell over one socket. `null` marks a lost
     * connection; a reconnect starts the shell again from a snapshot. Retries until interrupted.
     */
    readonly updates: Stream.Stream<MenuBarFeedUpdate | null>;
  }
>()("@t3tools/desktop/menuBar/DesktopMenuBarFeed") {}

const { logWarning } = makeComponentLogger("desktop-menu-bar");

const make = Effect.gen(function* () {
  const pool = yield* DesktopBackendPool.DesktopBackendPool;
  const auth = yield* DesktopLocalEnvironmentAuth.DesktopLocalEnvironmentAuth;
  const httpClient = yield* HttpClient.HttpClient;
  const webSocketConstructor = yield* Socket.WebSocketConstructor;

  // The renderer window can be closed while the menu bar runs, so this is its own connection.
  const connect = Effect.gen(function* () {
    const primary = yield* pool.primary;
    const ready = yield* primary.waitForReady(Duration.infinity);
    const config = yield* primary.currentConfig;
    if (!ready || Option.isNone(config)) {
      return yield* new DesktopMenuBarFeedError({ stage: "backend" });
    }
    const httpBaseUrl = config.value.httpBaseUrl.href;
    const wsBaseUrl = new URL(httpBaseUrl);
    wsBaseUrl.protocol = wsBaseUrl.protocol === "https:" ? "wss:" : "ws:";
    const { descriptor, socketUrl } = yield* Effect.all({
      descriptor: fetchRemoteEnvironmentDescriptor({ httpBaseUrl }),
      socketUrl: auth.getBearerToken.pipe(
        Effect.flatMap((bearerToken) =>
          resolveRemoteWebSocketConnectionUrl({
            wsBaseUrl: wsBaseUrl.href,
            httpBaseUrl,
            bearerToken,
          }),
        ),
      ),
    }).pipe(
      Effect.provideService(HttpClient.HttpClient, httpClient),
      Effect.mapError((cause) => new DesktopMenuBarFeedError({ stage: "connect", cause })),
    );
    const protocol = yield* Layer.build(
      Layer.effect(
        RpcClient.Protocol,
        RpcClient.makeProtocolSocket({
          pingTimeout: PING_TIMEOUT,
          retryTransientErrors: false,
          retryPolicy: Schedule.recurs(0),
        }),
      ).pipe(
        Layer.provide(
          Layer.mergeAll(
            Socket.layerWebSocket(appendOrchestrationProtocol(socketUrl), {
              openTimeout: SOCKET_OPEN_TIMEOUT,
            }).pipe(
              Layer.provide(Layer.succeed(Socket.WebSocketConstructor, webSocketConstructor)),
            ),
            RpcSerialization.layerJson,
          ),
        ),
      ),
    );
    const client = yield* RpcClient.make(WsRpcGroup).pipe(Effect.provide(protocol));
    const { environmentId, capabilities } = descriptor;
    // The same shell flags the app's own clients send this server.
    const omitIdleSubagents = capabilities.shellThreadFamilies === true;
    const ari = client[WS_METHODS.ariSubscribe]({ includeMessages: true }).pipe(
      Stream.map((state): MenuBarFeedUpdate => ({ _tag: "ari", environmentId, state })),
    );
    const shell = client[ORCHESTRATION_V2_WS_METHODS.subscribeShell]({
      omitIdleSubagents,
      omitOlderSettled: omitIdleSubagents && capabilities.shellOlderSettled === true,
    }).pipe(Stream.map((item): MenuBarFeedUpdate => ({ _tag: "shell", environmentId, item })));
    return Stream.merge(ari, shell, { haltStrategy: "either" }).pipe(
      Stream.mapError((cause) => new DesktopMenuBarFeedError({ stage: "subscribe", cause })),
    );
  });

  const updates = Stream.suspend(() => {
    let disconnected = false;
    return Stream.unwrap(connect).pipe(
      Stream.tap(() =>
        Effect.sync(() => {
          disconnected = false;
        }),
      ),
      // A subscription that ends means the server went away; connect again.
      Stream.concat(Stream.fail(new DesktopMenuBarFeedError({ stage: "subscribe" }))),
      Stream.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Stream.failCause(cause)
          : Stream.fail(
              Option.getOrElse(
                Cause.findErrorOption(cause),
                () =>
                  new DesktopMenuBarFeedError({ stage: "subscribe", cause: Cause.squash(cause) }),
              ),
            ),
      ),
      Stream.tapError((error) => logWarning("menu bar feed disconnected", { error })),
      Stream.catch((error) => {
        if (disconnected) return Stream.fail(error);
        disconnected = true;
        return Stream.make(null).pipe(Stream.concat(Stream.fail(error)));
      }),
      Stream.retry(RECONNECT_SCHEDULE),
      Stream.orDie,
    );
  });

  return DesktopMenuBarFeed.of({ updates });
});

export const layer = Layer.effect(DesktopMenuBarFeed, make);
