import type { Request } from "express";
import { z } from "zod";
import { HttpError } from "./errors.ts";

/** Trimmed, non-empty text. PostgreSQL cannot store NUL characters, so they are rejected here. */
export const text = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((value) => !value.includes("\0"), "Contains an unsupported character");

export const email = z.string().trim().toLowerCase().max(254).pipe(z.email());

export const role = z.enum(["OWNER", "EDITOR", "COMMENTER", "VIEWER"]);

/** Reads a UUID from the URL. A malformed ID can't exist, so it is a 404. */
export function idParam(req: Request, name: string): string {
  const result = z.uuid().safeParse(req.params[name]);
  if (!result.success) throw new HttpError(404, "Not found");
  return result.data;
}
