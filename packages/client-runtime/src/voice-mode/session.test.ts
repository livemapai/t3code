import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { expect, vi } from "vite-plus/test";

import { makeVoiceSessionOpener, makeVoiceSessionValidator } from "./session.ts";

const target = { environmentId: "env-1", threadId: "thread-1" };
const connectionFailure = Effect.die(new Error("Connection unavailable"));

it.effect("rejects validation when the connection runtime fails before the request", () =>
  Effect.gen(function* () {
    const fiber = yield* Effect.forkChild(connectionFailure);
    const validate = makeVoiceSessionValidator(() => fiber);
    yield* Effect.promise(async () => {
      await expect(validate(target)).rejects.toThrow("Connection unavailable");
    });
  }),
);

it.effect("reports a connection runtime failure before the voice stream starts", () =>
  Effect.gen(function* () {
    const fiber = yield* Effect.forkChild(connectionFailure);
    const open = makeVoiceSessionOpener(() => fiber);
    const onEnd = vi.fn();
    const error = yield* Effect.promise(
      () =>
        new Promise<string>((onError) => {
          open({ ...target, offerSdp: "test-offer" }, { onEvent: vi.fn(), onEnd, onError });
        }),
    );
    expect(error).toBe("Connection unavailable");
    expect(onEnd).not.toHaveBeenCalled();
  }),
);
