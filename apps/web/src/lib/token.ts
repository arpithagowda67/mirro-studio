/**
 * Whose token this is, or null if it can't be read. Only to know where to look in this browser: the
 * server checks the token itself with every request and connection.
 */
export function userIdOf(token: string): string | null {
  try {
    const { sub } = JSON.parse(atob(token.split(".")[1]!.replaceAll("-", "+").replaceAll("_", "/"))) as { sub?: unknown };
    return typeof sub === "string" ? sub : null;
  } catch {
    return null;
  }
}
