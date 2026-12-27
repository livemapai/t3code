import {
  ARI_BILLIARDS_MAX_MS,
  type AriBilliardsBoard,
  type AriBilliardsEntry,
  type AriBilliardsRunInput,
} from "@t3tools/contracts/ari";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as AriClient from "./AriClient.ts";
import * as AriTeam from "./AriTeam.ts";

/** The registry id in the Ari games API (frontend apps/api/src/modules/games/registry.ts). */
const BILLIARDS_GAME_ID = "ari_code_billiards";
const BOARD_ROWS = 10;
const NAME_MAX = 32;

/**
 * The board ranks the highest score first, so a race time goes in as `hour - ms` and the
 * fastest clear leads, as Ari Trackrider stores its laps. Boards decode it the same way
 * (frontend packages/widget-runtime/src/game-score-format.ts).
 */
export const encodeBilliardsScore = (elapsedMs: number) =>
  ARI_BILLIARDS_MAX_MS - Math.max(0, Math.min(ARI_BILLIARDS_MAX_MS, Math.round(elapsedMs)));
export const decodeBilliardsScore = (score: number) =>
  Math.max(0, ARI_BILLIARDS_MAX_MS - Math.round(score));

const decodeSubmitted = Schema.decodeOption(
  Schema.fromJsonString(Schema.Struct({ rank: Schema.Number })),
);
const Row = Schema.Struct({
  rank: Schema.Number,
  playerName: Schema.NullOr(Schema.String),
  score: Schema.Number,
  isOwn: Schema.Boolean,
});
const decodeRow = Schema.decodeUnknownOption(Row);
const decodeShow = Schema.decodeOption(
  Schema.fromJsonString(
    Schema.Struct({
      board: Schema.NullOr(
        Schema.Struct({
          rows: Schema.Array(Schema.Unknown),
          own: Schema.NullOr(Schema.Struct({ rank: Schema.Number })),
        }),
      ),
    }),
  ),
);

/** `ari games show --json`: the board's rows as times, or null when it is not that shape. */
export function decodeBilliardsBoard(
  text: string,
): { readonly entries: ReadonlyArray<AriBilliardsEntry>; readonly rank: number | null } | null {
  const shown = decodeShow(text);
  if (Option.isNone(shown) || shown.value.board === null) return null;
  const { rows, own } = shown.value.board;
  return {
    // A malformed row drops alone, so one bad entry never hides the board.
    entries: rows.flatMap((row) =>
      Option.match(decodeRow(row), {
        onNone: () => [],
        onSome: (entry) => [
          {
            rank: entry.rank,
            name: entry.playerName?.trim().slice(0, NAME_MAX) || null,
            elapsedMs: decodeBilliardsScore(entry.score),
            isOwn: entry.isOwn,
          },
        ],
      }),
    ),
    rank: own?.rank ?? null,
  };
}

/** The first word of the person's name in Ari, the name the board shows when they chose none. */
export function billiardsPlayerName(fullName: string | undefined): string | null {
  const first = fullName?.trim().split(/\s+/)[0]?.slice(0, NAME_MAX);
  // `ari` reads a leading dash as a flag.
  return first && !first.startsWith("-") ? first : null;
}

export class AriBilliards extends Context.Service<
  AriBilliards,
  {
    /** Reads the team board without posting anything, for a look before the break. */
    readonly board: Effect.Effect<AriBilliardsBoard>;
    /** Posts a cleared table to the team board, then reads the board with this run on it. */
    readonly run: (input: AriBilliardsRunInput) => Effect.Effect<AriBilliardsBoard>;
  }
>()("t3/ari/AriBilliards") {}

const make = Effect.gen(function* () {
  const client = yield* AriClient.AriClient;
  const team = yield* AriTeam.AriTeam;

  const board = client.run(["games", "show", BILLIARDS_GAME_ID, `--board=${BOARD_ROWS}`]).pipe(
    Effect.map((text): AriBilliardsBoard => {
      const read = decodeBilliardsBoard(text);
      // An answer without a board is an `ari` or an API that does not know this game yet.
      return read === null
        ? { state: "unsupported", rank: null, entries: [] }
        : { state: "ok", ...read };
    }),
    Effect.catchTags({
      AriReadError: (error) =>
        Effect.succeed<AriBilliardsBoard>({ state: error.state, rank: null, entries: [] }),
    }),
    Effect.withSpan("AriBilliards.board"),
  );

  const run = Effect.fn("AriBilliards.run")(function* (input: AriBilliardsRunInput) {
    const people = yield* team.read;
    const name = billiardsPlayerName(people.people.find((person) => person.self)?.name);
    const submitted = yield* client
      .run([
        "games",
        "score",
        BILLIARDS_GAME_ID,
        String(encodeBilliardsScore(input.elapsedMs)),
        `--run=ari-code-${input.runId}`,
        ...(name === null ? [] : [`--name=${name}`]),
      ])
      .pipe(
        Effect.map((text) => {
          const rank = Option.getOrNull(Option.map(decodeSubmitted(text), (r) => r.rank));
          // An answer without a rank is an `ari` that does not know this command.
          return rank === null
            ? { state: "unsupported" as const, rank: null }
            : { state: "ok" as const, rank };
        }),
        Effect.catchTags({
          AriReadError: (error) => Effect.succeed({ state: error.state, rank: null }),
        }),
      );
    if (submitted.rank === null) {
      return { state: submitted.state, rank: null, entries: [] } satisfies AriBilliardsBoard;
    }
    const { rank } = submitted;
    // The run is in; a board that cannot be read still leaves its rank to show.
    const read = yield* board;
    return {
      state: "ok",
      rank: read.rank ?? rank,
      entries: read.entries,
    } satisfies AriBilliardsBoard;
  });

  return AriBilliards.of({ board, run });
});

export const layer = Layer.effect(AriBilliards, make);
