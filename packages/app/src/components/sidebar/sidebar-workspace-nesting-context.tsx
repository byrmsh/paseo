import { createContext, useContext } from "react";
import type { SidebarWorkspaceNesting } from "./sidebar-workspace-nesting";

const EMPTY_NESTING: ReadonlyMap<string, SidebarWorkspaceNesting> = new Map();

/**
 * The projection's nesting, read by each workspace row. It is its own context rather than part of
 * the row model so that the row content, which is memoised against its own props, re-renders only
 * when the nesting itself changes. The projection keeps the same map while its contents are equal.
 */
export const SidebarWorkspaceNestingContext =
  createContext<ReadonlyMap<string, SidebarWorkspaceNesting>>(EMPTY_NESTING);

export function useSidebarWorkspaceNesting(workspaceKey: string): SidebarWorkspaceNesting | null {
  return useContext(SidebarWorkspaceNestingContext).get(workspaceKey) ?? null;
}
