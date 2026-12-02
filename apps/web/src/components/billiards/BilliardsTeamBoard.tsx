import { useAtomValue } from "@effect/atom-react";
import {
  ARI_BILLIARDS_MAX_MS,
  type AriBilliardsBoard,
  type EnvironmentId,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import { useEffect, useState } from "react";

import { ariBilliardsEnvironment } from "../../state/ari";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatClock } from "./billiardsHud";
import type { BilliardsRun } from "./billiardsRecords";

const SHOWN_ROWS = 5;
/** One post per run, whatever re-renders or remounts the end screen. */
const posted = new Map<string, Promise<AriBilliardsBoard>>();
const CHALK_DIM = "rgba(236, 233, 222, 0.55)";
const CHALK_YELLOW = "#ffe08a";

/** The run's id for the board: its finish time, so posting the same run again counts once. */
function billiardsRunId(run: BilliardsRun): string {
  return Date.parse(run.finishedAt).toString(36);
}

/**
 * The team's best clears, under the end screen's own runs. Shown only when this connection may
 * use `ari`; the run goes to the board once, as the table is cleared.
 */
export function BilliardsTeamBoard({ run }: { readonly run: BilliardsRun }) {
  const environmentId = usePrimaryEnvironmentId();
  if (environmentId === null || run.totalMs > ARI_BILLIARDS_MAX_MS) return null;
  return <PermittedBoard environmentId={environmentId} run={run} />;
}

function PermittedBoard(props: {
  readonly environmentId: EnvironmentId;
  readonly run: BilliardsRun;
}) {
  const allowed = useAtomValue(ariBilliardsEnvironment.run.permissionAtom(props.environmentId));
  return allowed ? <PostedBoard key={props.run.finishedAt} {...props} /> : null;
}

type BoardState =
  | { readonly status: "posting" }
  | { readonly status: "done"; readonly board: AriBilliardsBoard };

function PostedBoard({
  environmentId,
  run,
}: {
  readonly environmentId: EnvironmentId;
  readonly run: BilliardsRun;
}) {
  const gt = useGT();
  const post = useAtomCommand(ariBilliardsEnvironment.run, { reportFailure: false });
  const [state, setState] = useState<BoardState>({ status: "posting" });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- posts this cleared table to the team board once, through `ari`
  useEffect(() => {
    let live = true;
    const runId = billiardsRunId(run);
    let board = posted.get(runId);
    if (board === undefined) {
      board = post({
        environmentId,
        input: { elapsedMs: Math.round(run.totalMs), runId },
      }).then((result): AriBilliardsBoard =>
        result._tag === "Success"
          ? result.value
          : { state: "unreachable", rank: null, entries: [] },
      );
      posted.set(runId, board);
      // A post that did not land is asked again the next time the board shows.
      void board.then((value) => {
        if (value.state !== "ok") posted.delete(runId);
      });
    }
    void board.then((value) => {
      if (live) setState({ status: "done", board: value });
    });
    return () => {
      live = false;
    };
  }, [environmentId, run, post]);

  const note = (text: string) => (
    <p className="mt-1.5 text-xs" style={{ color: CHALK_DIM }}>
      {text}
    </p>
  );
  const board = state.status === "done" ? state.board : null;

  return (
    <div className="mt-4 pt-3 text-left" style={{ borderTop: "1px dashed rgba(236,233,222,0.3)" }}>
      <p
        className="flex items-baseline justify-between text-xs font-semibold"
        style={{ color: CHALK_DIM }}
      >
        <span>{gt("Team board")}</span>
        {board?.rank ? (
          <span style={{ color: CHALK_YELLOW }}>{gt("You: #{rank}", { rank: board.rank })}</span>
        ) : null}
      </p>
      {board === null
        ? note(gt("Posting your time…"))
        : board.state === "signedOut"
          ? note(gt("Sign in to Ari to join the team board."))
          : board.state === "unavailable"
            ? note(gt("Install Ari to join the team board."))
            : board.state === "unreachable"
              ? note(gt("The team board could not be reached."))
              : board.state !== "ok"
                ? note(gt("The team board is not open yet. Update Ari and try again later."))
                : board.entries.length === 0
                  ? note(gt("Your time is in. The board will show it soon."))
                  : null}
      {board && board.entries.length > 0 ? (
        <ol className="mt-1.5 space-y-0.5 font-mono text-xs tabular-nums">
          {board.entries
            .filter((entry, index) => index < SHOWN_ROWS || entry.isOwn)
            .map((entry) => (
              <li
                key={entry.rank}
                className="flex items-center gap-2 rounded px-2 py-0.5"
                style={entry.isOwn ? { background: "rgba(236,233,222,0.12)" } : undefined}
              >
                <span className="w-5" style={{ color: CHALK_DIM }}>
                  {entry.rank}
                </span>
                <span className="min-w-0 flex-1 truncate font-sans">
                  {entry.name ?? gt("Name not shared")}
                </span>
                <span>{formatClock(entry.elapsedMs, true)}</span>
              </li>
            ))}
        </ol>
      ) : null}
    </div>
  );
}
