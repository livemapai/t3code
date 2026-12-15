import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as AriBilliards from "./AriBilliards.ts";
import * as AriClient from "./AriClient.ts";
import * as AriTeam from "./AriTeam.ts";
import * as ProcessRunner from "../processRunner.ts";

it("encodes a race as hour - ms, so the fastest clear scores highest", () => {
  assert.strictEqual(AriBilliards.encodeBilliardsScore(152_340), 3_447_660);
  assert.strictEqual(AriBilliards.decodeBilliardsScore(3_447_660), 152_340);
  assert.isAbove(
    AriBilliards.encodeBilliardsScore(150_000),
    AriBilliards.encodeBilliardsScore(151_000),
  );
  assert.strictEqual(AriBilliards.encodeBilliardsScore(5_000_000), 0);
  assert.strictEqual(AriBilliards.decodeBilliardsScore(4_000_000), 0);
});

it("reads the board's rows as times and drops a malformed row alone", () => {
  const board = AriBilliards.decodeBilliardsBoard(
    JSON.stringify({
      game: {},
      board: {
        rows: [
          { rank: 1, playerName: "Anna", score: 3_450_000, display: "2:30.000", isOwn: false },
          { rank: 2, playerName: null, score: 3_420_000, isOwn: true },
          { rank: 3, score: "fast" },
        ],
        own: { rank: 2, score: 3_420_000 },
      },
    }),
  );
  assert.deepEqual(board, {
    entries: [
      { rank: 1, name: "Anna", elapsedMs: 150_000, isOwn: false },
      { rank: 2, name: null, elapsedMs: 180_000, isOwn: true },
    ],
    rank: 2,
  });
  assert.isNull(AriBilliards.decodeBilliardsBoard(JSON.stringify({ board: null })));
  assert.isNull(AriBilliards.decodeBilliardsBoard("not json"));
});

it("names the player by the first word of their Ari name", () => {
  assert.strictEqual(AriBilliards.billiardsPlayerName("  Mike Example "), "Mike");
  assert.isNull(AriBilliards.billiardsPlayerName(undefined));
  assert.isNull(AriBilliards.billiardsPlayerName("--json"));
});

const answer = (code: number, stdout: string) => ({
  code: ChildProcessSpawner.ExitCode(code),
  stdout,
  stderr: "",
  timedOut: false,
  stdoutTruncated: false,
  stderrTruncated: false,
  stdoutInvalidUtf8: false,
  stderrInvalidUtf8: false,
});

const withAri = (
  respond: (command: string, args: ReadonlyArray<string>) => ReturnType<typeof answer>,
) =>
  AriBilliards.layer.pipe(
    Layer.provide(AriTeam.layer),
    Layer.provide(AriClient.layer.pipe(Layer.provide(NodeServices.layer))),
    Layer.provide(
      Layer.succeed(ProcessRunner.ProcessRunner, {
        run: ({ args }) => Effect.sync(() => respond(args.slice(0, 2).join(" "), args)),
      }),
    ),
  );

it.effect("posts the run under the player's first name, then reads the board", () => {
  const scored: Array<ReadonlyArray<string>> = [];
  return Effect.gen(function* () {
    const billiards = yield* AriBilliards.AriBilliards;
    const board = yield* billiards.run({ elapsedMs: 152_340, runId: "abc123" });
    assert.deepEqual(scored, [
      [
        "games",
        "score",
        "ari_code_billiards",
        "3447660",
        "--run=ari-code-abc123",
        "--name=Mike",
        "--json",
      ],
    ]);
    assert.deepEqual(board, {
      state: "ok",
      rank: 1,
      entries: [{ rank: 1, name: "Mike", elapsedMs: 152_340, isOwn: true }],
    });
  }).pipe(
    Effect.provide(
      withAri((command, args) => {
        if (command === "relay team")
          return answer(
            0,
            JSON.stringify({
              people: [{ name: "Mike Example", handle: "m", self: true, threads: [] }],
            }),
          );
        if (command === "games score") {
          scored.push(args);
          return answer(0, JSON.stringify({ id: "x", rank: 1, createdAt: "", replayed: false }));
        }
        if (command === "games show")
          return answer(
            0,
            JSON.stringify({
              board: {
                rows: [{ rank: 1, playerName: "Mike", score: 3_447_660, isOwn: true }],
                own: { rank: 1 },
              },
            }),
          );
        return answer(1, "");
      }),
    ),
  );
});

it.effect.each([
  // An `ari` from before `games score` rejects it as a usage error.
  { code: 1, expected: "unsupported" },
  { code: 2, expected: "signedOut" },
  { code: 4, expected: "unreachable" },
] as const)(
  "answers exit $code from the post as $expected, without a board",
  ({ code, expected }) =>
    Effect.gen(function* () {
      const billiards = yield* AriBilliards.AriBilliards;
      assert.deepEqual(yield* billiards.run({ elapsedMs: 200_000, runId: "r" }), {
        state: expected,
        rank: null,
        entries: [],
      });
    }).pipe(
      Effect.provide(
        withAri((command) => (command === "games score" ? answer(code, "") : answer(1, ""))),
      ),
    ),
);

it.effect("keeps the post's rank when the board cannot be read", () =>
  Effect.gen(function* () {
    const billiards = yield* AriBilliards.AriBilliards;
    assert.deepEqual(yield* billiards.run({ elapsedMs: 200_000, runId: "r" }), {
      state: "ok",
      rank: 4,
      entries: [],
    });
  }).pipe(
    Effect.provide(
      withAri((command) =>
        command === "games score"
          ? answer(0, JSON.stringify({ rank: 4 }))
          : command === "games show"
            ? answer(4, "")
            : answer(1, ""),
      ),
    ),
  ),
);

it.effect("reads the board without posting, for a look before the break", () => {
  const asked: Array<string> = [];
  return Effect.gen(function* () {
    const billiards = yield* AriBilliards.AriBilliards;
    assert.deepEqual(yield* billiards.board, {
      state: "ok",
      rank: null,
      entries: [{ rank: 1, name: "Anna", elapsedMs: 65_488, isOwn: false }],
    });
    assert.deepEqual(asked, ["games show"]);
  }).pipe(
    Effect.provide(
      withAri((command) => {
        asked.push(command);
        return command === "games show"
          ? answer(
              0,
              JSON.stringify({
                board: {
                  rows: [{ rank: 1, playerName: "Anna", score: 3_534_512, isOwn: false }],
                  own: null,
                },
              }),
            )
          : answer(1, "");
      }),
    ),
  );
});

it.effect.each([
  { code: 2, expected: "signedOut" },
  { code: 4, expected: "unreachable" },
] as const)("answers exit $code from the board read as $expected", ({ code, expected }) =>
  Effect.gen(function* () {
    const billiards = yield* AriBilliards.AriBilliards;
    assert.deepEqual(yield* billiards.board, { state: expected, rank: null, entries: [] });
  }).pipe(Effect.provide(withAri(() => answer(code, "")))),
);
