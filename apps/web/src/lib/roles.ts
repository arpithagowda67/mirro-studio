export type Role = "OWNER" | "EDITOR" | "COMMENTER" | "VIEWER";

export const ROLES: Role[] = ["OWNER", "EDITOR", "COMMENTER", "VIEWER"];

export const roleLabel: Record<Role, string> = {
  OWNER: "Owner",
  EDITOR: "Editor",
  COMMENTER: "Commenter",
  VIEWER: "Viewer",
};

/** Decides which controls to show. The server makes the real decision on every request. */
export const canEdit = (role: Role) => role === "OWNER" || role === "EDITOR";
