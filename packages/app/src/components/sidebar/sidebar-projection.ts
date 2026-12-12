import type { TFunction } from "i18next";
import { buildStatusGroups } from "@/hooks/sidebar-status-view-model";
import { sortUngroupedWorkspaces } from "@/hooks/sidebar-ungrouped-view-model";
import {
  splitPinnedSidebarGroups,
  type PinnedSidebarGroups,
  type PinnedSidebarKeys,
} from "@/hooks/use-sidebar-pins";
import type {
  SidebarProjectEntry,
  SidebarWorkspaceEntry,
} from "@/hooks/use-sidebar-workspaces-list";
import type { SidebarGroupMode } from "@/stores/sidebar-view-store";
import {
  resolveSidebarProjectIconTargets,
  type SidebarProjectIconTarget,
} from "@/utils/sidebar-project-row-model";
import {
  buildSidebarShortcutSections,
  type SidebarShortcutModel,
  type SidebarShortcutSection,
} from "@/utils/sidebar-shortcuts";
import { statusWorkspaceGroups, type SidebarWorkspaceGroup } from "./sidebar-labels";
import { resolveUngroupedSortForHosts, type SidebarSort } from "./sidebar-sort";
import {
  nestWorkspaceLists,
  type HiddenChildKeys,
  type NestingLink,
  type NestingStatus,
  type SidebarWorkspaceNesting,
} from "./sidebar-workspace-nesting";

const UNGROUPED_GROUP_KEY = "all";
const EMPTY_WORKSPACE_GROUPS: SidebarWorkspaceGroup[] = [];
const NO_COLLAPSED_PARENTS: ReadonlySet<string> = new Set();

export interface SidebarStructuralProjection {
  pinnedGroups: PinnedSidebarGroups;
  projectIconTargets: SidebarProjectIconTarget[];
}

export interface SidebarProjection {
  pinnedGroups: PinnedSidebarGroups;
  workspaceGroups: SidebarWorkspaceGroup[];
  /**
   * The project icons this projection needs fetched, keyed by `projectViewKey` — one per project,
   * whatever the mode groups by. It sits here rather than beside `useProjectIcons` in the list
   * because it is the same `projects` the rows above are projected from: a mode that renders a
   * row can only ever ask for an icon this list already covers. It used to be derived in the
   * list, under a `groupMode === "status"` gate written when status was the only mode that put
   * icons on rows.
   */
  projectIconTargets: SidebarProjectIconTarget[];
  shortcutModel: SidebarShortcutModel;
  /**
   * Each nested row's place under its parent workspace, keyed by `workspaceKey`. Rows absent
   * from the map are drawn at the top level with no children.
   */
  workspaceNesting: ReadonlyMap<string, SidebarWorkspaceNesting>;
}

export interface SidebarProjectionInput {
  projects: SidebarProjectEntry[];
  pinnedKeys: PinnedSidebarKeys;
  pinnedWorkspaceOrder: string[];
  workspaceEntriesByKey: ReadonlyMap<string, SidebarWorkspaceEntry>;
  projectNamesByViewKey: Map<string, string>;
  groupMode: SidebarGroupMode;
  workspaceSort: SidebarSort;
  /** False when a host predates the Created and Last prompt times. */
  workspaceSortSupported: boolean;
  pinnedCollapsed: boolean;
  /** The Workspaces section is folded to its header, so none of its rows are reachable. */
  workspacesCollapsed: boolean;
  collapsedProjectKeys: ReadonlySet<string>;
  collapsedWorkspaceGroupKeys: ReadonlySet<string>;
  /** Parent workspaces whose nested children are folded away. */
  collapsedParentWorkspaceKeys?: ReadonlySet<string>;
  t: TFunction;
}

export function buildSidebarStructuralProjection(input: {
  projects: SidebarProjectEntry[];
  pinnedKeys: PinnedSidebarKeys;
  pinnedWorkspaceOrder: string[];
}): SidebarStructuralProjection {
  return {
    pinnedGroups: splitPinnedSidebarGroups({
      projects: input.projects,
      keys: input.pinnedKeys,
      pinnedWorkspaceOrder: input.pinnedWorkspaceOrder,
    }),
    projectIconTargets: resolveSidebarProjectIconTargets(input.projects),
  };
}

export function buildSidebarWorkspaceGroups(input: {
  groupMode: SidebarGroupMode;
  pinnedKeys: PinnedSidebarKeys;
  workspaceEntriesByKey: ReadonlyMap<string, SidebarWorkspaceEntry>;
  projectNamesByViewKey: Map<string, string>;
  workspaceSort: SidebarSort;
  workspaceSortSupported: boolean;
  t: TFunction;
}): SidebarWorkspaceGroup[] {
  if (input.groupMode === "project") {
    return EMPTY_WORKSPACE_GROUPS;
  }
  const pinnedWorkspaceKeys = new Set(input.pinnedKeys.pinnedWorkspaceKeys);
  const unpinnedWorkspaces = Array.from(input.workspaceEntriesByKey.values()).filter(
    (workspace) => !pinnedWorkspaceKeys.has(workspace.workspaceKey),
  );
  // One switch decides both what the list groups by and what the keyboard shortcuts walk, so the
  // two cannot disagree and a new grouping mode is a compile error here rather than a silent
  // fall-through to the project rows.
  return buildWorkspaceGroups(input, unpinnedWorkspaces);
}

export function buildSidebarShortcutModel(input: {
  groupMode: SidebarGroupMode;
  pinnedGroups: PinnedSidebarGroups;
  workspaceGroups: SidebarWorkspaceGroup[];
  pinnedCollapsed: boolean;
  workspacesCollapsed: boolean;
  collapsedProjectKeys: ReadonlySet<string>;
  collapsedWorkspaceGroupKeys: ReadonlySet<string>;
}): SidebarShortcutModel {
  const sections: SidebarShortcutSection[] = [];
  if (!input.pinnedCollapsed) {
    sections.push({ workspaces: input.pinnedGroups.pinnedChats });
  }
  // Nothing under a folded Workspaces header is on screen to walk to.
  if (!input.workspacesCollapsed) {
    sections.push(...workspaceSections(input, input.pinnedGroups, input.workspaceGroups));
  }
  return buildSidebarShortcutSections({ sections });
}

export function buildSidebarProjection(input: SidebarProjectionInput): SidebarProjection {
  const structural = buildSidebarStructuralProjection({
    projects: input.projects,
    pinnedKeys: input.pinnedKeys,
    pinnedWorkspaceOrder: input.pinnedWorkspaceOrder,
  });
  const { pinnedGroups, workspaceGroups, workspaceNesting } = nestSidebarRows({
    groupMode: input.groupMode,
    pinnedGroups: structural.pinnedGroups,
    workspaceGroups: buildSidebarWorkspaceGroups(input),
    entriesByKey: input.workspaceEntriesByKey,
    collapsedParentWorkspaceKeys: input.collapsedParentWorkspaceKeys ?? NO_COLLAPSED_PARENTS,
  });
  const shortcutModel = buildSidebarShortcutModel({
    groupMode: input.groupMode,
    pinnedGroups,
    workspaceGroups,
    pinnedCollapsed: input.pinnedCollapsed,
    workspacesCollapsed: input.workspacesCollapsed,
    collapsedProjectKeys: input.collapsedProjectKeys,
    collapsedWorkspaceGroupKeys: input.collapsedWorkspaceGroupKeys,
  });

  return {
    pinnedGroups,
    workspaceGroups,
    projectIconTargets: structural.projectIconTargets,
    shortcutModel,
    workspaceNesting,
  };
}

/**
 * Nesting runs after grouping and sorting, so a child follows its parent into the parent's
 * project or status group, and siblings keep the mode's order. Pinned rows are never nested.
 * With nothing to nest, the groups come back as the objects that went in.
 */
export function nestSidebarRows(input: {
  groupMode: SidebarGroupMode;
  pinnedGroups: PinnedSidebarGroups;
  workspaceGroups: SidebarWorkspaceGroup[];
  entriesByKey: ReadonlyMap<string, NestingLink & Partial<NestingStatus>>;
  collapsedParentWorkspaceKeys: ReadonlySet<string>;
}): {
  pinnedGroups: PinnedSidebarGroups;
  workspaceGroups: SidebarWorkspaceGroup[];
  workspaceNesting: ReadonlyMap<string, SidebarWorkspaceNesting>;
  hiddenChildKeys: HiddenChildKeys;
} {
  const { pinnedGroups, workspaceGroups } = input;
  if (input.groupMode === "project") {
    const projects = pinnedGroups.unpinnedProjects;
    const nested = nestWorkspaceLists({
      lists: projects.map((project) => project.workspaces),
      entriesByKey: input.entriesByKey,
      collapsedParentKeys: input.collapsedParentWorkspaceKeys,
    });
    if (nested.nesting.size === 0) {
      return {
        pinnedGroups,
        workspaceGroups,
        workspaceNesting: nested.nesting,
        hiddenChildKeys: nested.hiddenChildKeys,
      };
    }
    const unpinnedProjects = projects.flatMap((project, index) => {
      const workspaces = nested.lists[index] ?? [];
      // A project whose every workspace moved under a parent elsewhere has nothing left to show.
      // One that had no workspaces to begin with keeps its header and new-workspace row.
      if (workspaces.length === 0 && project.workspaces.length > 0) return [];
      return [
        workspaces.length === project.workspaces.length && sameKeys(workspaces, project.workspaces)
          ? project
          : { ...project, workspaces },
      ];
    });
    return {
      pinnedGroups: { ...pinnedGroups, unpinnedProjects },
      workspaceGroups,
      workspaceNesting: nested.nesting,
      hiddenChildKeys: nested.hiddenChildKeys,
    };
  }
  const nested = nestWorkspaceLists({
    lists: workspaceGroups.map((group) => group.rows),
    entriesByKey: input.entriesByKey,
    collapsedParentKeys: input.collapsedParentWorkspaceKeys,
  });
  if (nested.nesting.size === 0) {
    return {
      pinnedGroups,
      workspaceGroups,
      workspaceNesting: nested.nesting,
      hiddenChildKeys: nested.hiddenChildKeys,
    };
  }
  return {
    pinnedGroups,
    workspaceGroups: workspaceGroups.flatMap((group, index) => {
      const rows = nested.lists[index] ?? [];
      return rows.length === 0 ? [] : [{ ...group, rows }];
    }),
    workspaceNesting: nested.nesting,
    hiddenChildKeys: nested.hiddenChildKeys,
  };
}

function sameKeys(
  left: readonly { workspaceKey: string }[],
  right: readonly { workspaceKey: string }[],
): boolean {
  return left.every((row, index) => row.workspaceKey === right[index]?.workspaceKey);
}

function workspaceSections(
  input: {
    groupMode: SidebarGroupMode;
    collapsedProjectKeys: ReadonlySet<string>;
    collapsedWorkspaceGroupKeys: ReadonlySet<string>;
  },
  pinnedGroups: PinnedSidebarGroups,
  workspaceGroups: SidebarWorkspaceGroup[],
): SidebarShortcutSection[] {
  if (input.groupMode === "project") {
    return pinnedGroups.unpinnedProjects.map((project) => ({
      workspaces: project.workspaces,
      collapsed: input.collapsedProjectKeys.has(project.viewKey),
    }));
  }
  return workspaceGroups.map((group) => ({
    workspaces: group.rows,
    // A headerless group has no control to collapse it.
    collapsed: group.leading !== null && input.collapsedWorkspaceGroupKeys.has(group.key),
  }));
}

/**
 * Project mode keeps its project headers and groups nothing; status mode groups the rows; no
 * grouping puts every row in one group that has no header.
 */
function buildWorkspaceGroups(
  input: {
    groupMode: SidebarGroupMode;
    projectNamesByViewKey: Map<string, string>;
    workspaceSort: SidebarSort;
    workspaceSortSupported: boolean;
    t: TFunction;
  },
  unpinnedWorkspaces: SidebarWorkspaceEntry[],
): SidebarWorkspaceGroup[] {
  switch (input.groupMode) {
    case "project":
      return EMPTY_WORKSPACE_GROUPS;
    case "status":
      return statusWorkspaceGroups(
        buildStatusGroups(unpinnedWorkspaces, input.projectNamesByViewKey, input.t),
      );
    case "none":
      return unpinnedWorkspaces.length === 0
        ? EMPTY_WORKSPACE_GROUPS
        : [
            {
              key: UNGROUPED_GROUP_KEY,
              label: "",
              rows: sortUngroupedWorkspaces(
                unpinnedWorkspaces,
                resolveUngroupedSortForHosts(input.workspaceSort, input.workspaceSortSupported),
                input.projectNamesByViewKey,
              ),
              leading: null,
            },
          ];
  }
}
