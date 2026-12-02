import { AriRelaySendFailure, type AriRelayInboxItem, type AriState } from "@t3tools/contracts";
import * as Schema from "effect/Schema";

type MenuBarIndicator = "idle" | "newMessages" | "error";

type ListenerProblemKind =
  | "ariMissing"
  | "signedOut"
  | "unsupported"
  | "forbidden"
  | "notInstalled"
  | "stopped"
  | "notListening"
  | "unreachable";

export interface ListenerProblem {
  readonly kind: ListenerProblemKind;
  readonly fixCommand: string | null;
}

/** What the menu bar remembers across restarts: message ids only, never their text. */
export const MenuBarMemory = Schema.Struct({
  /** The account the ids belong to; another account starts over. */
  account: Schema.NullOr(Schema.String),
  /** False until a snapshot listing the inbox was recorded without announcing it. */
  inboxBaselined: Schema.Boolean,
  inbox: Schema.Array(Schema.String),
  unseen: Schema.Array(Schema.String),
  failuresBaselined: Schema.Boolean,
  failures: Schema.Record(Schema.String, AriRelaySendFailure.fields.reason),
  unseenFailures: Schema.Array(Schema.String),
});
export type MenuBarMemory = typeof MenuBarMemory.Type;

export const EMPTY_MENU_BAR_MEMORY: MenuBarMemory = {
  account: null,
  inboxBaselined: false,
  inbox: [],
  unseen: [],
  failuresBaselined: false,
  failures: {},
  unseenFailures: [],
};

export interface MenuBarModel {
  readonly memory: MenuBarMemory;
  readonly problem: ListenerProblem | null;
  /** Announced once per kind, again only after it cleared. */
  readonly announcedProblem: ListenerProblemKind | null;
  /** An unreachable relay shows only once it was seen on two snapshots in a row. */
  readonly unreachableSeen: boolean;
  readonly state: AriState | null;
}

export type MenuBarEvent =
  | { readonly _tag: "message"; readonly item: AriRelayInboxItem }
  | { readonly _tag: "failure"; readonly failure: AriRelaySendFailure }
  | { readonly _tag: "listener"; readonly problem: ListenerProblem };

export const initialMenuBarModel = (memory: MenuBarMemory): MenuBarModel => ({
  memory,
  problem: null,
  announcedProblem: null,
  unreachableSeen: false,
  state: null,
});

function problemKind(relay: AriState["relay"]): ListenerProblemKind | null {
  switch (relay.state) {
    case "unavailable":
      return "ariMissing";
    case "signedOut":
      return "signedOut";
    case "unsupported":
      return "unsupported";
    case "forbidden":
      return "forbidden";
    case "unreachable":
      return "unreachable";
    case "ok":
      if (relay.stale) return "unreachable";
      if (!relay.broken) return null;
      return !relay.serviceInstalled
        ? "notInstalled"
        : !relay.serviceRunning
          ? "stopped"
          : "notListening";
  }
}

// The server omits `inbox` or `failures` when it could not read them: that keeps what was known.
function diffMessages(
  previous: MenuBarMemory,
  state: AriState,
  events: Array<MenuBarEvent>,
): MenuBarMemory {
  const { inbox, failures } = state.relay;
  const memory =
    previous.account === state.account
      ? previous
      : { ...EMPTY_MENU_BAR_MEMORY, account: state.account };
  let next = memory;
  if (inbox) {
    const seen = new Set(memory.inbox);
    const unseen = new Set(memory.unseen);
    // Snapshots are newest first; announce oldest first, in the order they were sent.
    for (const item of inbox.toReversed()) {
      if (!memory.inboxBaselined || seen.has(item.id)) continue;
      events.push({ _tag: "message", item });
      unseen.add(item.id);
    }
    // A message leaves a snapshot only by getting old; forgetting it keeps the file small.
    const ids = new Set(inbox.map((item) => item.id));
    next = {
      ...next,
      inboxBaselined: true,
      inbox: [...ids],
      unseen: [...unseen].filter((id) => ids.has(id)),
    };
  }
  if (failures) {
    const unseenFailures = new Set(memory.unseenFailures);
    for (const failure of failures.toReversed()) {
      if (!memory.failuresBaselined || memory.failures[failure.id] === failure.reason) continue;
      events.push({ _tag: "failure", failure });
      unseenFailures.add(failure.id);
    }
    const reasons = Object.fromEntries(
      failures.map((failure) => [failure.id, failure.reason] as const),
    );
    next = {
      ...next,
      failuresBaselined: true,
      failures: reasons,
      unseenFailures: [...unseenFailures].filter((id) => Object.hasOwn(reasons, id)),
    };
  }
  return next;
}

export function applySnapshot(
  model: MenuBarModel,
  state: AriState,
): { readonly model: MenuBarModel; readonly events: ReadonlyArray<MenuBarEvent> } {
  const events: Array<MenuBarEvent> = [];
  const memory =
    state.relay.state === "ok" && !state.relay.stale
      ? diffMessages(model.memory, state, events)
      : model.memory;

  const kind = problemKind(state.relay);
  const shownKind = kind === "unreachable" && !model.unreachableSeen ? null : kind;
  const problem =
    shownKind === null ? null : { kind: shownKind, fixCommand: state.relay.fixCommand };
  if (problem !== null && problem.kind !== model.announcedProblem) {
    events.push({ _tag: "listener", problem });
  }
  return {
    model: {
      memory,
      problem,
      announcedProblem: problem?.kind ?? null,
      unreachableSeen: kind === "unreachable",
      state,
    },
    events,
  };
}

/** Opening the menu shows everything new, so nothing stays unseen. */
export function acknowledgeMenuBar(model: MenuBarModel): MenuBarModel {
  if (model.memory.unseen.length === 0 && model.memory.unseenFailures.length === 0) return model;
  return { ...model, memory: { ...model.memory, unseen: [], unseenFailures: [] } };
}

export function menuBarIndicator(model: MenuBarModel): MenuBarIndicator {
  if (model.problem !== null || model.memory.unseenFailures.length > 0) return "error";
  return model.memory.unseen.length > 0 ? "newMessages" : "idle";
}

/** A resource path under apps/desktop/resources, made by scripts/export-ari-tray-icons.ts. */
export function menuBarIconFile(
  indicator: MenuBarIndicator,
  dark: boolean,
): { readonly fileName: string; readonly template: boolean } {
  // macOS tints a template itself, but then the dot cannot keep its colour.
  return indicator === "idle"
    ? { fileName: "menuBar/ari-idleTemplate.png", template: true }
    : { fileName: `menuBar/ari-${indicator}-${dark ? "dark" : "light"}.png`, template: false };
}

const ARI_RELAY_PAGE = "https://www.myari.app/en/relay";

type RelayView = "inbox" | "waiting" | "sent";

export function relayPageUrl(
  view: RelayView,
  message?: { readonly conversationId: string; readonly id: string },
): string {
  const url = new URL(ARI_RELAY_PAGE);
  url.searchParams.set("view", view);
  if (message) {
    url.searchParams.set("conversation", message.conversationId);
    url.searchParams.set("message", message.id);
  }
  return url.href;
}

/** A message to the person opens in the inbox, or where they approve it while it waits. */
export const inboxItemUrl = (item: AriRelayInboxItem) =>
  relayPageUrl(item.status === "held" ? "waiting" : "inbox", item);

export const sendFailureUrl = (failure: AriRelaySendFailure) => relayPageUrl("sent", failure);
