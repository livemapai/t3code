import AgentActivity, { type AgentActivityProps } from "../../widgets/AgentActivity";

export function dismissEndedAgentLiveActivities() {
  AgentActivity.dismissEnded();
}

export function getAgentLiveActivities() {
  return AgentActivity.getInstances();
}

export function startAgentLiveActivity(props: AgentActivityProps, staleDate?: Date) {
  const waiting = props.activities.find(
    (row) => row.phase === "waiting_for_approval" || row.phase === "waiting_for_input",
  );
  // Older widget extensions only read the URL supplied at start.
  const row = waiting ?? props.activities[0];
  const url =
    row?.environmentId && row.threadId
      ? `t3code://threads/${encodeURIComponent(row.environmentId)}/${encodeURIComponent(row.threadId)}`
      : "t3code://";
  return AgentActivity.start(props, url, staleDate, waiting ? 100 : 0);
}
