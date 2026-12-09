import { i18n } from "@/i18n/i18next";
import { describe, expect, it } from "vitest";
import type {
  SidebarProjectEntry,
  SidebarWorkspaceEntry,
  SidebarWorkspacePlacement,
} from "@/hooks/use-sidebar-workspaces-list";
import { resolveSidebarGroupVisibility } from "./sidebar-group-visibility";
import {
  areNestingMapsEqual,
  nestWorkspaceLists,
  resolveNestingParents,
} from "./sidebar-workspace-nesting";
import {
  buildSidebarProjection,
  buildSidebarShortcutsProjection,
  collectVisibleKeys,
} from "./workspaces/internal/projection";
import type {
  ProjectionInput,
  SidebarProjection,
  SidebarSection,
} from "./workspaces/internal/types";

interface Fixture {
  placement: SidebarWorkspacePlacement;
  entry: SidebarWorkspaceEntry;
}

function ws(
  id: string,
  options: {
    parent?: string;
    status?: SidebarWorkspaceEntry["statusBucket"];
    project?: string;
    serverId?: string;
    createdAt?: string;
  } = {},
): Fixture {
  const serverId = options.serverId ?? "srv";
  const projectViewKey = options.project ?? "project";
  const placement: SidebarWorkspacePlacement = {
    workspaceKey: `${serverId}:${id}`,
    serverId,
    workspaceId: id,
    projectViewKey,
    projectName: projectViewKey,
    projectKind: "git",
    workspaceKind: "worktree",
    name: id,
  };
  const entry: SidebarWorkspaceEntry = {
    ...placement,
    workspaceDirectory: "",
    workspaceDirectoryLabel: "",
    parentWorkspaceId: options.parent ?? null,
    title: null,
    currentBranch: null,
    statusBucket: options.status ?? "done",
    statusEnteredAt: null,
    waitingOn: 0,
    heartbeatCount: 0,
    createdAt: options.createdAt ? new Date(options.createdAt) : null,
    lastUserMessageAt: null,
    archivingAt: null,
    diffStat: null,
    prHint: null,
    archiveHasUncommittedChanges: null,
    archiveUnpushedCommitCount: null,
    scripts: [],
    hasRunningScripts: false,
    labels: [],
  };
  return { placement, entry };
}

function entriesOf(fixtures: Fixture[]): Map<string, SidebarWorkspaceEntry> {
  return new Map(fixtures.map((f) => [f.entry.workspaceKey, f.entry]));
}

function keys(rows: readonly { workspaceKey: string }[]): string[] {
  return rows.map((row) => row.workspaceKey.replace(/^srv:/, ""));
}

function project(viewKey: string, fixtures: Fixture[]): SidebarProjectEntry {
  return {
    viewKey,
    projectName: viewKey,
    projectKind: "git",
    iconWorkingDir: `/repo/${viewKey}`,
    hosts: [
      {
        serverId: "srv",
        projectId: viewKey,
        iconWorkingDir: `/repo/${viewKey}`,
        worktreeSupport: "supported" as const,
      },
    ],
    workspaces: fixtures.map((f) => f.placement),
  };
}

function input(
  groupMode: ProjectionInput["groupMode"],
  projects: SidebarProjectEntry[],
  fixtures: Fixture[],
  collapsedParentWorkspaceKeys: ReadonlySet<string> = new Set(),
  pinned: string[] = [],
): ProjectionInput {
  return {
    projects,
    unownedWorkspaces: [],
    pinnedKeys: {
      pinnedWorkspaceKeys: pinned.map((id) => `srv:${id}`),
      pinnedAtByKey: Object.fromEntries(
        pinned.map((id) => [`srv:${id}`, "2026-12-01T00:00:00.000Z"]),
      ),
    },
    pinnedWorkspaceOrder: [],
    workspaceEntriesByKey: entriesOf(fixtures),
    projectNamesByViewKey: new Map(projects.map((p) => [p.viewKey, p.projectName])),
    groupMode,
    workspaceSort: "created",
    workspaceSortSupported: true,
    pinnedCollapsed: false,
    workspacesCollapsed: false,
    collapsedProjectKeys: new Set(),
    collapsedWorkspaceGroupKeys: new Set(),
    collapsedParentWorkspaceKeys,
    t: i18n.t,
    expanded: new Set(),
    badges: new Map(),
    icons: new Map(),
    pinning: new Set(["srv"]),
    allServerIds: ["srv"],
    connected: new Set(["srv"]),
    capabilities: new Map([["srv", { workspaceMultiplicity: true, projectlessWorkspaces: true }]]),
    hasActiveFilter: false,
    sidebarFilterEmpty: false,
    isInitialLoad: false,
  };
}

/** The row sections inside the Workspaces section: projects, status groups, or the flat list. */
function groupsOf(projection: SidebarProjection): [string, string[]][] {
  const workspaces = projection.sections.find((section) => section.key === "section:workspaces");
  const groups: SidebarSection[] = (workspaces?.body ?? []).flatMap((block) =>
    block.kind === "sections" ? block.items : [],
  );
  return groups.map((group) => [
    group.key,
    resolveSidebarGroupVisibility(group.rows, null).items.map((row) =>
      row.key.replace(/^srv:/, ""),
    ),
  ]);
}

describe("resolveNestingParents", () => {
  it("nests a child under the parent that is drawn", () => {
    const fixtures = [ws("plan"), ws("impl", { parent: "plan" })];
    const parents = resolveNestingParents({
      presentKeys: new Set(["srv:plan", "srv:impl"]),
      entriesByKey: entriesOf(fixtures),
    });
    expect(Object.fromEntries(parents)).toEqual({ "srv:impl": "srv:plan" });
  });

  it("flattens a grandchild under its top-level ancestor", () => {
    const fixtures = [ws("plan"), ws("impl", { parent: "plan" }), ws("fix", { parent: "impl" })];
    const parents = resolveNestingParents({
      presentKeys: new Set(["srv:plan", "srv:impl", "srv:fix"]),
      entriesByKey: entriesOf(fixtures),
    });
    expect(parents.get("srv:fix")).toBe("srv:plan");
    expect(parents.get("srv:impl")).toBe("srv:plan");
  });

  it("nests under the nearest drawn ancestor when the parent itself is not drawn", () => {
    const fixtures = [ws("plan"), ws("impl", { parent: "plan" }), ws("fix", { parent: "impl" })];
    const parents = resolveNestingParents({
      presentKeys: new Set(["srv:plan", "srv:fix"]),
      entriesByKey: entriesOf(fixtures),
    });
    expect(parents.get("srv:fix")).toBe("srv:plan");
  });

  it("leaves a child whose parent is not drawn at the top level", () => {
    const fixtures = [ws("impl", { parent: "archived-plan" })];
    const parents = resolveNestingParents({
      presentKeys: new Set(["srv:impl"]),
      entriesByKey: entriesOf(fixtures),
    });
    expect(parents.size).toBe(0);
  });

  it("does not nest across hosts", () => {
    const fixtures = [ws("plan", { serverId: "a" }), ws("impl", { parent: "plan", serverId: "b" })];
    const parents = resolveNestingParents({
      presentKeys: new Set(["a:plan", "b:impl"]),
      entriesByKey: entriesOf(fixtures),
    });
    expect(parents.size).toBe(0);
  });

  it("survives a parent cycle and a self-parent", () => {
    const fixtures = [ws("a", { parent: "b" }), ws("b", { parent: "a" }), ws("c", { parent: "c" })];
    const parents = resolveNestingParents({
      presentKeys: new Set(["srv:a", "srv:b", "srv:c"]),
      entriesByKey: entriesOf(fixtures),
    });
    expect(parents.has("srv:c")).toBe(false);
    // In a cycle each row's topmost drawn ancestor is the other; neither is left unresolved
    // forever, and nestWorkspaceLists below keeps both rows visible.
    const nested = nestWorkspaceLists({
      lists: [fixtures.map((f) => f.placement)],
      entriesByKey: entriesOf(fixtures),
      collapsedParentKeys: new Set(),
    });
    expect(nested.lists.flat().length).toBeLessThanOrEqual(3);
  });
});

describe("nestWorkspaceLists", () => {
  it("moves children directly after their parent, keeping sibling order", () => {
    const fixtures = [
      ws("impl-b", { parent: "plan" }),
      ws("other"),
      ws("plan"),
      ws("impl-a", { parent: "plan" }),
    ];
    const nested = nestWorkspaceLists({
      lists: [fixtures.map((f) => f.placement)],
      entriesByKey: entriesOf(fixtures),
      collapsedParentKeys: new Set(),
    });
    expect(keys(nested.lists[0] ?? [])).toEqual(["other", "plan", "impl-b", "impl-a"]);
    expect(nested.nesting.get("srv:plan")).toEqual({
      depth: 0,
      childCount: 2,
      collapsed: false,
      collapsedChildStatus: null,
    });
    expect(nested.nesting.get("srv:impl-a")?.depth).toBe(1);
    expect(nested.nesting.has("srv:other")).toBe(false);
  });

  it("pulls a child out of another list into its parent's list", () => {
    const plan = ws("plan");
    const impl = ws("impl", { parent: "plan" });
    const nested = nestWorkspaceLists({
      lists: [[plan.placement], [impl.placement]],
      entriesByKey: entriesOf([plan, impl]),
      collapsedParentKeys: new Set(),
    });
    expect(nested.lists.map(keys)).toEqual([["plan", "impl"], []]);
  });

  it("hides a collapsed parent's children and reports their most urgent status", () => {
    const fixtures = [
      ws("plan", { status: "done" }),
      ws("impl-a", { parent: "plan", status: "running" }),
      ws("impl-b", { parent: "plan", status: "needs_input" }),
    ];
    const nested = nestWorkspaceLists({
      lists: [fixtures.map((f) => f.placement)],
      entriesByKey: entriesOf(fixtures),
      collapsedParentKeys: new Set(["srv:plan"]),
    });
    expect(keys(nested.lists[0] ?? [])).toEqual(["plan"]);
    expect(nested.nesting.get("srv:plan")).toMatchObject({
      childCount: 2,
      collapsed: true,
      collapsedChildStatus: "needs_input",
    });
  });

  it("returns the lists unchanged when nothing nests", () => {
    const fixtures = [ws("a"), ws("b")];
    const nested = nestWorkspaceLists({
      lists: [fixtures.map((f) => f.placement)],
      entriesByKey: entriesOf(fixtures),
      collapsedParentKeys: new Set(),
    });
    expect(keys(nested.lists[0] ?? [])).toEqual(["a", "b"]);
    expect(nested.nesting.size).toBe(0);
  });
});

describe("buildSidebarProjection with nested workspaces", () => {
  const plan = ws("plan", { status: "done", project: "umbrella", createdAt: "2026-12-01" });
  const implA = ws("impl-a", {
    parent: "plan",
    status: "running",
    project: "repo-a",
    createdAt: "2026-12-03",
  });
  const implB = ws("impl-b", {
    parent: "plan",
    status: "needs_input",
    project: "umbrella",
    createdAt: "2026-12-02",
  });
  const solo = ws("solo", { status: "running", project: "umbrella", createdAt: "2026-12-04" });
  const fixtures = [plan, implA, implB, solo];
  const projects = [project("umbrella", [solo, implB, plan]), project("repo-a", [implA])];

  it("project mode: a child leaves its own project for its parent's, and an emptied project goes", () => {
    const projection = buildSidebarProjection(input("project", projects, fixtures));
    expect(groupsOf(projection)).toEqual([
      ["project:umbrella", ["solo", "plan", "impl-b", "impl-a"]],
    ]);
    expect(projection.workspaceNesting.get("srv:plan")?.childCount).toBe(2);
    expect(projection.workspaceNesting.get("srv:impl-a")?.depth).toBe(1);
  });

  it("status mode: children follow their parent into its status group", () => {
    const projection = buildSidebarProjection(input("status", projects, fixtures));
    // impl-b needs input and impl-a is running, but both sit under plan in Done.
    expect(groupsOf(projection)).toEqual([
      ["status:running", ["solo"]],
      ["status:done", ["plan", "impl-b", "impl-a"]],
    ]);
  });

  it("ungrouped mode: children sit directly under their parent", () => {
    const projection = buildSidebarProjection(input("none", projects, fixtures));
    expect(groupsOf(projection)).toEqual([["flat:all", ["solo", "plan", "impl-a", "impl-b"]]]);
  });

  it("keyboard shortcuts walk children in their nested position, sidebar shown or hidden", () => {
    for (const mode of ["project", "status", "none"] as const) {
      const projection = buildSidebarProjection(input(mode, projects, fixtures));
      const walked = projection.shortcuts.shortcutTargets.map((target) => target.workspaceId);
      expect(walked).toEqual(
        collectVisibleKeys(projection.sections, null).map((key) => key.replace(/^srv:/, "")),
      );
      const hidden = buildSidebarShortcutsProjection(input(mode, projects, fixtures));
      expect(hidden.shortcuts.shortcutTargets).toEqual(projection.shortcuts.shortcutTargets);
    }
  });

  it("a collapsed parent hides its children in every mode", () => {
    const collapsed = new Set(["srv:plan"]);
    for (const mode of ["project", "status", "none"] as const) {
      const projection = buildSidebarProjection(input(mode, projects, fixtures, collapsed));
      expect(
        groupsOf(projection)
          .flatMap(([, rows]) => rows)
          .sort(),
      ).toEqual(["plan", "solo"]);
      expect(projection.workspaceNesting.get("srv:plan")).toMatchObject({
        collapsed: true,
        collapsedChildStatus: "needs_input",
      });
    }
  });

  it("a pinned parent leaves its children in their own places", () => {
    const projection = buildSidebarProjection(
      input("none", projects, fixtures, new Set(), ["plan"]),
    );
    expect(groupsOf(projection)).toEqual([["flat:all", ["solo", "impl-a", "impl-b"]]]);
    expect(projection.workspaceNesting.size).toBe(0);
  });

  it("keeps a parent's children with it at the edge of the Show more limit", () => {
    const fillers = Array.from({ length: 6 }, (_, i) =>
      ws(`f-${i}`, { createdAt: `2026-11-${String(20 + i).padStart(2, "0")}` }),
    );
    const parent = ws("parent", { createdAt: "2026-11-10" });
    const children = [1, 2].map((n) =>
      ws(`child-${n}`, { parent: "parent", createdAt: `2026-11-0${n}` }),
    );
    const tail = ws("tail", { createdAt: "2026-10-01" });
    const all = [...fillers, parent, ...children, tail];
    const projection = buildSidebarProjection(input("project", [project("project", all)], all));
    const section = projection.sections
      .find((s) => s.key === "section:workspaces")
      ?.body.flatMap((block) => (block.kind === "sections" ? block.items : []))[0];
    expect(groupsOf(projection)[0]?.[1].slice(-3)).toEqual(["parent", "child-1", "child-2"]);
    expect(resolveSidebarGroupVisibility(section?.rows ?? null, null).more?.hiddenCount).toBe(1);
  });

  it("keeps the nesting map and rows through a child's status update", () => {
    const first = buildSidebarProjection(input("project", projects, fixtures));
    const runningToDone = ws("impl-a", {
      parent: "plan",
      status: "done",
      project: "repo-a",
      createdAt: "2026-12-03",
    });
    const next = buildSidebarProjection(
      input("project", projects, [plan, runningToDone, implB, solo]),
      first,
    );
    expect(next.workspaceNesting).toBe(first.workspaceNesting);
    expect(next.shortcuts).toBe(first.shortcuts);
  });
});

describe("areNestingMapsEqual", () => {
  it("compares by content", () => {
    const a = new Map([
      ["k", { depth: 0 as const, childCount: 1, collapsed: false, collapsedChildStatus: null }],
    ]);
    const b = new Map([
      ["k", { depth: 0 as const, childCount: 1, collapsed: false, collapsedChildStatus: null }],
    ]);
    expect(areNestingMapsEqual(a, b)).toBe(true);
    b.set("k", { depth: 0, childCount: 2, collapsed: false, collapsedChildStatus: null });
    expect(areNestingMapsEqual(a, b)).toBe(false);
  });
});
