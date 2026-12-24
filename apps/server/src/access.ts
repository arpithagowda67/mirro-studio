import { CLOSE, type CloseCode } from "@mirro/board";
import { Prisma, type PrismaClient, type Role } from "@mirro/db";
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

/** A person on a live connection, as they were when they signed in. */
export interface LiveUser {
  userId: string;
  tokenVersion: number;
  /** When their token stops working, in milliseconds since 1970. */
  expiresAt: number;
}

export interface LiveAccess {
  role: Role;
  tokenVersion: number;
}

/**
 * Loads the current access of several people to one board in a single query. People without access
 * are left out, and so is everyone if the board no longer exists.
 */
export async function loadBoardAccess(
  db: Pick<PrismaClient, "$queryRaw">,
  boardId: string,
  userIds: string[],
): Promise<Map<string, LiveAccess>> {
  const rows = await db.$queryRaw<
    { id: string; tokenVersion: number; workspaceRole: Role | null; boardRole: Role | null }[]
  >`
    SELECT u.id, u."tokenVersion", wm.role::text AS "workspaceRole", bm.role::text AS "boardRole"
    FROM "Board" b
    JOIN "User" u ON u.id IN (${Prisma.join(userIds)})
    LEFT JOIN "WorkspaceMember" wm ON wm."workspaceId" = b."workspaceId" AND wm."userId" = u.id
    LEFT JOIN "BoardMember" bm ON bm."boardId" = b.id AND bm."userId" = u.id
    WHERE b.id = ${boardId}`;
  const access = new Map<string, LiveAccess>();
  for (const row of rows) {
    const role = effectiveBoardRole(row.workspaceRole ?? undefined, row.boardRole ?? undefined);
    if (role) access.set(row.id, { role, tokenVersion: row.tokenVersion });
  }
  return access;
}

/**
 * Like loadBoardAccess, but makes role changes, removals and deletion of the board wait until this
 * transaction ends. An edit saved in it can therefore never land after its author lost the right.
 * The workspace is locked before the board, as when a workspace is deleted, to avoid deadlocks.
 */
export async function lockBoardAccess(tx: Prisma.TransactionClient, boardId: string, userIds: string[]) {
  await tx.$queryRaw`
    SELECT w.id FROM "Workspace" w JOIN "Board" b ON b."workspaceId" = w.id
    WHERE b.id = ${boardId} FOR KEY SHARE OF w`;
  await tx.$queryRaw`SELECT id FROM "Board" WHERE id = ${boardId} FOR KEY SHARE`;
  await tx.$queryRaw`
    SELECT "userId" FROM "BoardMember"
    WHERE "boardId" = ${boardId} AND "userId" IN (${Prisma.join(userIds)}) ORDER BY "userId" FOR SHARE`;
  return loadBoardAccess(tx, boardId, userIds);
}

/** Why a live connection may not do this, or null if it may. */
export function liveDenial(user: LiveUser, access: LiveAccess | undefined, needed: Role): CloseCode | null {
  if (user.expiresAt <= Date.now()) return CLOSE.signedOut;
  if (!access) return CLOSE.noAccess;
  if (access.tokenVersion !== user.tokenVersion) return CLOSE.signedOut;
  return hasRole(access.role, needed) ? null : CLOSE.readOnly;
}
