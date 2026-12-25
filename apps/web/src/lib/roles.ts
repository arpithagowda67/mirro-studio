export type Role = "OWNER" | "EDITOR" | "COMMENTER" | "VIEWER";

export const ROLES: Role[] = ["OWNER", "EDITOR", "COMMENTER", "VIEWER"];

export const roleLabel: Record<Role, string> = {
  OWNER: "Owner",
  EDITOR: "Editor",
  COMMENTER: "Commenter",
  VIEWER: "Viewer",
};

/** Viewers can't, because old versions may show what was removed on purpose. */
export const canSeeHistory = (role: Role | null) => role !== null && role !== "VIEWER";
export const canComment = (role: Role) => role !== "VIEWER";
/** Decides which controls to show. The server makes the real decision on every request. */
export const canEdit = (role: Role) => role === "OWNER" || role === "EDITOR";
