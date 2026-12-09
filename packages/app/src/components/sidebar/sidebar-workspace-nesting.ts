import type { SidebarStateBucket } from "@/hooks/sidebar-workspaces-view-model";
import { aggregateSidebarStateBuckets } from "@/utils/sidebar-agent-state";

/**
 * Nesting of child workspaces under the workspace whose agent created them.
 *
 * The daemon stamps `parentWorkspaceId` on a workspace an agent creates from another workspace.
 * The sidebar draws such a child directly under its parent, indented one level, wherever the
 * parent is drawn: the child leaves its own project (project grouping) or its own status group
 * (status grouping). Deeper descendants flatten under their top-level ancestor, so nesting is
 * never more than one level. A child whose parent is not drawn in the same list (archived,
 * filtered out, pinned, or on another host) stays where it would have been without nesting.
 */

/** What a row needs to know about its place in the nesting. */
export interface SidebarWorkspaceNesting {
  /** 1 for a child drawn under its parent, 0 for every other row. */
  depth: 0 | 1;
  /** The children drawn under this row (or hidden under it while collapsed). */
  childCount: number;
  /** The row's children are folded away. Only meaningful when `childCount > 0`. */
  collapsed: boolean;
  /** The most urgent status among the folded children, so a blocked child stays visible. */
  collapsedChildStatus: SidebarStateBucket | null;
}

export interface NestingSubject {
  workspaceKey: string;
}

/** Where a workspace nests. Everything that decides the order of the rows, and no status. */
export interface NestingLink {
  serverId: string;
  parentWorkspaceId?: string | null;
}

export interface NestingStatus {
  statusBucket: SidebarStateBucket;
}

export type NestingEntry = NestingLink & NestingStatus;

export interface NestWorkspaceListsResult<T> {
  lists: T[][];
  /** `collapsedChildStatus` is null throughout when the input carried links without statuses. */
  nesting: ReadonlyMap<string, SidebarWorkspaceNesting>;
  /** The children folded away under each collapsed parent. */
  hiddenChildKeys: HiddenChildKeys;
}

export type HiddenChildKeys = ReadonlyMap<string, readonly string[]>;

const EMPTY_NESTING: ReadonlyMap<string, SidebarWorkspaceNesting> = new Map();
const NO_HIDDEN_CHILDREN: HiddenChildKeys = new Map();

export function workspaceKeyFor(serverId: string, workspaceId: string): string {
  return `${serverId}:${workspaceId}`;
}

/**
 * The parent each drawn row nests under: its nearest ancestor that is drawn in `presentKeys` and
 * is itself not nested. Walking up from the nearest ancestor and keeping the topmost one that is
 * drawn flattens grandchildren under the top-level workspace. Cycles end the walk.
 */
export function resolveNestingParents(input: {
  presentKeys: ReadonlySet<string>;
  entriesByKey: ReadonlyMap<string, NestingLink>;
}): Map<string, string> {
  const { presentKeys, entriesByKey } = input;
  const parentOf = (key: string): string | null => {
    const entry = entriesByKey.get(key);
    if (!entry?.parentWorkspaceId) return null;
    const parentKey = workspaceKeyFor(entry.serverId, entry.parentWorkspaceId);
    return parentKey === key ? null : parentKey;
  };

  const resolved = new Map<string, string>();
  for (const key of presentKeys) {
    const seen = new Set<string>([key]);
    let topmost: string | null = null;
    let current = parentOf(key);
    while (current !== null && !seen.has(current)) {
      seen.add(current);
      if (presentKeys.has(current)) topmost = current;
      current = parentOf(current);
    }
    if (topmost !== null) resolved.set(key, topmost);
  }
  return resolved;
}

/**
 * Moves every drawn child directly after its parent, across all of `lists` (the projects of
 * project grouping, or the groups of status and ungrouped modes), and reports each row's nesting.
 *
 * Children keep the order they had relative to each other in the flattened input, so whatever
 * sort the mode applied still orders siblings. A collapsed parent's children are left out of the
 * lists entirely. Lists keep their positions even when nesting empties them; callers decide
 * whether an empty list is still drawn.
 */
export function nestWorkspaceLists<T extends NestingSubject>(input: {
  lists: readonly (readonly T[])[];
  entriesByKey: ReadonlyMap<string, NestingLink & Partial<NestingStatus>>;
  collapsedParentKeys: ReadonlySet<string>;
}): NestWorkspaceListsResult<T> {
  const { lists, entriesByKey, collapsedParentKeys } = input;
  const presentKeys = new Set<string>();
  for (const list of lists) for (const row of list) presentKeys.add(row.workspaceKey);

  const parents = resolveNestingParents({ presentKeys, entriesByKey });
  if (parents.size === 0) {
    return {
      lists: lists.map((list) => [...list]),
      nesting: EMPTY_NESTING,
      hiddenChildKeys: NO_HIDDEN_CHILDREN,
    };
  }

  const childrenByParent = new Map<string, T[]>();
  for (const list of lists) {
    for (const row of list) {
      const parentKey = parents.get(row.workspaceKey);
      if (parentKey === undefined) continue;
      const siblings = childrenByParent.get(parentKey);
      if (siblings) siblings.push(row);
      else childrenByParent.set(parentKey, [row]);
    }
  }

  const nesting = new Map<string, SidebarWorkspaceNesting>();
  const hiddenChildKeys = new Map<string, string[]>();
  const nestedLists = lists.map((list) => {
    const out: T[] = [];
    for (const row of list) {
      if (parents.has(row.workspaceKey)) continue;
      out.push(row);
      const children = childrenByParent.get(row.workspaceKey);
      if (!children) continue;
      const collapsed = collapsedParentKeys.has(row.workspaceKey);
      nesting.set(row.workspaceKey, {
        depth: 0,
        childCount: children.length,
        collapsed,
        collapsedChildStatus: null,
      });
      if (collapsed) {
        hiddenChildKeys.set(
          row.workspaceKey,
          children.map((child) => child.workspaceKey),
        );
      }
      for (const child of children) {
        nesting.set(child.workspaceKey, CHILD_NESTING);
        if (!collapsed) out.push(child);
      }
    }
    return out;
  });
  return {
    lists: nestedLists,
    nesting: withCollapsedChildStatus({ nesting, hiddenChildKeys, entriesByKey }),
    hiddenChildKeys,
  };
}

/** Fills in each collapsed parent's `collapsedChildStatus` from its hidden children. */
export function withCollapsedChildStatus(input: {
  nesting: ReadonlyMap<string, SidebarWorkspaceNesting>;
  hiddenChildKeys: HiddenChildKeys;
  entriesByKey: ReadonlyMap<string, Partial<NestingStatus>>;
}): ReadonlyMap<string, SidebarWorkspaceNesting> {
  if (input.hiddenChildKeys.size === 0) return input.nesting;
  const nesting = new Map(input.nesting);
  for (const [parentKey, childKeys] of input.hiddenChildKeys) {
    const row = nesting.get(parentKey);
    if (!row) continue;
    const collapsedChildStatus = worstStatus(childKeys, input.entriesByKey);
    nesting.set(parentKey, { ...row, collapsedChildStatus });
  }
  return nesting;
}

/**
 * The parent links among `entriesByKey`, or `previous` while they are unchanged. The order of the
 * rows is computed from these, so a status change alone never reorders or rebuilds the list.
 */
export function reuseNestingLinks(
  previous: ReadonlyMap<string, NestingLink>,
  entriesByKey: ReadonlyMap<string, NestingLink>,
): ReadonlyMap<string, NestingLink> {
  const next = new Map<string, NestingLink>();
  let changed = false;
  for (const [key, { serverId, parentWorkspaceId }] of entriesByKey) {
    if (!parentWorkspaceId) continue;
    next.set(key, { serverId, parentWorkspaceId });
    const before = previous.get(key);
    changed ||= before?.serverId !== serverId || before.parentWorkspaceId !== parentWorkspaceId;
  }
  return changed || next.size !== previous.size ? next : previous;
}

const CHILD_NESTING: SidebarWorkspaceNesting = {
  depth: 1,
  childCount: 0,
  collapsed: false,
  collapsedChildStatus: null,
};

function worstStatus(
  workspaceKeys: readonly string[],
  entriesByKey: ReadonlyMap<string, Partial<NestingStatus>>,
): SidebarStateBucket | null {
  const buckets: SidebarStateBucket[] = [];
  for (const key of workspaceKeys) {
    const bucket = entriesByKey.get(key)?.statusBucket;
    if (bucket) buckets.push(bucket);
  }
  return buckets.length > 0 ? aggregateSidebarStateBuckets(buckets) : null;
}
