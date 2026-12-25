import { z } from "zod";
import { aiSettings } from "@mirro/ai";

/** Hosting panels often store a setting that was left empty as "", which means the same as not set. */
const blankAsUnset = (value: unknown) => (typeof value === "string" && value.trim() === "" ? undefined : value);

const schema = z.object({
  DATABASE_URL: z.string().min(1),
  JWT_SECRET: z.string().min(32),
  PORT: z.coerce.number().int().default(4000),
  WEB_ORIGIN: z
    .string()
    .default("http://localhost:5173")
    .transform((value) => value.split(",").map((origin) => origin.trim())),
  /** Folder of the built website, if the API should serve it too. Then one address is enough for everything. */
  WEB_DIR: z.preprocess(blankAsUnset, z.string().optional()),
  /** The contest's test endpoints (see boards/evaluation.ts). On only if this is exactly "true". */
  ENABLE_EVAL_API: z
    .string()
    .optional()
    .transform((value) => value === "true"),
  /** How many test boards one address may create in 15 minutes. */
  EVAL_RATE_LIMIT: z.preprocess(blankAsUnset, z.coerce.number().int().positive().default(300)),
  /**
   * How many of the host's own proxies stand in front of the API. They note the visitor's address in
   * X-Forwarded-For, and only what the last so many of them noted is believed. 0 ignores the header.
   */
  TRUST_PROXY: z.preprocess(blankAsUnset, z.string().trim().regex(/^\d$/).default("0").transform(Number)),
  ...aiSettings,
  /** Whether the API also works on the AI jobs. For hosting without a separate worker. On only if exactly "true". */
  AI_IN_API: z
    .string()
    .optional()
    .transform((value) => value === "true"),
});

export type Config = z.infer<typeof schema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  // Render tells each app its public address, so nobody has to type it.
  const result = schema.safeParse({ ...env, WEB_ORIGIN: env.WEB_ORIGIN?.trim() || env.RENDER_EXTERNAL_URL });
  if (!result.success) {
    // Name the bad variables only, so secret values never reach the logs.
    const names = result.error.issues.map((issue) => issue.path.join(".")).join(", ");
    throw new Error(`Invalid environment variables: ${names}. See .env.example`);
  }
  return result.data;
}
