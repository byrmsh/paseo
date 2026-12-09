import { createContext, useContext, useRef } from "react";
import type { SidebarWorkspaceNesting } from "./sidebar-workspace-nesting";

const EMPTY_NESTING: ReadonlyMap<string, SidebarWorkspaceNesting> = new Map();

/**
 * The projection's nesting, read by each workspace row. It is its own context rather than part of
 * the sidebar model so that rows, which are memoised against their own props, re-render only when
 * the nesting itself changes and not on every status change the model carries.
 */
export const SidebarWorkspaceNestingContext =
  createContext<ReadonlyMap<string, SidebarWorkspaceNesting>>(EMPTY_NESTING);

export function useSidebarWorkspaceNesting(workspaceKey: string): SidebarWorkspaceNesting | null {
  return useContext(SidebarWorkspaceNestingContext).get(workspaceKey) ?? null;
}

/** The whole nesting map, for code that lays out several rows at once. */
export function useSidebarWorkspaceNestingMap(): ReadonlyMap<string, SidebarWorkspaceNesting> {
  return useContext(SidebarWorkspaceNestingContext);
}

/** Keeps the previous map while its contents are unchanged, so the context value stays stable. */
export function useStableWorkspaceNesting(
  next: ReadonlyMap<string, SidebarWorkspaceNesting>,
): ReadonlyMap<string, SidebarWorkspaceNesting> {
  const previousRef = useRef(next);
  if (previousRef.current !== next && !areNestingMapsEqual(previousRef.current, next)) {
    previousRef.current = next;
  }
  return previousRef.current;
}

export function areNestingMapsEqual(
  left: ReadonlyMap<string, SidebarWorkspaceNesting>,
  right: ReadonlyMap<string, SidebarWorkspaceNesting>,
): boolean {
  if (left.size !== right.size) return false;
  for (const [key, a] of left) {
    const b = right.get(key);
    if (
      !b ||
      a.depth !== b.depth ||
      a.childCount !== b.childCount ||
      a.collapsed !== b.collapsed ||
      a.collapsedChildStatus !== b.collapsedChildStatus
    ) {
      return false;
    }
  }
  return true;
}
