import { applyShellStreamThreadPatch } from "@t3tools/client-runtime/state/shell";
import { presentThreadShell } from "@t3tools/client-runtime/state/models";
import { effectiveSnoozed } from "@t3tools/client-runtime/state/thread-settled";
import {
  pendingSubagentRequestsByThread,
  type RolledUpRequest,
} from "@t3tools/client-runtime/state/threads";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationProjectShell } from "@t3tools/contracts/orchestrationProject";
import {
  type OrchestrationV2ShellStreamItem,
  type OrchestrationV2ShellThreadStatus,
  type OrchestrationV2ThreadShell,
  isListedThreadLineage,
} from "@t3tools/contracts/orchestrationV2";
import { backgroundWorkHoldsCompletion } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import * as DateTime from "effect/DateTime";

/** Listed in this order: what waits on the user first, plain progress last. */
export type MenuBarThreadStatus = "approval" | "input" | "failed" | "completed" | "running";

const STATUS_RANK: Record<MenuBarThreadStatus, number> = {
  approval: 0,
  input: 0,
  failed: 1,
  completed: 2,
  running: 3,
};

const THREADS_PER_PROJECT = 5;
const THREADS_TOTAL = 20;

/** The local server's shell, as much of it as the menu reads. */
export interface MenuBarShell {
  readonly projects: Map<ProjectId, OrchestrationProjectShell>;
  readonly threads: Map<ThreadId, OrchestrationV2ThreadShell>;
}

export const emptyMenuBarShell = (): MenuBarShell => ({ projects: new Map(), threads: new Map() });

export function applyShellItem(shell: MenuBarShell, item: OrchestrationV2ShellStreamItem): boolean {
  switch (item.kind) {
    case "snapshot":
      // Marked snapshots only refresh repository identities, which the menu does not use.
      if (item.resolvedRepositoryIdentityRoots !== undefined) return false;
      shell.projects.clear();
      shell.threads.clear();
      for (const thread of item.snapshot.threads) shell.threads.set(thread.id, thread);
      for (const project of item.snapshot.projects) shell.projects.set(project.id, project);
      return true;
    case "project.updated":
      shell.projects.set(item.project.id, item.project);
      return true;
    case "project.removed":
      return shell.projects.delete(item.projectId);
    case "thread.updated":
      if (item.location !== "active") return shell.threads.delete(item.thread.id);
      shell.threads.set(item.thread.id, item.thread);
      return true;
    case "thread.patched": {
      if (item.location !== "active") return shell.threads.delete(item.threadId);
      const existing = shell.threads.get(item.threadId);
      if (existing === undefined) return false;
      shell.threads.set(item.threadId, applyShellStreamThreadPatch(existing, item.patch));
      return true;
    }
    case "cursor":
      return false;
    case "thread.removed":
      return item.location === "active" && shell.threads.delete(item.threadId);
    case "synchronized":
    case "snapshot-required":
      return false;
  }
}

const LIVE_STATUSES: Partial<Record<OrchestrationV2ShellThreadStatus, true>> = {
  queued: true,
  preparing: true,
  starting: true,
  running: true,
  waiting: true,
};

const millis = (value: DateTime.Utc | null | undefined) =>
  value == null ? null : DateTime.toEpochMillis(value);

type RequestStatus = "approval" | "input";

// Sign-in refreshes are not a question for the user; the sidebar does not count them either.
function requestStatus(thread: OrchestrationV2ThreadShell): RequestStatus | null {
  const kind = thread.pendingRuntimeRequest?.kind;
  if (kind === undefined || kind === "auth_refresh") return null;
  return kind === "user_input" ? "input" : "approval";
}

/** Null for a settled thread: nothing runs, nothing waits on the user, nothing new to read. */
function threadStatus(
  thread: OrchestrationV2ThreadShell,
  subagentRequest: RolledUpRequest | null,
): MenuBarThreadStatus | null {
  const request = requestStatus(thread);
  if (request === "approval" || subagentRequest === "approval") return "approval";
  if (request === "input" || subagentRequest !== null) return "input";
  const runtimeStatus = thread.activityRunStatus ?? thread.status;
  const waitingForBackground =
    thread.status !== "failed" &&
    backgroundWorkHoldsCompletion(thread.pendingBackgroundTasks ?? []);
  if (waitingForBackground || (runtimeStatus === "running" && thread.blockedOnThreadWait === true))
    return null;
  if (LIVE_STATUSES[runtimeStatus] === true) return "running";
  if (thread.latestRunId === null) return null;
  const lastVisitedAt = millis(thread.lastVisitedAt);
  // Older shells without a completion time date a finished run by the shell's last change.
  const completedAt =
    thread.latestRunCompletedAt === undefined
      ? millis(thread.updatedAt)
      : millis(thread.latestRunCompletedAt);
  if (thread.status === "failed") {
    const failedAt =
      completedAt ?? millis(thread.latestRunStartedAt) ?? millis(thread.latestRunRequestedAt);
    return lastVisitedAt === null || failedAt === null || failedAt > lastVisitedAt
      ? "failed"
      : null;
  }
  // As in the sidebar: a never-opened thread has nothing it was last seen without.
  if (thread.status !== "idle" && thread.status !== "completed") return null;
  return lastVisitedAt !== null && completedAt !== null && completedAt > lastVisitedAt
    ? "completed"
    : null;
}

export interface MenuBarThreadRow {
  readonly threadId: ThreadId;
  readonly title: string;
  readonly status: MenuBarThreadStatus;
}

export interface MenuBarThreadGroup {
  readonly projectId: ProjectId;
  readonly title: string;
  readonly threads: ReadonlyArray<MenuBarThreadRow>;
}

/**
 * Unsettled listed threads, most urgent first and then most recently changed, capped per project
 * and in total. Projects keep the order of their first thread. A subagent's question is its root's.
 */
export function menuBarThreadView(
  shell: MenuBarShell,
  environmentId: EnvironmentId,
  now: DateTime.Utc,
): { readonly groups: ReadonlyArray<MenuBarThreadGroup>; readonly nextWakeAt: number | null } {
  const subagentRequests = pendingSubagentRequestsByThread([...shell.threads.values()]);
  const nowIso = DateTime.formatIso(now);
  const nowMs = DateTime.toEpochMillis(now);
  let nextWakeAt: number | null = null;

  const candidates: Array<{
    readonly thread: OrchestrationV2ThreadShell;
    readonly status: MenuBarThreadStatus;
    readonly changedAt: number;
  }> = [];
  for (const thread of shell.threads.values()) {
    if (!isListedThreadLineage(thread.lineage) || !shell.projects.has(thread.projectId)) continue;
    if (thread.settledOverride === "settled") continue;
    const subagentRequest = subagentRequests.get(thread.id) ?? null;
    const status = threadStatus(thread, subagentRequest);
    if (status === null) continue;
    const snoozedUntil = millis(thread.snoozedUntil);
    if (snoozedUntil !== null && snoozedUntil > nowMs) {
      const presented = presentThreadShell(
        environmentId,
        thread,
        subagentRequest === "user_only_input" ? "user_input" : subagentRequest,
      );
      if (effectiveSnoozed(presented, { now: nowIso })) {
        nextWakeAt = Math.min(nextWakeAt ?? snoozedUntil, snoozedUntil);
        continue;
      }
    }
    candidates.push({ thread, status, changedAt: DateTime.toEpochMillis(thread.updatedAt) });
  }
  candidates.sort(
    (left, right) =>
      STATUS_RANK[left.status] - STATUS_RANK[right.status] || right.changedAt - left.changedAt,
  );

  const groups = new Map<ProjectId, Array<MenuBarThreadRow>>();
  let total = 0;
  for (const { thread, status } of candidates) {
    if (total === THREADS_TOTAL) break;
    let rows = groups.get(thread.projectId);
    if (rows === undefined) {
      rows = [];
      groups.set(thread.projectId, rows);
    }
    if (rows.length === THREADS_PER_PROJECT) continue;
    rows.push({ threadId: thread.id, title: thread.title, status });
    total += 1;
  }
  return {
    groups: Array.from(groups, ([projectId, threads]) => ({
      projectId,
      title: shell.projects.get(projectId)!.title,
      threads,
    })),
    nextWakeAt,
  };
}

export function sameThreadGroups(
  left: ReadonlyArray<MenuBarThreadGroup>,
  right: ReadonlyArray<MenuBarThreadGroup>,
): boolean {
  return (
    left.length === right.length &&
    left.every((group, index) => {
      const other = right[index]!;
      return (
        group.projectId === other.projectId &&
        group.title === other.title &&
        group.threads.length === other.threads.length &&
        group.threads.every((row, rowIndex) => {
          const otherRow = other.threads[rowIndex]!;
          return (
            row.threadId === otherRow.threadId &&
            row.title === otherRow.title &&
            row.status === otherRow.status
          );
        })
      );
    })
  );
}
