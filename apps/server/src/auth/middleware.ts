import type { Request, RequestHandler } from "express";
import type { User } from "@mirro/db";
import { HttpError } from "../errors.ts";
import type { TokenService } from "./tokens.ts";

const users = new WeakMap<Request, User>();

/** Rejects the request with 401 unless it carries a valid Bearer token. */
export function requireAuth(tokens: TokenService): RequestHandler {
  return async (req, _res, next) => {
    const token = /^Bearer (\S+)$/i.exec(req.headers.authorization ?? "")?.[1];
    const user = token ? await tokens.authenticate(token) : null;
    if (!user) throw new HttpError(401, "Please sign in");
    users.set(req, user);
    next();
  };
}

/** The signed-in user. Only valid in routes placed after requireAuth. */
export function currentUser(req: Request): User {
  const user = users.get(req);
  if (!user) throw new Error("currentUser used on a route without requireAuth");
  return user;
}
