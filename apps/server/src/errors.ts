import type { ErrorRequestHandler, RequestHandler } from "express";
import type { Logger } from "pino";
import { ZodError } from "zod";

/** An error whose message is safe to show to the client. */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export const notFound: RequestHandler = (_req, _res, next) => next(new HttpError(404, "Not found"));

function clientErrorStatus(err: unknown): number | undefined {
  // Express body-parser errors (malformed JSON, body too large) carry a 4xx status.
  const status = err instanceof Error && "status" in err ? err.status : undefined;
  return typeof status === "number" && status >= 400 && status < 500 ? status : undefined;
}

export function errorHandler(log: Logger): ErrorRequestHandler {
  return (err: unknown, _req, res, next) => {
    if (res.headersSent) return next(err);
    if (err instanceof ZodError) {
      res.status(400).json({
        error: "Invalid request",
        details: err.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message })),
      });
      return;
    }
    if (err instanceof HttpError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    const status = clientErrorStatus(err);
    if (status) {
      res.status(status).json({ error: "Invalid request" });
      return;
    }
    log.error({ err }, "Unhandled error");
    res.status(500).json({ error: "Something went wrong" });
  };
}
