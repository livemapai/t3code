import {
  type AriRelayInboxItem,
  type AriRelaySendFailure,
  type AriState,
  ThreadId,
} from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";

import {
  acknowledgeMenuBar,
  applySnapshot,
  EMPTY_MENU_BAR_MEMORY,
  inboxItemUrl,
  initialMenuBarModel,
  MenuBarMemory,
  type MenuBarModel,
  menuBarIconFile,
  menuBarIndicator,
  relayPageUrl,
  sendFailureUrl,
} from "./ariMenuBarModel.ts";

const item = (id: string, overrides: Partial<AriRelayInboxItem> = {}): AriRelayInboxItem => ({
  id,
  conversationId: `c-${id}`,
  from: "Claudio",
  preview: `About ${id}`,
  status: "delivered",
  threadId: null,
  createdAt: "2026-11-30T10:00:00Z",
  ...overrides,
});

const failure = (id: string, reason: AriRelaySendFailure["reason"]): AriRelaySendFailure => ({
  id,
  conversationId: `c-${id}`,
  to: "Claudio",
  preview: `About ${id}`,
  reason,
  createdAt: "2026-11-30T10:00:00Z",
});

const snapshot = (
  relay: Partial<AriState["relay"]> = {},
  account: string | null = "Ada",
): AriState => ({
  host: "mac",
  version: "0.40.0",
  account,
  relay: {
    state: "ok",
    stale: false,
    serviceInstalled: true,
    serviceRunning: true,
    listeningAt: "2026-11-30T10:00:00Z",
    t3ExpiresAt: null,
    held: 0,
    boundHeld: 0,
    senders: [],
    broken: false,
    fixCommand: null,
    inbox: [],
    failures: [],
    ...relay,
  },
});

/** Applies snapshots in turn and returns the model and every event's tag and id. */
const run = (model: MenuBarModel, ...states: ReadonlyArray<AriState>) => {
  const events: Array<string> = [];
  for (const state of states) {
    const result = applySnapshot(model, state);
    model = result.model;
    for (const event of result.events) {
      events.push(
        event._tag === "message"
          ? `message:${event.item.id}`
          : event._tag === "failure"
            ? `${event.failure.reason}:${event.failure.id}`
            : `listener:${event.problem.kind}`,
      );
    }
  }
  return { model, events };
};

const fresh = initialMenuBarModel(EMPTY_MENU_BAR_MEMORY);
const encodeMemory = Schema.encodeSync(Schema.fromJsonString(MenuBarMemory));
const decodeMemory = Schema.decodeSync(Schema.fromJsonString(MenuBarMemory));

describe("relay messages", () => {
  it("records the first snapshot without announcing it", () => {
    const { model, events } = run(
      fresh,
      snapshot({ inbox: [item("a")], failures: [failure("f", "declined")] }),
    );
    expect(events).toEqual([]);
    expect(model.memory).toEqual({
      account: "Ada",
      inboxBaselined: true,
      inbox: ["a"],
      unseen: [],
      failuresBaselined: true,
      failures: { f: "declined" },
      unseenFailures: [],
    });
    expect(menuBarIndicator(model)).toBe("idle");
  });

  it("announces a new message once, oldest first, and marks it unseen", () => {
    const { model, events } = run(
      fresh,
      snapshot({ inbox: [item("a")] }),
      snapshot({ inbox: [item("c"), item("b"), item("a")] }),
      snapshot({ inbox: [item("c"), item("b"), item("a")] }),
    );
    expect(events).toEqual(["message:b", "message:c"]);
    expect(model.memory.unseen).toEqual(["b", "c"]);
    expect(menuBarIndicator(model)).toBe("newMessages");
  });

  it("announces a failure again only when its reason changes", () => {
    const { model, events } = run(
      fresh,
      snapshot(),
      snapshot({ failures: [failure("t", "paused")] }),
      snapshot({ failures: [failure("t", "paused")] }),
      snapshot({ failures: [failure("t", "declined")] }),
    );
    expect(events).toEqual(["paused:t", "declined:t"]);
    expect(model.memory.unseenFailures).toEqual(["t"]);
    expect(menuBarIndicator(model)).toBe("error");
  });

  it("keeps what it knew while the server could not list messages", () => {
    const { inbox: _inbox, failures: _failures, ...unlistedRelay } = snapshot().relay;
    const unlisted = (relay: Partial<AriState["relay"]> = {}): AriState => ({
      ...snapshot(),
      relay: { ...unlistedRelay, ...relay },
    });
    // Without a listing there is no baseline yet, so the first listing stays silent.
    let { model, events } = run(fresh, unlisted());
    expect(model.memory).toEqual({ ...EMPTY_MENU_BAR_MEMORY, account: "Ada" });
    ({ model, events } = run(
      model,
      snapshot({ inbox: [item("a")], failures: [failure("f", "paused")] }),
      unlisted(),
      unlisted({ inbox: [item("b"), item("a")] }),
      snapshot({ inbox: [item("b"), item("a")], failures: [failure("f", "paused")] }),
    ));
    expect(events).toEqual(["message:b"]);
    expect(model.memory.failures).toEqual({ f: "paused" });
  });

  it("does not read messages from a stale or failed snapshot", () => {
    const { model, events } = run(
      fresh,
      snapshot({ inbox: [item("a")] }),
      snapshot({ state: "unreachable", stale: true, inbox: [] }),
      snapshot({ inbox: [item("a")] }),
    );
    expect(events).toEqual([]);
    expect(model.memory.inbox).toEqual(["a"]);
  });

  it("forgets messages that left the snapshot", () => {
    const { model } = run(
      fresh,
      snapshot({ inbox: [item("b"), item("a")], failures: [failure("f", "declined")] }),
      snapshot({ inbox: [item("c"), item("b")] }),
      snapshot({ inbox: [item("c")], failures: [] }),
    );
    expect(model.memory.inbox).toEqual(["c"]);
    expect(model.memory.unseen).toEqual(["c"]);
    expect(model.memory.failures).toEqual({});
  });

  it("starts over silently for another account", () => {
    const { model, events } = run(
      fresh,
      snapshot({ inbox: [item("a")] }),
      snapshot({ inbox: [item("x")] }, "Bea"),
    );
    expect(events).toEqual([]);
    expect(model.memory.account).toBe("Bea");
    expect(model.memory.inbox).toEqual(["x"]);
  });

  it("does not announce a message again after a restart", () => {
    const before = run(fresh, snapshot(), snapshot({ inbox: [item("a")] })).model;
    const restored = initialMenuBarModel(decodeMemory(encodeMemory(before.memory)));
    const { model, events } = run(restored, snapshot({ inbox: [item("b"), item("a")] }));
    expect(events).toEqual(["message:b"]);
    expect(model.memory.unseen).toEqual(["a", "b"]);
  });

  it("clears unseen messages and failures when the menu is opened", () => {
    const { model } = run(
      fresh,
      snapshot(),
      snapshot({ inbox: [item("a")], failures: [failure("f", "declined")] }),
    );
    const seen = acknowledgeMenuBar(model);
    expect(seen.memory.unseen).toEqual([]);
    expect(seen.memory.unseenFailures).toEqual([]);
    expect(menuBarIndicator(seen)).toBe("idle");
    expect(acknowledgeMenuBar(seen)).toBe(seen);
  });
});

describe("listener problems", () => {
  it.each([
    [{ state: "unavailable", fixCommand: null }, "ariMissing"],
    [{ state: "signedOut", fixCommand: "ari login" }, "signedOut"],
    [{ state: "unsupported", fixCommand: "ari update" }, "unsupported"],
    [{ state: "forbidden", fixCommand: "ari relay status" }, "forbidden"],
    [{ broken: true, serviceInstalled: false, fixCommand: "ari relay install" }, "notInstalled"],
    [{ broken: true, serviceRunning: false, fixCommand: "ari relay install" }, "stopped"],
    [{ broken: true, fixCommand: "ari relay connect" }, "notListening"],
  ] as const)("reports %o as %s once until it clears", (relay, kind) => {
    const { model, events } = run(fresh, snapshot(relay), snapshot(relay));
    expect(events).toEqual([`listener:${kind}`]);
    expect(model.problem).toEqual({ kind, fixCommand: relay.fixCommand });
    expect(menuBarIndicator(model)).toBe("error");

    const cleared = run(model, snapshot(), snapshot(relay));
    expect(cleared.events).toEqual([`listener:${kind}`]);
  });

  it("reports an unreachable relay only once it persists", () => {
    const unreachable = snapshot({ state: "unreachable", stale: true });
    const once = run(fresh, unreachable, snapshot());
    expect(once.events).toEqual([]);
    expect(once.model.problem).toBeNull();

    const twice = run(fresh, unreachable, unreachable, unreachable);
    expect(twice.events).toEqual(["listener:unreachable"]);
    expect(twice.model.problem?.kind).toBe("unreachable");
  });

  it("announces a different problem kind", () => {
    const { events } = run(
      fresh,
      snapshot({ broken: true, serviceRunning: false }),
      snapshot({ broken: true }),
    );
    expect(events).toEqual(["listener:stopped", "listener:notListening"]);
  });
});

describe("presentation", () => {
  it("picks a template icon at rest and a coloured one for the menu bar's appearance", () => {
    expect(menuBarIconFile("idle", true)).toEqual({
      fileName: "menuBar/ari-idleTemplate.png",
      template: true,
    });
    expect(menuBarIconFile("newMessages", false)).toEqual({
      fileName: "menuBar/ari-newMessages-light.png",
      template: false,
    });
    expect(menuBarIconFile("error", true)).toEqual({
      fileName: "menuBar/ari-error-dark.png",
      template: false,
    });
  });

  it("links messages to their place on the Ari relay site", () => {
    expect(inboxItemUrl(item("m1"))).toBe(
      "https://www.myari.app/en/relay?view=inbox&conversation=c-m1&message=m1",
    );
    expect(inboxItemUrl(item("m2", { status: "held", threadId: ThreadId.make("t") }))).toBe(
      "https://www.myari.app/en/relay?view=waiting&conversation=c-m2&message=m2",
    );
    expect(sendFailureUrl(failure("m3", "declined"))).toBe(
      "https://www.myari.app/en/relay?view=sent&conversation=c-m3&message=m3",
    );
    expect(relayPageUrl("inbox")).toBe("https://www.myari.app/en/relay?view=inbox");
  });
});
