import { type AriRelayInboxItem, ariMessageMarker } from "@t3tools/contracts/ari";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as AriClient from "./AriClient.ts";

export interface Delivery extends AriRelayInboxItem {
  readonly subject: string;
}

const KEPT = 20;
const PREVIEW_LENGTH = 140;

/** The first line of a relay prompt, or of the body after a `--- question <id> ---` header. */
export const relayPreview = (prompt: string) => {
  const header = /^--- (?:question|answer|handoff) [0-9a-f-]{36} ---[ \t]*$/m.exec(prompt);
  const body = header ? prompt.slice(header.index + header[0].length) : prompt;
  const line =
    body
      .split("\n")
      .map((candidate) => candidate.trim())
      .find((candidate) => candidate.length > 0) ?? "";
  return line.length > PREVIEW_LENGTH ? `${line.slice(0, PREVIEW_LENGTH - 1)}…` : line;
};

/** Relay messages the `ari relay listen` client delivered into threads here, newest first. */
export class AriDeliveries extends Context.Service<
  AriDeliveries,
  {
    readonly record: (text: string, threadId: ThreadId) => Effect.Effect<void>;
    readonly changes: Stream.Stream<ReadonlyArray<Delivery>>;
  }
>()("t3/ari/AriDeliveries") {}

const make = Effect.gen(function* () {
  const client = yield* AriClient.AriClient;
  const delivered = yield* SubscriptionRef.make<ReadonlyArray<Delivery>>([]);
  const record = Effect.fn("AriDeliveries.record")(function* (text: string, threadId: ThreadId) {
    const marker = ariMessageMarker(text);
    if (marker === null) return;
    const account = yield* AriClient.readAccount(client).pipe(Effect.option);
    if (Option.isNone(account) || !account.value.sub) return;
    const createdAt = DateTime.formatIso(yield* DateTime.now);
    const conversation = /https:\/\/www\.myari\.app\/\S*[?&]conversation=([0-9a-f-]{36})/.exec(
      text,
    )?.[1];
    const item: Delivery = {
      subject: account.value.sub,
      id: marker.messageId,
      conversationId: conversation ?? marker.messageId,
      from: marker.from,
      preview: relayPreview(text),
      status: "delivered",
      threadId,
      createdAt,
    };
    // A retried launch delivers the same message again; it stays where it was.
    yield* SubscriptionRef.updateSome(delivered, (items) =>
      items.some((existing) => existing.id === item.id && existing.subject === item.subject)
        ? Option.none()
        : Option.some([item, ...items].slice(0, KEPT)),
    );
  });
  return AriDeliveries.of({ record, changes: SubscriptionRef.changes(delivered) });
});

export const layer = Layer.effect(AriDeliveries, make);

/** For MCP handlers: records nothing where the server runs without Ari, and never fails. */
export const recordDelivery = Effect.fn("AriDeliveries.recordDelivery")(function* (
  text: string,
  threadId: ThreadId,
) {
  const deliveries = yield* Effect.serviceOption(AriDeliveries);
  if (Option.isSome(deliveries)) yield* deliveries.value.record(text, threadId);
});
