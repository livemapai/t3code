import { expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";
import { AriState, ariAttentionTarget, ariMessageMarker } from "./ari.ts";

const decode = Schema.decodeUnknownSync(AriState);
const state: AriState = {
  host: "host-a",
  version: "0.36.1",
  account: "A",
  relay: {
    state: "ok",
    stale: false,
    serviceInstalled: true,
    serviceRunning: true,
    listeningAt: "2026-11-03T12:00:00Z",
    t3ExpiresAt: null,
    held: 2,
    boundHeld: 2,
    senders: ["B"],
    broken: false,
    fixCommand: null,
  },
};
it("keeps attention specific to the destination environment", () => {
  const other = { ...state, host: "host-b", relay: { ...state.relay, held: 0, boundHeld: 0 } };
  expect(
    ariAttentionTarget({ ...state, relay: { ...state.relay, boundHeld: 0 } }, true),
  ).toBeNull();
  expect(ariAttentionTarget(state, true)).toBe("site");
  expect(ariAttentionTarget(state, false)).toBe("settings");
  expect(ariAttentionTarget(other, false)).toBeNull();
  expect(
    ariAttentionTarget({ ...other, relay: { ...other.relay, state: "signedOut" } }, true),
  ).toBe("settings");
  expect(ariAttentionTarget({ ...other, relay: { ...other.relay, broken: true } }, false)).toBe(
    "settings",
  );
});
it("drops prompt text at the wire boundary", () => {
  const decoded = decode({
    ...state,
    prompt: "private",
    relay: { ...state.relay, prompt: "private" },
  });
  expect(JSON.stringify(decoded)).not.toContain("private");
});
it.each([
  [
    "Relay message 3ec8b210-6c52-4a43-9c1e-0f5b2d7d9a11 from Tomas Witek. It reached this thread.",
    { from: "Tomas Witek", messageId: "3ec8b210-6c52-4a43-9c1e-0f5b2d7d9a11" },
  ],
  [
    "Body\nRelay message 3ec8b210-6c52-4a43-9c1e-0f5b2d7d9a11 from Ada, answering c0ffee00-0000-4000-8000-000000000001.",
    { from: "Ada", messageId: "3ec8b210-6c52-4a43-9c1e-0f5b2d7d9a11" },
  ],
  ["Quoting: Relay message 3ec8b210-6c52-4a43-9c1e-0f5b2d7d9a11 from Ada.", null],
])("reads the relay marker %#", (text, expected) => {
  expect(ariMessageMarker(text)).toEqual(expected);
});
