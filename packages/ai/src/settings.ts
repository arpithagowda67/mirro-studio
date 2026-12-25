import { z } from "zod";

/** Hosting panels often store a setting that was left empty as "", which means the same as not set. */
const orDefault = <T extends z.ZodType>(schema: T) =>
  z.preprocess((value) => (typeof value === "string" && value.trim() === "" ? undefined : value), schema);
const count = (fallback: number, max: number) => orDefault(z.coerce.number().int().min(1).max(max).default(fallback));

/** The AI settings, for the API and the worker alike. The limits stay below what Google's free tier showed in December 2026. */
export const aiSettings = {
  /** Secret. Without it, the AI features are off and everything else works. */
  GEMINI_API_KEY: orDefault(z.string().trim().optional()),
  GEMINI_MODEL: orDefault(z.string().trim().default("gemini-3.5-flash-lite")),
  /** How many AI requests one person may make in an hour. */
  AI_USER_HOURLY_LIMIT: count(15, 10_000),
  /** How many AI requests everyone together may make in 24 hours. */
  AI_DAILY_LIMIT: count(300, 100_000),
  /** How many requests go to Gemini in a minute. Further jobs wait their turn. */
  AI_REQUESTS_PER_MINUTE: count(10, 1_000),
  /** The most text from the board that one request may contain, in characters. */
  AI_MAX_INPUT_CHARS: count(30_000, 200_000),
  AI_MAX_OUTPUT_TOKENS: count(6_000, 60_000),
  AI_TIMEOUT_SECONDS: count(60, 300),
};

const schema = z.object(aiSettings);
export type AiSettings = z.infer<typeof schema>;

export function loadAiSettings(env: NodeJS.ProcessEnv = process.env): AiSettings {
  const result = schema.safeParse(env);
  if (!result.success) {
    // Name the bad variables only, so secret values never reach the logs.
    throw new Error(`Invalid environment variables: ${result.error.issues.map((issue) => issue.path.join(".")).join(", ")}. See .env.example`);
  }
  return result.data;
}
