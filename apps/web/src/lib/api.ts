// Empty in development, where Vite proxies /api to the local server.
export const baseUrl: string = import.meta.env.VITE_API_URL ?? "";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

interface TokenSource {
  get(): string | null;
  onRejected(token: string): void;
}
let tokenSource: TokenSource = { get: () => null, onRejected: () => {} };
export const setTokenSource = (source: TokenSource) => {
  tokenSource = source;
};

/** Every call to the backend goes through here: adds the token and turns failures into ApiError. */
export async function api<T = void>(path: string, method = "GET", body?: unknown, signal?: AbortSignal): Promise<T> {
  const token = tokenSource.get();
  let res: Response;
  try {
    res = await fetch(`${baseUrl}/api${path}`, {
      method,
      signal,
      headers: {
        ...(token && { Authorization: `Bearer ${token}` }),
        ...(body !== undefined && { "Content-Type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, "The server can't be reached. Check your connection and try again.");
  }
  const data: unknown = await res.json().catch(() => undefined);
  if (!res.ok) {
    if (res.status === 401 && token) tokenSource.onRejected(token);
    const message =
      data && typeof data === "object" && "error" in data && typeof data.error === "string"
        ? data.error
        : "Something went wrong. Please try again.";
    throw new ApiError(res.status, message);
  }
  return data as T;
}

export const errorMessage = (err: unknown) =>
  err instanceof ApiError ? err.message : "Something went wrong. Please try again.";
