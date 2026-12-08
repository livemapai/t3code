import { describe, expect, it } from "vite-plus/test";

import { createSpeechEndpoint, resolveHandsFreeTurn } from "./handsFree.ts";

/** Feeds `level` every 50 ms for `ms`, returning the time of the sample that ended speech. */
function feed(
  endpoint: ReturnType<typeof createSpeechEndpoint>,
  clock: { at: number },
  level: number,
  ms: number,
): number | null {
  let endedAt: number | null = null;
  for (let elapsed = 0; elapsed < ms; elapsed += 50) {
    clock.at += 50;
    if (endpoint(level, clock.at)) endedAt = clock.at;
  }
  return endedAt;
}

describe("createSpeechEndpoint", () => {
  it("ends an utterance after a pause that follows speech, once", () => {
    const endpoint = createSpeechEndpoint();
    const clock = { at: 0 };
    expect(feed(endpoint, clock, 0.4, 1000)).toBeNull();
    expect(feed(endpoint, clock, 0.01, 1100)).toBeNull();
    expect(feed(endpoint, clock, 0.01, 200)).not.toBeNull();
    expect(feed(endpoint, clock, 0.4, 500)).toBeNull();
    expect(feed(endpoint, clock, 0.01, 2000)).toBeNull();
  });

  it("waits for speech before a pause can send", () => {
    const endpoint = createSpeechEndpoint();
    const clock = { at: 0 };
    expect(feed(endpoint, clock, 0.01, 5000)).toBeNull();
    expect(feed(endpoint, clock, 0.4, 150)).toBeNull();
    expect(feed(endpoint, clock, 0.01, 3000)).toBeNull();
  });

  it("restarts the pause when speech resumes, and keeps it through in-between levels", () => {
    const endpoint = createSpeechEndpoint();
    const clock = { at: 0 };
    feed(endpoint, clock, 0.4, 500);
    expect(feed(endpoint, clock, 0.01, 1000)).toBeNull();
    feed(endpoint, clock, 0.4, 100);
    expect(feed(endpoint, clock, 0.01, 1000)).toBeNull();
    expect(feed(endpoint, clock, 0.07, 300)).not.toBeNull();
  });
});

describe("resolveHandsFreeTurn", () => {
  const reply = { id: "reply", text: "Done.", streaming: false };

  it("waits until the turn has started and settled", () => {
    expect(
      resolveHandsFreeTurn({ busy: false, sawBusy: false, before: "old", latest: null }),
    ).toEqual({ kind: "waiting" });
    expect(
      resolveHandsFreeTurn({ busy: true, sawBusy: true, before: "old", latest: reply }),
    ).toEqual({ kind: "waiting" });
    expect(
      resolveHandsFreeTurn({
        busy: false,
        sawBusy: true,
        before: "old",
        latest: { ...reply, streaming: true },
      }),
    ).toEqual({ kind: "waiting" });
  });

  it("speaks the new reply, even when the running turn was never observed", () => {
    expect(
      resolveHandsFreeTurn({ busy: false, sawBusy: false, before: "old", latest: reply }),
    ).toEqual({ kind: "speak", reply });
  });

  it("listens again when the turn ended without a new spoken reply", () => {
    const previous = { ...reply, id: "old" };
    expect(
      resolveHandsFreeTurn({ busy: false, sawBusy: true, before: "old", latest: previous }),
    ).toEqual({ kind: "listen" });
    expect(
      resolveHandsFreeTurn({
        busy: false,
        sawBusy: true,
        before: "old",
        latest: { ...reply, text: "  " },
      }),
    ).toEqual({ kind: "listen" });
  });
});
