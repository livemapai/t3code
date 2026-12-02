import {
  type OrchestrationProjectShell,
  type OrchestrationV2ThreadShell,
  ProjectId,
  ProviderInstanceId,
  RunId,
  RuntimeRequestId,
  ThreadId,
} from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";

import {
  applyShellItem,
  emptyMenuBarShell,
  type MenuBarShell,
  menuBarThreadGroups,
} from "./menuBarThreads.ts";

const at = (minute: number) =>
  DateTime.makeUnsafe(`2026-12-01T10:${String(minute).padStart(2, "0")}:00.000Z`);

const project = (id: string): OrchestrationProjectShell => ({
  id: ProjectId.make(id),
  title: `Project ${id}`,
  workspaceRoot: `/work/${id}`,
  repositoryIdentity: null,
  defaultModelSelection: null,
  scripts: [],
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
});

const provider = ProviderInstanceId.make("codex");

const thread = (
  id: string,
  overrides: Partial<OrchestrationV2ThreadShell> = {},
): OrchestrationV2ThreadShell => ({
  id: ThreadId.make(id),
  projectId: ProjectId.make("a"),
  title: id,
  providerInstanceId: provider,
  modelSelection: { instanceId: provider, model: "gpt-5.4" },
  runtimeMode: "full-access",
  interactionMode: "default",
  branch: null,
  worktreePath: null,
  activeProviderThreadId: null,
  lineage: { rootThreadId: ThreadId.make(id), parentThreadId: null, relationshipToParent: null },
  forkedFrom: null,
  createdBy: "user",
  creationSource: "web",
  latestRunId: null,
  activeRunId: null,
  status: "idle",
  pendingRuntimeRequest: null,
  latestVisibleMessage: null,
  latestUserMessageAt: null,
  hasActionableProposedPlan: false,
  itemCount: 0,
  visibleItemCount: 0,
  createdAt: at(0),
  updatedAt: at(0),
  archivedAt: null,
  settledOverride: null,
  settledAt: null,
  lastVisitedAt: null,
  deletedAt: null,
  ...overrides,
});

const run = { latestRunId: RunId.make("run") };
const running = (id: string, minute = 0, projectId = "a") =>
  thread(id, {
    ...run,
    status: "running",
    updatedAt: at(minute),
    projectId: ProjectId.make(projectId),
  });
const request = (kind: "command" | "user_input" | "auth_refresh") => ({
  id: RuntimeRequestId.make(`request-${kind}`),
  kind,
  createdAt: at(1),
});

const shellOf = (
  projects: ReadonlyArray<OrchestrationProjectShell>,
  threads: ReadonlyArray<OrchestrationV2ThreadShell>,
): MenuBarShell => {
  const shell = emptyMenuBarShell();
  applyShellItem(shell, {
    kind: "snapshot",
    snapshot: { schemaVersion: 1, snapshotSequence: 1, projects, threads, archivedThreads: [] },
  });
  return shell;
};

const listed = (shell: MenuBarShell) =>
  menuBarThreadGroups(shell).map((group) => ({
    project: group.title,
    threads: group.threads.map((row) => `${row.threadId}:${row.status}`),
  }));

describe("menuBarThreadGroups", () => {
  it("lists only threads that run, wait on the user, or finished since they were opened", () => {
    const shell = shellOf(
      [project("a"), project("b")],
      [
        thread("never-ran"),
        thread("read", {
          ...run,
          status: "completed",
          latestRunCompletedAt: at(2),
          lastVisitedAt: at(3),
        }),
        thread("unread", {
          ...run,
          status: "idle",
          latestRunCompletedAt: at(4),
          lastVisitedAt: at(3),
        }),
        thread("interrupted", {
          ...run,
          status: "interrupted",
          latestRunCompletedAt: at(4),
          lastVisitedAt: at(3),
        }),
        thread("failed-seen", {
          ...run,
          status: "failed",
          latestRunCompletedAt: at(2),
          lastVisitedAt: at(3),
        }),
        thread("failed-new", {
          ...run,
          status: "failed",
          latestRunCompletedAt: at(4),
          lastVisitedAt: at(3),
        }),
        thread("signing-in", { pendingRuntimeRequest: request("auth_refresh") }),
        thread("asks", { ...run, status: "waiting", pendingRuntimeRequest: request("user_input") }),
        thread("approves", {
          ...run,
          status: "waiting",
          pendingRuntimeRequest: request("command"),
        }),
        thread("works", {
          ...run,
          status: "idle",
          activityRunStatus: "running",
          projectId: ProjectId.make("b"),
        }),
        thread("subagent", {
          ...run,
          status: "waiting",
          pendingRuntimeRequest: request("command"),
          lineage: {
            rootThreadId: ThreadId.make("parent"),
            parentThreadId: ThreadId.make("parent"),
            relationshipToParent: "subagent",
          },
        }),
        thread("parent", { ...run, status: "running", updatedAt: at(5) }),
      ],
    );

    expect(listed(shell)).toEqual([
      {
        project: "Project a",
        threads: [
          "parent:approval",
          "asks:input",
          "approves:approval",
          "failed-new:failed",
          "unread:completed",
        ],
      },
      { project: "Project b", threads: ["works:running"] },
    ]);
  });

  it("groups by project in the order of each project's most urgent thread", () => {
    const shell = shellOf(
      [project("a"), project("b")],
      [
        running("a-old", 1),
        running("a-new", 3),
        thread("b-asks", {
          ...run,
          status: "waiting",
          projectId: ProjectId.make("b"),
          pendingRuntimeRequest: request("user_input"),
        }),
        running("b-runs", 9, "b"),
      ],
    );

    expect(listed(shell)).toEqual([
      { project: "Project b", threads: ["b-asks:input", "b-runs:running"] },
      { project: "Project a", threads: ["a-new:running", "a-old:running"] },
    ]);
  });

  it("keeps five threads per project and twenty in all", () => {
    const projects = ["a", "b", "c", "d", "e"].map(project);
    // Seven threads in each project; earlier projects changed more recently.
    const threads = projects.flatMap((each, projectIndex) =>
      Array.from({ length: 7 }, (_, index) =>
        running(`${each.id}${index}`, 50 - projectIndex * 7 - index, each.id),
      ),
    );

    const groups = menuBarThreadGroups(shellOf(projects, threads));

    expect(groups.map((group) => group.projectId)).toEqual(["a", "b", "c", "d"]);
    expect(groups.every((group) => group.threads.length === 5)).toBe(true);
    expect(groups[0]!.threads.map((row) => row.threadId)).toEqual(["a0", "a1", "a2", "a3", "a4"]);
  });

  it("follows threads that change, leave, or get archived after the snapshot", () => {
    const shell = shellOf([project("a")], [running("stays", 1), running("goes", 2)]);
    applyShellItem(shell, {
      kind: "thread.updated",
      sequence: 2,
      location: "active",
      thread: running("new", 3),
    });
    applyShellItem(shell, {
      kind: "thread.removed",
      sequence: 3,
      location: "active",
      threadId: ThreadId.make("goes"),
    });
    applyShellItem(shell, {
      kind: "thread.updated",
      sequence: 4,
      location: "archive",
      thread: running("stays", 4),
    });
    // Repository identity refreshes carry some projects and no threads; they replace nothing.
    applyShellItem(shell, {
      kind: "snapshot",
      snapshot: {
        schemaVersion: 1,
        snapshotSequence: 4,
        projects: [{ ...project("a"), title: "Renamed" }],
        threads: [],
        archivedThreads: [],
      },
      resolvedRepositoryIdentityRoots: ["/work/a"],
    });

    expect(listed(shell)).toEqual([{ project: "Renamed", threads: ["new:running"] }]);
  });
});
