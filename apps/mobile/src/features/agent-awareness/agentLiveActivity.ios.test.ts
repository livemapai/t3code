import { expect, it, vi } from "vite-plus/test";

import type { AgentActivityProps } from "../../widgets/AgentActivity";

const start = vi.hoisted(() => vi.fn());
vi.mock("../../widgets/AgentActivity", () => ({ default: { start } }));

import { startAgentLiveActivity } from "./agentLiveActivity.ios";

it("launches a blocking request above voice and routes into its own environment", () => {
  const running = {
    environmentId: "local",
    threadId: "old",
    phase: "running",
    modelTitle: "",
    projectTitle: "Project",
    threadTitle: "First",
    updatedAt: "",
    status: "Working",
    deepLink: "/threads/local/old",
  } as const;
  const waiting = {
    ...running,
    environmentId: "remote",
    threadId: "task:2",
    phase: "waiting_for_approval",
    deepLink: "/threads/remote/task%3A2",
  } as const;
  const working: AgentActivityProps = {
    activeCount: 1,
    title: "T3 Code",
    subtitle: "",
    updatedAt: "",
    activities: [running],
  };
  const needsApproval = { ...working, activities: [running, waiting] };
  const expires = new Date(5000);
  startAgentLiveActivity(working, expires);
  startAgentLiveActivity(needsApproval, expires);
  expect(start.mock.calls).toEqual([
    [working, "t3code://threads/local/old", expires, 0],
    [needsApproval, "t3code://threads/remote/task%3A2", expires, 100],
  ]);
});
