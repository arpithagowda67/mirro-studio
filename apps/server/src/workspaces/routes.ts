import { Router } from "express";
import { z } from "zod";
import { Prisma, type PrismaClient, type Role } from "@mirro/db";
import { requireWorkspaceRole } from "../access.ts";
import { currentUser } from "../auth/middleware.ts";
import { HttpError } from "../errors.ts";
import type { AccessChanged } from "../live/gateway.ts";
import { publicUser } from "../users.ts";
import { email, idParam, role, text } from "../validation.ts";

const nameBody = z.object({ name: text(80) });
const addMemberBody = z.object({ email, role });
const roleBody = z.object({ role });

/** Creates a workspace with the user as its owner. */
export const createWorkspace = (db: Pick<PrismaClient, "workspace">, userId: string, name: string) =>
  db.workspace.create({ data: { name, members: { create: { userId, role: "OWNER" } } } });

export function workspaceRoutes(db: PrismaClient, accessChanged: AccessChanged): Router {
  const router = Router();

  router.get("/workspaces", async (req, res) => {
    const memberships = await db.workspaceMember.findMany({
      where: { userId: currentUser(req).id },
      include: { workspace: true },
      orderBy: { workspace: { createdAt: "asc" } },
    });
    res.json({
      workspaces: memberships.map(({ workspace, role }) => ({ id: workspace.id, name: workspace.name, role })),
    });
  });

  router.post("/workspaces", async (req, res) => {
    const { name } = nameBody.parse(req.body);
    const workspace = await createWorkspace(db, currentUser(req).id, name);
    res.status(201).json({ workspace: { id: workspace.id, name, role: "OWNER" satisfies Role } });
  });

  router.get("/workspaces/:workspaceId", async (req, res) => {
    const id = idParam(req, "workspaceId");
    const myRole = await requireWorkspaceRole(db, currentUser(req).id, id, "VIEWER");
    const workspace = await db.workspace.findUniqueOrThrow({
      where: { id },
      include: { members: { include: { user: true }, orderBy: { createdAt: "asc" } } },
    });
    res.json({
      workspace: { id, name: workspace.name, role: myRole },
      members: workspace.members.map((member) => ({ ...publicUser(member.user), role: member.role })),
    });
  });

  router.patch("/workspaces/:workspaceId", async (req, res) => {
    const id = idParam(req, "workspaceId");
    const myRole = await requireWorkspaceRole(db, currentUser(req).id, id, "OWNER");
    const { name } = nameBody.parse(req.body);
    await db.workspace.update({ where: { id }, data: { name } });
    res.json({ workspace: { id, name, role: myRole } });
  });

  router.delete("/workspaces/:workspaceId", async (req, res) => {
    const id = idParam(req, "workspaceId");
    await requireWorkspaceRole(db, currentUser(req).id, id, "OWNER");
    await db.workspace.deleteMany({ where: { id } });
    await accessChanged({});
    res.status(204).end();
  });

  router.post("/workspaces/:workspaceId/members", async (req, res) => {
    const workspaceId = idParam(req, "workspaceId");
    await requireWorkspaceRole(db, currentUser(req).id, workspaceId, "OWNER");
    const body = addMemberBody.parse(req.body);
    const user = await db.user.findUnique({ where: { email: body.email } });
    if (!user) throw new HttpError(404, "No Mirro account uses this email. Ask them to sign up first.");
    await db.workspaceMember
      .create({ data: { workspaceId, userId: user.id, role: body.role } })
      .catch((err: unknown) => {
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
          throw new HttpError(409, "This person is already a member");
        }
        throw err;
      });
    await accessChanged({ userId: user.id });
    res.status(201).json({ member: { ...publicUser(user), role: body.role } });
  });

  /**
   * Runs a membership change while holding a lock on the workspace, then checks an owner is left.
   * Without the lock, two owners could demote each other at once and leave nobody in charge.
   */
  async function changeMembers(workspaceId: string, change: (tx: Prisma.TransactionClient) => Promise<void>) {
    await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Workspace" WHERE id = ${workspaceId} FOR UPDATE`;
      await change(tx);
      const owners = await tx.workspaceMember.count({ where: { workspaceId, role: "OWNER" } });
      if (owners === 0) throw new HttpError(409, "A workspace needs at least one owner");
    });
  }

  router.patch("/workspaces/:workspaceId/members/:userId", async (req, res) => {
    const workspaceId = idParam(req, "workspaceId");
    const userId = idParam(req, "userId");
    const { role: newRole } = roleBody.parse(req.body);
    await changeMembers(workspaceId, async (tx) => {
      // Checked inside the lock, so someone demoted a moment ago can't still act as owner.
      await requireWorkspaceRole(tx, currentUser(req).id, workspaceId, "OWNER");
      const { count } = await tx.workspaceMember.updateMany({
        where: { workspaceId, userId },
        data: { role: newRole },
      });
      if (count === 0) throw new HttpError(404, "Member not found");
    });
    await accessChanged({ userId });
    res.status(204).end();
  });

  router.delete("/workspaces/:workspaceId/members/:userId", async (req, res) => {
    const workspaceId = idParam(req, "workspaceId");
    const userId = idParam(req, "userId");
    const me = currentUser(req).id;
    await changeMembers(workspaceId, async (tx) => {
      // Anyone may leave; removing someone else takes an owner.
      await requireWorkspaceRole(tx, me, workspaceId, userId === me ? "VIEWER" : "OWNER");
      const { count } = await tx.workspaceMember.deleteMany({ where: { workspaceId, userId } });
      if (count === 0) throw new HttpError(404, "Member not found");
      // Also drop their board-level roles, or they would keep access to boards they created.
      await tx.boardMember.deleteMany({ where: { userId, board: { workspaceId } } });
    });
    await accessChanged({ userId });
    res.status(204).end();
  });

  return router;
}
