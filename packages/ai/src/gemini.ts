import type { AiSettings } from "./settings.ts";

export interface AiRequest {
  /** What to do. Never contains anything that users wrote. */
  instructions: string;
  /** What users wrote, as JSON. */
  data: string;
  /** JSON Schema that the answer has to follow. */
  schema: Record<string, unknown>;
  signal: AbortSignal;
}

/** Answers with JSON text, or fails with an AiError. The tests use one that doesn't need Google. */
export type AiModel = (request: AiRequest) => Promise<string>;

/** A failure whose message is meant for the user. It never contains details from Google. */
export class AiError extends Error {
  /** What went wrong, for the log. */
  readonly reason: string;
  constructor(reason: string, message: string) {
    super(message);
    this.reason = reason;
  }
}

/** Only the status is looked at: the SDK's errors also hold the request and Google's whole answer. */
function explain(error: unknown): AiError {
  const status = error && typeof error === "object" && "status" in error ? error.status : undefined;
  if (status === 429) {
    return new AiError("http 429", "The free AI quota is used up for now. Wait a few minutes and try again. If that doesn't help, it resets within a day.");
  }
  if (status === 400 || status === 401 || status === 403 || status === 404) {
    return new AiError(`http ${status}`, "The AI service refused the request. The app's AI settings may need attention.");
  }
  if (typeof status === "number") return new AiError(`http ${status}`, "The AI service has a problem right now. Please try again later.");
  return new AiError("no connection", "The AI service couldn't be reached. Please try again later.");
}

/**
 * Gemini through Google's Interactions API. One job is exactly one request: the SDK would otherwise
 * repeat a failed one up to four times and continue long answers by itself, which all uses up quota.
 */
export function createGemini(settings: AiSettings, baseUrl?: string): AiModel {
  const { GEMINI_API_KEY: apiKey, GEMINI_MODEL: model } = settings;
  if (!apiKey) throw new Error("GEMINI_API_KEY is not set");
  // The SDK is large, so it is loaded when it is needed for the first time.
  let client: Promise<InstanceType<typeof import("@google/genai").GoogleGenAI>> | undefined;
  const connect = async () => {
    const { GoogleGenAI } = await import("@google/genai");
    return new GoogleGenAI({ apiKey, ...(baseUrl && { httpOptions: { baseUrl } }) });
  };

  return async ({ instructions, data, schema, signal }) => {
    const { interactions } = await (client ??= connect());
    let answer;
    try {
      answer = await interactions.create(
        {
          model,
          system_instruction: instructions,
          input: data,
          response_format: { type: "text", mime_type: "application/json", schema },
          generation_config: { max_output_tokens: settings.AI_MAX_OUTPUT_TOKENS, thinking_level: "low" },
          // Google shouldn't keep the conversation for later retrieval.
          store: false,
          automatic_continuation: false,
        },
        // The time limit is the caller's signal. The SDK's own `timeout` didn't end a slow request.
        { maxRetries: 0, signal },
      );
    } catch (error) {
      throw explain(error);
    }
    if (answer.status !== "completed" || !answer.output_text) {
      const tooLong = answer.status === "incomplete" || answer.status === "requires_continuation";
      throw new AiError(
        `answer ${answer.status}`,
        tooLong ? "The AI's answer was too long. Try with less text." : "The AI gave no answer. Try again, or word it differently.",
      );
    }
    return answer.output_text;
  };
}
