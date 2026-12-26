import { randomInt, randomUUID } from "node:crypto";
import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { importObjects, type CanvasObject, type Color, type ObjectType } from "@mirro/board";
import type { PrismaClient } from "@mirro/db";
import type { TokenService } from "../auth/tokens.ts";
import type { BoardAccess } from "../live/gateway.ts";
import { publicUser } from "../users.ts";
import { createWorkspace } from "../workspaces/routes.ts";

// "Try the demo" on the sign-in page. Every visitor gets an account and a board of their own, so that
// nobody can lock others out or change what they see, as with one shared password.

/** Not a password hash, so nobody can sign in to these accounts with a password. */
const NO_PASSWORD = "none";
/**
 * Writes the welcome comment on every demo board. All of them share this one account. Its "address" isn't
 * a valid one, so nobody can register it first and look into other people's demos.
 */
const GUIDE = { email: "demo-guide", name: "Asha from Mirro", color: "#7c3aed", passwordHash: NO_PASSWORD };

const welcome = (name: string) => `@${name} Welcome! This board is yours, so change anything. Three things to try:
1. Click AI, then "Select all notes" and "Group selected notes".
2. Click AI, then "Critique this board". Two notes don't agree.
3. Click Share, create a link and open it in a private window to work together live.`;

/** Loose notes for the AI to group, two of which contradict each other, and a small diagram. */
export function sampleObjects(): CanvasObject[] {
  const objects: CanvasObject[] = [];
  const add = (type: ObjectType, x: number, y: number, w: number, h: number, text: string, color: Color) =>
    objects.push({ id: randomUUID(), type, x, y, w, h, text, color, z: objects.length + 1 });
  const ideas = [
    "Checkout freezes on older phones", "Customers ask for gift cards", "Launch the shop on 3 March", "Search takes 8 seconds to load",
    "Add a wishlist for favourite plants", "Launch in June, after the trade fair", "Plant photos load slowly", "Care tips on every plant page",
  ];
  ideas.forEach((text, i) => add("sticky", 100 + (i % 4) * 220, 60 + Math.floor(i / 4) * 220, 200, 200, text, "yellow"));
  add("frame", 100, 510, 860, 190, "Order flow", "slate");
  const steps = ["Choose plants", "Pay online", "Pack the order", "Deliver"];
  steps.forEach((text, i) => {
    const x = 120 + i * 216;
    const isEnd = i === 0 || i === steps.length - 1;
    add(isEnd ? "ellipse" : "rect", x, 565, 160, 90, text, isEnd ? "green" : "blue");
    if (i < steps.length - 1) add("connector", x + 164, 610, 48, 0, "", "slate");
  });
  return objects;
}

export function demoRoute(db: PrismaClient, tokens: TokenService, boards: BoardAccess, limit: number): Router {
  const router = Router();
  const limiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: "Too many demos were started from here. Please try again later, or create an account." },
  });

  router.post("/auth/demo", limiter, async (_req, res) => {
    // Numbered, so that two windows with a demo can be told apart on one board.
    const name = `Guest ${randomInt(100, 1000)}`;
    // Not `upsert`, which fails when the first two visitors come at the same moment.
    await db.user.createMany({ data: GUIDE, skipDuplicates: true });
    const guide = await db.user.findUniqueOrThrow({ where: { email: GUIDE.email } });
    const { user, boardId } = await db.$transaction(async (tx) => {
      const user = await tx.user.create({
        data: { name, email: `demo-${randomUUID()}@example.test`, color: "#2563eb", passwordHash: NO_PASSWORD },
      });
      const workspace = await createWorkspace(tx, user.id, "My workspace");
      const board = await tx.board.create({
        data: {
          workspaceId: workspace.id, title: "Demo: plan a plant shop", createdById: user.id,
          members: { create: { userId: guide.id, role: "COMMENTER" } },
        },
      });
      return { user, boardId: board.id };
    });
    await boards.edit(boardId, { userId: user.id, tokenVersion: user.tokenVersion }, (doc) => importObjects(doc, sampleObjects()));
    const comment = await db.comment.create({
      data: {
        boardId, authorId: guide.id, body: welcome(name),
        mentions: { create: { userId: user.id } },
        notifications: { create: { userId: user.id, boardId, type: "MENTION" } },
      },
    });
    res.status(201).json({ token: await tokens.issue(user), user: publicUser(user), boardId, commentId: comment.id });
  });
  return router;
}
