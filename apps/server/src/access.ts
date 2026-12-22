import type { Prisma, PrismaClient, Role } from "@mirro/db";
import { HttpError } from "./errors.ts";

// Every permission decision in the API is made in this file.

const RANK: Record<Role, number> = { VIEWER: 0, COMMENTER: 1, EDITOR: 2, OWNER: 3 };

export const hasRole = (actual: Role, needed: Role) => RANK[actual] >= RANK[needed];

export function assertRole(actual: Role, needed: Role): void {
  if (!hasRole(actual, needed)) throw new HttpError(403, "You don't have permission to do this");
}

/** Returns the user's workspace role. Outsiders get a 404, so they can't learn that it exists. */
export async function requireWorkspaceRole(
  db: Pick<PrismaClient, "workspaceMember">,
  userId: string,
  workspaceId: string,
  needed: Role,
): Promise<Role> {
  const member = await db.workspaceMember.findUnique({
    where: { workspaceId_userId: { workspaceId, userId } },
  });
  if (!member) throw new HttpError(404, "Workspace not found");
  assertRole(member.role, needed);
  return member.role;
}

/**
 * Combines a user's workspace role and board role into the one that applies.
 * Workspace owners always own every board; otherwise a board role overrides the workspace role.
 */
export function effectiveBoardRole(workspaceRole: Role | undefined, boardRole: Role | undefined): Role | null {
  if (workspaceRole === "OWNER") return "OWNER";
  return boardRole ?? workspaceRole ?? null;
}

/** Loads only this user's memberships alongside a board, ready for effectiveBoardRole. */
export const membershipsOf = (userId: string) =>
  ({
    members: { where: { userId } },
    workspace: { include: { members: { where: { userId } } } },
  }) satisfies Prisma.BoardInclude;

/** Returns the board and the user's role on it, or fails with 404 (no access) or 403 (role too low). */
export async function requireBoardRole(db: PrismaClient, userId: string, boardId: string, needed: Role) {
  const board = await db.board.findUnique({ where: { id: boardId }, include: membershipsOf(userId) });
  const role = board && effectiveBoardRole(board.workspace.members[0]?.role, board.members[0]?.role);
  if (!role) throw new HttpError(404, "Board not found");
  assertRole(role, needed);
  return { board, role };
}
