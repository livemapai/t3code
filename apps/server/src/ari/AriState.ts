import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as NodeOS from "node:os";
import type {
  AriRelayInboxItem,
  AriRelaySendFailure,
  AriState as Snapshot,
} from "@t3tools/contracts/ari";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as AriClient from "./AriClient.ts";
import * as AriDeliveries from "./AriDeliveries.ts";

const Status = Schema.Struct({
  service: Schema.NullOr(Schema.Struct({ installed: Schema.Boolean, running: Schema.Boolean })),
  t3: Schema.optional(Schema.Struct({ expiresAt: Schema.optional(Schema.NullOr(Schema.String)) })),
  listeningAt: Schema.NullOr(Schema.String),
  held: Schema.NullOr(Schema.Number),
  problems: Schema.Array(Schema.String),
});
// Fields older `ari` versions lack stay optional; such messages only count toward `held`.
const Message = Schema.Struct({
  id: Schema.optional(Schema.String),
  conversationId: Schema.optional(Schema.String),
  from: Schema.Struct({ name: Schema.String }),
  to: Schema.Struct({
    name: Schema.optional(Schema.String),
    machine: Schema.optional(Schema.NullOr(Schema.String)),
  }),
  prompt: Schema.optional(Schema.NullOr(Schema.String)),
  status: Schema.optional(Schema.String),
  heldReason: Schema.optional(Schema.NullOr(Schema.String)),
  createdAt: Schema.optional(Schema.String),
  purgedAt: Schema.optional(Schema.NullOr(Schema.String)),
});
type Message = typeof Message.Type;
const Inbox = Schema.Struct({ messages: Schema.Array(Message) });
const INBOX_KEPT = 20;
const FAILURES_KEPT = 10;
const FAILURE_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/** Only the local desktop bootstrap session may request message bodies for its menu. */
export function relaySnapshotForSession(
  snapshot: Snapshot,
  subject: string,
  includeMessages = false,
): Snapshot {
  if (subject === "desktop-bootstrap" && includeMessages) return snapshot;
  const { inbox: _inbox, failures: _failures, ...relay } = snapshot.relay;
  return { ...snapshot, relay };
}

const newestFirst = (a: { readonly createdAt: string }, b: { readonly createdAt: string }) =>
  Date.parse(b.createdAt) - Date.parse(a.createdAt);
const previewOf = (message: Message) =>
  message.purgedAt || !message.prompt ? "" : AriDeliveries.relayPreview(message.prompt);

const incoming = (messages: ReadonlyArray<Message>, status: "held" | "pending") =>
  messages.flatMap((message): ReadonlyArray<AriRelayInboxItem> =>
    message.id === undefined ||
    message.createdAt === undefined ||
    (message.status ?? status) !== status
      ? []
      : [
          {
            id: message.id,
            conversationId: message.conversationId ?? message.id,
            from: message.from.name,
            preview: previewOf(message),
            status,
            threadId: null,
            createdAt: message.createdAt,
          },
        ],
  );

const failed = (messages: ReadonlyArray<Message>, now: number) =>
  messages
    .flatMap((message): ReadonlyArray<AriRelaySendFailure> => {
      const reason =
        message.status === "declined"
          ? "declined"
          : message.status === "held" && message.heldReason === "hop_limit"
            ? "paused"
            : null;
      if (reason === null || message.id === undefined || message.createdAt === undefined) return [];
      if (!(now - Date.parse(message.createdAt) <= FAILURE_WINDOW_MS)) return [];
      return [
        {
          id: message.id,
          conversationId: message.conversationId ?? message.id,
          to: message.to.name ?? "",
          preview: previewOf(message),
          reason,
          createdAt: message.createdAt,
        },
      ];
    })
    .toSorted(newestFirst)
    .slice(0, FAILURES_KEPT);

/** Deliveries recorded here replace the same message still listed as pending by `ari`. */
const withDeliveries = (
  { snapshot, subject }: { snapshot: Snapshot; subject: string | null },
  records: ReadonlyArray<AriDeliveries.Delivery>,
): Snapshot => {
  const listed = snapshot.relay.inbox;
  if (listed === undefined) return snapshot;
  const delivered = records.flatMap(({ subject: recipient, ...item }) =>
    recipient === subject ? [item] : [],
  );
  const ids = new Set(delivered.map((item) => item.id));
  const inbox = [...delivered, ...listed.filter((item) => !ids.has(item.id))]
    .toSorted(newestFirst)
    .slice(0, INBOX_KEPT);
  return { ...snapshot, relay: { ...snapshot.relay, inbox } };
};
const decode = <S extends Schema.Top & { readonly DecodingServices: never }>(
  schema: S,
  text: string,
) =>
  Schema.decodeEffect(Schema.fromJsonString(schema))(text).pipe(
    Effect.mapError((cause) => new AriClient.AriReadError({ state: "unsupported", cause })),
  );

export class AriState extends Context.Service<
  AriState,
  {
    readonly subscribe: Stream.Stream<Snapshot>;
  }
>()("t3/ari/AriState") {}

const make = Effect.gen(function* () {
  const client = yield* AriClient.AriClient;
  const deliveries = yield* AriDeliveries.AriDeliveries;
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const environmentId = yield* environment.getEnvironmentId;
  let cached: { snapshot: Snapshot; subject: string | null } | undefined;
  let refreshedAt = -Infinity;
  const refresh = Effect.fn("AriState.refresh")(function* () {
    const now = yield* Clock.currentTimeMillis;
    if (cached && now - refreshedAt < 30_000) return cached;
    const previous = cached;
    let version = previous?.snapshot.version ?? null;
    let accountName: string | null = null;
    let subject: string | null = null;
    const result = yield* Effect.gen(function* () {
      version = (yield* client.run(["--version"])).trim();
      const semver = /\b(\d+)\.(\d+)\.(\d+)\b/.exec(version);
      if (
        !semver ||
        (Number(semver[1]) === 0 &&
          (Number(semver[2]) < 36 || (Number(semver[2]) === 36 && Number(semver[3]) < 1)))
      ) {
        return yield* new AriClient.AriReadError({ state: "unsupported", cause: version });
      }
      version = semver[0];
      const account = yield* AriClient.readAccount(client);
      accountName = account.name;
      subject = account.sub ?? null;
      const status = yield* client
        .run(["relay", "status"])
        .pipe(Effect.flatMap((text) => decode(Status, text)));
      const inbox = yield* client
        .run(["relay", "inbox", "--held"])
        .pipe(Effect.flatMap((text) => decode(Inbox, text)));
      // Older `ari` lacks these; their keys are then left out rather than failing the snapshot.
      const pending = yield* client.run(["relay", "inbox"]).pipe(
        Effect.flatMap((text) => decode(Inbox, text)),
        Effect.option,
      );
      const sent = yield* client.run(["relay", "sent"]).pipe(
        Effect.flatMap((text) => decode(Inbox, text)),
        Effect.option,
      );
      // The relay API records a listener's check about once a minute; `ari relay status` allows 3.
      const broken =
        status.problems.length > 0 ||
        !status.listeningAt ||
        now - Date.parse(status.listeningAt) > 180_000;
      return {
        host: NodeOS.hostname(),
        version,
        account: account.name,
        relay: {
          state: "ok",
          stale: false,
          serviceInstalled: status.service?.installed ?? false,
          serviceRunning: status.service?.running ?? false,
          listeningAt: status.listeningAt,
          t3ExpiresAt: status.t3?.expiresAt ?? null,
          held: inbox.messages.length,
          boundHeld: inbox.messages.filter((message) => message.to.machine === environmentId)
            .length,
          senders: [...new Set(inbox.messages.map((message) => message.from.name))],
          broken,
          fixCommand:
            !status.t3?.expiresAt || Date.parse(status.t3.expiresAt) <= now
              ? "ari relay connect"
              : broken
                ? "ari relay install"
                : null,
          ...(Option.isSome(pending)
            ? {
                inbox: [
                  ...incoming(inbox.messages, "held"),
                  ...incoming(pending.value.messages, "pending"),
                ],
              }
            : {}),
          ...(Option.isSome(sent) ? { failures: failed(sent.value.messages, now) } : {}),
        },
      } satisfies Snapshot;
    }).pipe(
      Effect.catchTags({
        AriReadError: (error) =>
          Effect.succeed<Snapshot>({
            host: NodeOS.hostname(),
            version,
            account: error.state === "signedOut" ? null : accountName,
            relay: {
              ...(error.state === "unreachable" && subject !== null && previous?.subject === subject
                ? previous.snapshot.relay
                : {
                    serviceInstalled: false,
                    serviceRunning: false,
                    listeningAt: null,
                    t3ExpiresAt: null,
                    held: 0,
                    boundHeld: 0,
                    senders: [],
                    broken: false,
                  }),
              state: error.state,
              stale: error.state === "unreachable",
              fixCommand:
                error.state === "signedOut"
                  ? "ari login"
                  : error.state === "unsupported"
                    ? "ari update"
                    : error.state === "unavailable"
                      ? null
                      : "ari relay status",
            },
          }),
      }),
    );
    cached = { snapshot: result, subject };
    refreshedAt = now;
    return cached;
  });
  const subscribe = yield* Stream.zipLatestWith(
    Stream.fromEffectSchedule(refresh(), Schedule.spaced("30 seconds")),
    deliveries.changes,
    withDeliveries,
  ).pipe(Stream.share({ capacity: 1, replay: 1 }));
  return AriState.of({ subscribe });
});
export const layer = Layer.effect(AriState, make);
