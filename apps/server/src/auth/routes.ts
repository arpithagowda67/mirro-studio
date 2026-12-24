import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { Prisma, type PrismaClient } from "@mirro/db";
import { HttpError } from "../errors.ts";
import type { AccessChanged } from "../live/gateway.ts";
import { publicUser } from "../users.ts";
import { email, text } from "../validation.ts";
import { createWorkspace } from "../workspaces/routes.ts";
import { currentUser, requireAuth } from "./middleware.ts";
import { hashPassword, verifyPassword } from "./password.ts";
import type { TokenService } from "./tokens.ts";

const COLORS = ["#e11d48", "#ea580c", "#ca8a04", "#16a34a", "#0891b2", "#2563eb", "#7c3aed", "#c026d3"];
const newPassword = z.string().min(8).max(128);
const color = z.string().regex(/^#[0-9a-f]{6}$/i);

const registerBody = z.object({ name: text(80), email, password: newPassword });
const loginBody = z.object({ email, password: z.string().max(128) });
const profileBody = z.object({ name: text(80), color }).partial();
const passwordBody = z.object({ currentPassword: z.string().max(128), newPassword });

export interface AuthDeps {
  db: PrismaClient;
  tokens: TokenService;
  accessChanged: AccessChanged;
  /** Attempts allowed per IP address in 15 minutes. */
  authRateLimit: number;
}

export function authRoutes({ db, tokens, accessChanged, authRateLimit }: AuthDeps): Router {
  const router = Router();
  const limiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: authRateLimit,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: "Too many attempts. Please try again later." },
  });
  // Checked when the email is unknown, so both failures take the same time.
  const dummyHash = hashPassword("no-such-user");

  router.post("/auth/register", limiter, async (req, res) => {
    const body = registerBody.parse(req.body);
    const passwordHash = await hashPassword(body.password);
    const user = await db
      .$transaction(async (tx) => {
        const created = await tx.user.create({
          data: {
            name: body.name,
            email: body.email,
            passwordHash,
            color: COLORS[Math.floor(Math.random() * COLORS.length)]!,
          },
        });
        await createWorkspace(tx, created.id, "My workspace");
        return created;
      })
      .catch((err: unknown) => {
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
          throw new HttpError(409, "An account with this email already exists");
        }
        throw err;
      });
    res.status(201).json({ token: await tokens.issue(user), user: publicUser(user) });
  });

  router.post("/auth/login", limiter, async (req, res) => {
    const body = loginBody.parse(req.body);
    const user = await db.user.findUnique({ where: { email: body.email } });
    const valid = await verifyPassword(body.password, user?.passwordHash ?? (await dummyHash));
    if (!user || !valid) throw new HttpError(401, "Incorrect email or password");
    res.json({ token: await tokens.issue(user), user: publicUser(user) });
  });

  const auth = requireAuth(tokens);

  router.get("/me", auth, (req, res) => {
    res.json({ user: publicUser(currentUser(req)) });
  });

  router.patch("/me", auth, async (req, res) => {
    const data = profileBody.parse(req.body);
    const user = await db.user.update({ where: { id: currentUser(req).id }, data });
    res.json({ user: publicUser(user) });
  });

  router.post("/me/password", auth, limiter, async (req, res) => {
    const body = passwordBody.parse(req.body);
    const { id, passwordHash } = currentUser(req);
    if (!(await verifyPassword(body.currentPassword, passwordHash))) {
      throw new HttpError(400, "Your current password is incorrect");
    }
    const user = await db.user.update({
      where: { id },
      data: { passwordHash: await hashPassword(body.newPassword), tokenVersion: { increment: 1 } },
    });
    await accessChanged({ userId: id });
    // Every older token is now invalid, so give this session a new one.
    res.json({ token: await tokens.issue(user) });
  });

  return router;
}
