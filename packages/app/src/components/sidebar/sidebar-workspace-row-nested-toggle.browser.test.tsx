import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  SidebarWorkspaceRowContent,
  type SidebarWorkspaceRowSubject,
  SidebarWorkspaceTrailingActionOverlay,
  SidebarWorkspaceTrailingActionSlot,
} from "./sidebar-workspace-row-content";
import { SidebarWorkspaceNestingContext } from "./sidebar-workspace-nesting-context";
import type { SidebarWorkspaceNesting } from "./sidebar-workspace-nesting";

vi.mock("@/hooks/use-settings", () => ({
  useAppSettings: () => ({ settings: { workspaceTitleSource: "title" } }),
}));

// App sources compile against the classic JSX runtime, which expects React on the global.
beforeEach(() => vi.stubGlobal("React", React));

const KEY = "srv:parent";
const KEBAB_STYLE = { display: "inline-block", width: 18, height: 18 };
const PARENT: SidebarWorkspaceRowSubject = {
  workspaceKey: KEY,
  serverId: "srv",
  workspaceId: "parent",
  projectViewKey: "srv:project",
  name: "Plan synced groups",
  currentBranch: null,
  statusBucket: "done",
  workspaceKind: "local_checkout",
  labels: [],
  waitingOn: 0,
  heartbeatCount: 0,
  prHint: null,
} as unknown as SidebarWorkspaceRowSubject;

const NESTING: ReadonlyMap<string, SidebarWorkspaceNesting> = new Map([
  [KEY, { depth: 0, childCount: 2, collapsed: false, collapsedChildStatus: null }],
]);

let root: Root | null = null;
let container: HTMLElement | null = null;

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

function renderRow(hovered: boolean) {
  container = document.createElement("div");
  container.style.width = "280px";
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root!.render(
      <SidebarWorkspaceNestingContext.Provider value={NESTING}>
        <SidebarWorkspaceRowContent
          workspace={PARENT}
          backdrop={hovered ? "surfaceSidebarHover" : "surfaceSidebar"}
          isHovered={hovered}
          isLoading={false}
        >
          <SidebarWorkspaceTrailingActionSlot reserveWidth={false}>
            <SidebarWorkspaceTrailingActionOverlay
              visible={hovered}
              scrimBackdrop={hovered ? "surfaceSidebarHover" : undefined}
              workspaceKey={KEY}
            >
              <span data-testid="kebab" style={KEBAB_STYLE} />
            </SidebarWorkspaceTrailingActionOverlay>
          </SidebarWorkspaceTrailingActionSlot>
        </SidebarWorkspaceRowContent>
      </SidebarWorkspaceNestingContext.Provider>,
    );
  });
  return container;
}

const byTestId = (el: HTMLElement, id: string) => el.querySelectorAll(`[data-testid="${id}"]`);

describe("nested children toggle under the hover actions", () => {
  it("sits on the title line when the row is not hovered", () => {
    const el = renderRow(false);
    expect(byTestId(el, `sidebar-workspace-children-toggle-${KEY}`)).toHaveLength(1);
    expect(byTestId(el, `sidebar-workspace-children-toggle-stand-in-${KEY}`)).toHaveLength(0);
  });

  it("moves into the hover actions, ahead of them, and leaves an invisible stand-in", () => {
    const el = renderRow(true);
    const toggles = byTestId(el, `sidebar-workspace-children-toggle-${KEY}`);
    expect(toggles).toHaveLength(1);
    expect(toggles[0]!.textContent).toContain("2");
    // Drawn in the overlay row, before the actions, so the scrim never covers it.
    const kebab = byTestId(el, "kebab")[0]!;
    expect(toggles[0]!.parentElement).toBe(kebab.parentElement);
    expect(toggles[0]!.compareDocumentPosition(kebab) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    const standIn = byTestId(el, `sidebar-workspace-children-toggle-stand-in-${KEY}`);
    expect(standIn).toHaveLength(1);

    // Visible, and laid out beside the actions rather than under them.
    const toggle = toggles[0] as HTMLElement;
    expect(Number(getComputedStyle(toggle).opacity)).toBe(1);
    const toggleRect = toggle.getBoundingClientRect();
    expect(toggleRect.width).toBeGreaterThan(0);
    expect(toggleRect.right).toBeLessThanOrEqual(kebab.getBoundingClientRect().left);
    // The stand-in only holds width; it takes no clicks.
    expect(getComputedStyle(standIn[0]!.parentElement!).pointerEvents).toBe("none");
  });
});
