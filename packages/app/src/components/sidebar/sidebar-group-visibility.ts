import type { SidebarStateBucket } from "@/hooks/sidebar-workspaces-view-model";
import type { ActiveWorkspaceSelection } from "@/stores/last-workspace-selection";
import { type SidebarWorkspaceNesting, workspaceKeyFor } from "./sidebar-workspace-nesting";

export interface SidebarGroupItem {
  serverId: string;
  workspaceId: string;
}

export interface SidebarGroupVisibilityInput<T> {
  items: readonly T[];
  /** "Show more" revealed the rows past the limit. */
  expanded: boolean;
  /** The container is folded to its header. */
  collapsed: boolean;
  policy: SidebarGroupVisibilityPolicy<T>;
  /** The workspace the group's rows highlight as selected. Null when no row can be selected. */
  selection: ActiveWorkspaceSelection | null;
  /**
   * Which rows are child workspaces drawn under the row before them. A parent and its children
   * are shown, hidden and pulled up together, so a child never shows without its parent and an
   * expanded parent never shows without its children.
   */
  nesting?: ReadonlyMap<string, SidebarWorkspaceNesting>;
}

export interface SidebarGroupVisibility<T> {
  /**
   * The open workspace when the limit or a collapsed header would hide it. Rendered before
   * `visibleItems`, out of group order, outside any drag list. Never also present in
   * `visibleItems`. When the open workspace is nested, this is its parent, and the parent's
   * children open `visibleItems` so they render directly under it.
   */
  leadingItem: T | null;
  visibleItems: T[];
  canToggle: boolean;
  /** How many rows "Show more" reveals. */
  hiddenCount: number;
}

export type SidebarGroupVisibilityPolicy<T> =
  | { kind: "pinned" }
  | { kind: "workspaces"; getStatusBucket: (item: T) => SidebarStateBucket };

// A placement can outrun its entry: a retained sidebar that is inactive (compact layout with the
// sidebar closed) or still waiting for sessions keeps an empty entry map. A missing entry renders
// no row, so it counts as Done and claims no slot past the limit.
export function createWorkspaceVisibilityPolicy<T extends { workspaceKey: string }>(
  entriesByKey: ReadonlyMap<string, { statusBucket: SidebarStateBucket }>,
): SidebarGroupVisibilityPolicy<T> {
  return {
    kind: "workspaces",
    getStatusBucket: (item) => entriesByKey.get(item.workspaceKey)?.statusBucket ?? "done",
  };
}

function isOpenWorkspace(
  item: SidebarGroupItem,
  selection: ActiveWorkspaceSelection | null,
): boolean {
  return (
    selection !== null &&
    item.serverId === selection.serverId &&
    item.workspaceId === selection.workspaceId
  );
}

/**
 * The row a collapsed container keeps under its header: the open workspace's, when it is one of
 * the container's, so you can still see where you are. Pinned, Workspaces, a project or status
 * group and Archived all fold through here.
 */
export function selectCollapsedRow<T extends SidebarGroupItem>(
  items: readonly T[],
  selection: ActiveWorkspaceSelection | null,
): T | null {
  return items.find((item) => isOpenWorkspace(item, selection)) ?? null;
}

export function selectSidebarGroupVisibility<T extends SidebarGroupItem>(
  input: SidebarGroupVisibilityInput<T>,
): SidebarGroupVisibility<T> {
  const { items, expanded, policy, selection } = input;
  if (input.collapsed) {
    return {
      leadingItem: selectCollapsedRow(items, selection),
      visibleItems: [],
      canToggle: false,
      hiddenCount: 0,
    };
  }
  const limit = policy.kind === "pinned" ? 20 : 7;
  const baseline: T[] = [];
  let leadingUnit: T[] | null = null;
  let hiddenCount = 0;

  // A unit is a row and the nested child rows drawn under it. Its first row's position decides
  // whether it is within the limit; the children ride along.
  let index = 0;
  for (const unit of groupNestedUnits(items, input.nesting)) {
    const inBaseline =
      index < limit ||
      (policy.kind === "workspaces" &&
        unit.some((item) => policy.getStatusBucket(item) !== "done"));
    index += unit.length;
    if (inBaseline) {
      baseline.push(...unit);
    } else if (leadingUnit === null && unit.some((item) => isOpenWorkspace(item, selection))) {
      leadingUnit = unit;
    } else {
      hiddenCount += unit.length;
    }
  }
  const canToggle = hiddenCount > 0;

  if (expanded || !canToggle) {
    return { leadingItem: null, visibleItems: items.slice(), canToggle, hiddenCount };
  }

  if (leadingUnit === null) {
    return { leadingItem: null, visibleItems: baseline, canToggle, hiddenCount };
  }
  const [leadingItem, ...leadingChildren] = leadingUnit;
  return {
    leadingItem: leadingItem ?? null,
    visibleItems: leadingChildren.length > 0 ? [...leadingChildren, ...baseline] : baseline,
    canToggle,
    hiddenCount,
  };
}

/** Splits `items` into each top-level row followed by the child rows nested under it. */
function groupNestedUnits<T extends SidebarGroupItem>(
  items: readonly T[],
  nesting: ReadonlyMap<string, SidebarWorkspaceNesting> | undefined,
): T[][] {
  if (!nesting || nesting.size === 0) return items.map((item) => [item]);
  const units: T[][] = [];
  for (const item of items) {
    const isChild = nesting.get(workspaceKeyFor(item.serverId, item.workspaceId))?.depth === 1;
    const current = units.at(-1);
    if (isChild && current) current.push(item);
    else units.push([item]);
  }
  return units;
}
