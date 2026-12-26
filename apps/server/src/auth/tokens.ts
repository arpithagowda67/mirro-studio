import { decodeJwt, jwtVerify, SignJWT } from "jose";
import type { PrismaClient, User } from "@mirro/db";

const ALGORITHM = "HS256";
/** After this everyone signs in again. */
const LIFETIME = "24h";

export interface TokenService {
  issue(user: Pick<User, "id" | "tokenVersion">, lifetime?: string): Promise<string>;
  /** Returns the current user, or null if the token is invalid, expired or revoked. */
  authenticate(token: string): Promise<User | null>;
}

/** When a token that was already checked stops working, in milliseconds since 1970. */
export const expiryOf = (token: string) => (decodeJwt(token).exp ?? 0) * 1000;

export function createTokenService(secret: string, db: PrismaClient): TokenService {
  const key = new TextEncoder().encode(secret);
  return {
    issue: (user, lifetime = LIFETIME) =>
      new SignJWT({ ver: user.tokenVersion })
        .setProtectedHeader({ alg: ALGORITHM })
        .setSubject(user.id)
        .setIssuedAt()
        .setExpirationTime(lifetime)
        .sign(key),

    async authenticate(token) {
      const payload = await jwtVerify(token, key, { algorithms: [ALGORITHM] }).then(
        (result) => result.payload,
        () => null,
      );
      if (!payload?.sub) return null;
      const user = await db.user.findUnique({ where: { id: payload.sub } });
      return user && user.tokenVersion === payload.ver ? user : null;
    },
  };
}
