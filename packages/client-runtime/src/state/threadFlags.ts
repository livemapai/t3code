/** A thread carries at most one flag, stored as a `flag:<name>` thread tag. */
export const THREAD_FLAGS = ["urgent", "later", "working"] as const;
export type ThreadFlag = (typeof THREAD_FLAGS)[number];

export const THREAD_FLAG_LABELS: Record<ThreadFlag, string> = {
  urgent: "Urgent",
  later: "Later",
  working: "Working on it",
};

export const threadFlagTag = (flag: ThreadFlag): string => `flag:${flag}`;

export function threadFlagOf(tags: ReadonlyArray<string> | undefined): ThreadFlag | null {
  if (tags === undefined) return null;
  return THREAD_FLAGS.find((flag) => tags.includes(threadFlagTag(flag))) ?? null;
}

/** A sidebar filter on flags: one flag, or `any` for every flagged thread. */
export type ThreadFlagFilter = ThreadFlag | "any";

export function matchesThreadFlagFilter(
  tags: ReadonlyArray<string> | undefined,
  filter: ThreadFlagFilter | null,
): boolean {
  if (filter === null) return true;
  const flag = threadFlagOf(tags);
  return filter === "any" ? flag !== null : flag === filter;
}

/** Sidebar order of the flag sections; `null` is unflagged. Later sits last so it doesn't pull focus. */
const THREAD_FLAG_SECTION_ORDER = [
  "urgent",
  "working",
  null,
  "later",
] as const satisfies ReadonlyArray<ThreadFlag | null>;

/** Section headers. "In progress" because the sidebar's "Working" shelf means an agent is running. */
export const THREAD_FLAG_SECTION_LABELS: Record<ThreadFlag | "none", string> = {
  urgent: "Urgent",
  working: "In progress",
  later: "Later",
  none: "Other",
};

export interface ThreadFlagGroup<T> {
  readonly flag: ThreadFlag | null;
  readonly threads: T[];
}

/**
 * Splits threads into flag sections, in section order, keeping each thread's
 * order within its section. Empty sections are left out.
 */
export function groupThreadsByFlag<T>(
  threads: ReadonlyArray<T>,
  tagsOf: (thread: T) => ReadonlyArray<string> | undefined,
  groupOf?: (thread: T) => string | undefined,
): ThreadFlagGroup<T>[] {
  const blocks: T[][] = [];
  const groups = new Map<string, T[]>();
  for (const thread of threads) {
    const id = groupOf?.(thread);
    const existing = id === undefined ? undefined : groups.get(id);
    if (existing) existing.push(thread);
    else {
      const block = [thread];
      blocks.push(block);
      if (id !== undefined) groups.set(id, block);
    }
  }
  const byFlag = new Map<ThreadFlag | null, T[]>();
  // An explicit group belongs to its first member's flag section, so its heading moves one block.
  for (const block of blocks) {
    const flag = threadFlagOf(tagsOf(block[0]!));
    const section = byFlag.get(flag);
    if (section) section.push(...block);
    else byFlag.set(flag, [...block]);
  }
  return THREAD_FLAG_SECTION_ORDER.flatMap((flag) => {
    const group = byFlag.get(flag);
    return group ? [{ flag, threads: group }] : [];
  });
}
