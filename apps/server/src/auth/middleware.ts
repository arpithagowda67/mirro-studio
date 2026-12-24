import type { Request, RequestHandler } from "express";
import type { User } from "@mirro/db";
import { HttpError } from "../errors.ts";
import { expiryOf, type TokenService } from "./tokens.ts";

const signIns = new WeakMap<Request, { user: User; expiresAt: number }>();

/** Rejects the request with 401 unless it carries a valid Bearer token. */
export function requireAuth(tokens: TokenService): RequestHandler {
  return async (req, _res, next) => {
    const token = /^Bearer (\S+)$/i.exec(req.headers.authorization ?? "")?.[1];
    const user = token ? await tokens.authenticate(token) : null;
    if (!token || !user) throw new HttpError(401, "Please sign in");
    signIns.set(req, { user, expiresAt: expiryOf(token) });
    next();
  };
}

/** The signed-in user. Only valid in routes placed after requireAuth. */
export const currentUser = (req: Request): User => signInOf(req).user;

/** When the token of this request stops working, in milliseconds since 1970. */
export const signInExpiry = (req: Request): number => signInOf(req).expiresAt;

function signInOf(req: Request) {
  const signIn = signIns.get(req);
  if (!signIn) throw new Error("currentUser used on a route without requireAuth");
  return signIn;
}
