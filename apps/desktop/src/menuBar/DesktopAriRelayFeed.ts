import { resolveRemoteWebSocketConnectionUrl } from "@t3tools/client-runtime/authorization";
import { appendOrchestrationProtocol } from "@t3tools/client-runtime/connection";
import { fetchRemoteEnvironmentDescriptor } from "@t3tools/client-runtime/environment";
import { type AriState, type EnvironmentId, WS_METHODS, WsRpcGroup } from "@t3tools/contracts";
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

export interface AriRelayUpdate {
  readonly environmentId: EnvironmentId;
  readonly state: AriState;
}

class DesktopAriRelayFeedError extends Schema.TaggedError<DesktopAriRelayFeedError>()(
  "DesktopAriRelayFeedError",
  {
    stage: Schema.Literals(["backend", "connect", "subscribe"]),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `The Ari relay feed from the local server failed at ${this.stage}.`;
  }
}

export class DesktopAriRelayFeed extends Context.Service<
  DesktopAriRelayFeed,
  {
    /** The primary local server's Ari state. Reconnects with backoff until interrupted. */
    readonly updates: Stream.Stream<AriRelayUpdate | null>;
  }
>()("@t3tools/desktop/menuBar/DesktopAriRelayFeed") {}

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
      return yield* new DesktopAriRelayFeedError({ stage: "backend" });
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
      Effect.mapError((cause) => new DesktopAriRelayFeedError({ stage: "connect", cause })),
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
    return client[WS_METHODS.ariSubscribe]({ includeMessages: true }).pipe(
      Stream.map((state): AriRelayUpdate => ({ environmentId: descriptor.environmentId, state })),
      Stream.mapError((cause) => new DesktopAriRelayFeedError({ stage: "subscribe", cause })),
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
      Stream.concat(Stream.fail(new DesktopAriRelayFeedError({ stage: "subscribe" }))),
      Stream.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Stream.failCause(cause)
          : Stream.fail(
              Option.getOrElse(
                Cause.findErrorOption(cause),
                () =>
                  new DesktopAriRelayFeedError({ stage: "subscribe", cause: Cause.squash(cause) }),
              ),
            ),
      ),
      Stream.tapError((error) => logWarning("Ari relay feed disconnected", { error })),
      Stream.catch((error) => {
        if (disconnected) return Stream.fail(error);
        disconnected = true;
        return Stream.make(null).pipe(Stream.concat(Stream.fail(error)));
      }),
      Stream.retry(RECONNECT_SCHEDULE),
      Stream.orDie,
    );
  });

  return DesktopAriRelayFeed.of({ updates });
});

export const layer = Layer.effect(DesktopAriRelayFeed, make);
