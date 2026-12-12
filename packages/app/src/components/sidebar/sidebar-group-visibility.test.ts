import { describe, expect, it } from "vitest";
import type { SidebarStateBucket } from "@/hooks/sidebar-workspaces-view-model";
import type { ActiveWorkspaceSelection } from "@/stores/last-workspace-selection";
import {
  selectCollapsedRow,
  selectSidebarGroupVisibility,
  type SidebarGroupItem,
  type SidebarGroupVisibilityPolicy,
} from "./sidebar-group-visibility";
import type { SidebarWorkspaceNesting } from "./sidebar-workspace-nesting";

interface Item extends SidebarGroupItem {
  id: number;
  statusBucket: SidebarStateBucket;
}

const serverId = "host-a";

function rows(statuses: readonly SidebarStateBucket[], rowServerId = serverId): Item[] {
  return statuses.map((statusBucket, index) => ({
    id: index + 1,
    serverId: rowServerId,
    workspaceId: `workspace-${index + 1}`,
    statusBucket,
  }));
}

const workspacePolicy: SidebarGroupVisibilityPolicy<Item> = {
  kind: "workspaces",
  getStatusBucket: (item) => item.statusBucket,
};

function selectionFor(item: SidebarGroupItem): ActiveWorkspaceSelection {
  return { serverId: item.serverId, workspaceId: item.workspaceId };
}

describe("selectSidebarGroupVisibility", () => {
  it("leads with a hidden open row while keeping the baseline order", () => {
    const items = rows(Array(9).fill("done"));
    const result = selectSidebarGroupVisibility({
      items,
      expanded: false,
      collapsed: false,
      policy: workspacePolicy,
      selection: selectionFor(items[8]!),
    });

    expect(result.leadingItem).toBe(items[8]);
    expect(result.visibleItems).toEqual(items.slice(0, 7));
    expect(result.canToggle).toBe(true);
  });

  it("leaves selected rows in place when they are already in the baseline", () => {
    const items = rows([...Array(8).fill("done"), "running", "done"]);
    const expected = [...items.slice(0, 7), items[8]];

    for (const selectedIndex of [2, 8]) {
      const result = selectSidebarGroupVisibility({
        items,
        expanded: false,
        collapsed: false,
        policy: workspacePolicy,
        selection: selectionFor(items[selectedIndex]!),
      });

      expect(result.leadingItem).toBeNull();
      expect(result.visibleItems).toEqual(expected);
      expect(result.canToggle).toBe(true);
    }
  });

  it("shows the whole group without a toggle when the open row is the only hidden row", () => {
    const items = rows(Array(8).fill("done"));
    const result = selectSidebarGroupVisibility({
      items,
      expanded: false,
      collapsed: false,
      policy: workspacePolicy,
      selection: selectionFor(items[7]!),
    });

    expect(result.leadingItem).toBeNull();
    expect(result.visibleItems).toEqual(items);
    expect(result.canToggle).toBe(false);
  });

  it("keeps expanded groups in their original order", () => {
    const items = rows(Array(9).fill("done"));
    const result = selectSidebarGroupVisibility({
      items,
      expanded: true,
      collapsed: false,
      policy: workspacePolicy,
      selection: selectionFor(items[8]!),
    });

    expect(result.leadingItem).toBeNull();
    expect(result.visibleItems).toEqual(items);
    expect(result.canToggle).toBe(true);
  });

  it("applies the twenty-row limit to pinned groups", () => {
    const items = rows(Array(22).fill("done"));
    const result = selectSidebarGroupVisibility({
      items,
      expanded: false,
      collapsed: false,
      policy: { kind: "pinned" },
      selection: selectionFor(items[21]!),
    });

    expect(result.leadingItem).toBe(items[21]);
    expect(result.visibleItems).toEqual(items.slice(0, 20));
    expect(result.canToggle).toBe(true);
  });

  it("preserves the current limit when selection is null", () => {
    const items = rows(Array(8).fill("done"));
    const result = selectSidebarGroupVisibility({
      items,
      expanded: false,
      collapsed: false,
      policy: workspacePolicy,
      selection: null,
    });

    expect(result.leadingItem).toBeNull();
    expect(result.visibleItems).toEqual(items.slice(0, 7));
    expect(result.canToggle).toBe(true);
  });

  it("matches the open row by server and workspace identity", () => {
    const items = rows(Array(9).fill("done"), "host-b");
    const result = selectSidebarGroupVisibility({
      items,
      expanded: false,
      collapsed: false,
      policy: workspacePolicy,
      selection: { serverId: serverId, workspaceId: items[8]!.workspaceId },
    });

    expect(result.leadingItem).toBeNull();
    expect(result.visibleItems).toEqual(items.slice(0, 7));
    expect(result.canToggle).toBe(true);
  });

  it("folds a collapsed group to the open workspace's row, wherever it sits", () => {
    const items = rows(Array(9).fill("done"));

    for (const selectedIndex of [0, 8]) {
      const result = selectSidebarGroupVisibility({
        items,
        expanded: true,
        collapsed: true,
        policy: workspacePolicy,
        selection: selectionFor(items[selectedIndex]!),
      });

      expect(result).toEqual({
        leadingItem: items[selectedIndex],
        visibleItems: [],
        canToggle: false,
        hiddenCount: 0,
      });
    }
  });

  it("folds a collapsed group to nothing when the open workspace is elsewhere", () => {
    const items = rows(Array(3).fill("running"));
    const result = selectSidebarGroupVisibility({
      items,
      expanded: false,
      collapsed: true,
      policy: { kind: "pinned" },
      selection: { serverId, workspaceId: "somewhere-else" },
    });

    expect(result).toEqual({
      leadingItem: null,
      visibleItems: [],
      canToggle: false,
      hiddenCount: 0,
    });
  });
});

describe("selectCollapsedRow", () => {
  it("is the open workspace when the container holds it", () => {
    const items = rows(["running", "done"]);
    expect(selectCollapsedRow(items, selectionFor(items[1]!))).toBe(items[1]);
  });

  it("is nothing without an open workspace, or when the open one is on another host", () => {
    const items = rows(["running"], "host-b");
    expect(selectCollapsedRow(items, null)).toBeNull();
    expect(selectCollapsedRow(items, { serverId, workspaceId: items[0]!.workspaceId })).toBeNull();
  });
});

describe("selectSidebarGroupVisibility with nested child workspaces", () => {
  const PARENT: SidebarWorkspaceNesting = {
    depth: 0,
    childCount: 2,
    collapsed: false,
    collapsedChildStatus: null,
  };
  const CHILD: SidebarWorkspaceNesting = {
    depth: 1,
    childCount: 0,
    collapsed: false,
    collapsedChildStatus: null,
  };

  function nestingFor(
    items: readonly Item[],
    parentIndex: number,
    childIndexes: readonly number[],
  ): Map<string, SidebarWorkspaceNesting> {
    const key = (item: Item) => `${item.serverId}:${item.workspaceId}`;
    const nesting = new Map<string, SidebarWorkspaceNesting>();
    nesting.set(key(items[parentIndex]!), { ...PARENT, childCount: childIndexes.length });
    for (const index of childIndexes) nesting.set(key(items[index]!), CHILD);
    return nesting;
  }

  it("pulls an open parent past the limit up together with its expanded children", () => {
    const items = rows(Array(11).fill("done"));
    const result = selectSidebarGroupVisibility({
      items,
      expanded: false,
      collapsed: false,
      policy: workspacePolicy,
      selection: selectionFor(items[8]!),
      nesting: nestingFor(items, 8, [9, 10]),
    });

    expect(result.leadingItem).toBe(items[8]);
    expect(result.visibleItems).toEqual([items[9], items[10], ...items.slice(0, 7)]);
    expect(result.hiddenCount).toBe(1);
  });

  it("pulls up the whole family when the open workspace is a child", () => {
    const items = rows(Array(11).fill("done"));
    const result = selectSidebarGroupVisibility({
      items,
      expanded: false,
      collapsed: false,
      policy: workspacePolicy,
      selection: selectionFor(items[10]!),
      nesting: nestingFor(items, 8, [9, 10]),
    });

    expect(result.leadingItem).toBe(items[8]);
    expect(result.visibleItems.slice(0, 2)).toEqual([items[9], items[10]]);
  });

  it("keeps children that cross the limit with a parent inside it", () => {
    const items = rows(Array(11).fill("done"));
    const result = selectSidebarGroupVisibility({
      items,
      expanded: false,
      collapsed: false,
      policy: workspacePolicy,
      selection: null,
      nesting: nestingFor(items, 6, [7, 8]),
    });

    expect(result.visibleItems).toEqual(items.slice(0, 9));
    expect(result.hiddenCount).toBe(2);
  });

  it("never shows an active child past the limit without its parent", () => {
    const items = rows([...Array(9).fill("done"), "running", "done"]);
    const result = selectSidebarGroupVisibility({
      items,
      expanded: false,
      collapsed: false,
      policy: workspacePolicy,
      selection: null,
      nesting: nestingFor(items, 8, [9]),
    });

    expect(result.visibleItems).toEqual([...items.slice(0, 7), items[8], items[9]]);
    expect(result.hiddenCount).toBe(2);
  });
});
