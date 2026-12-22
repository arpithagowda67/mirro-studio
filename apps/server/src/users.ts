import type { User } from "@mirro/db";

/** The only user fields that ever leave the server. */
export const publicUser = ({ id, name, email, color }: User) => ({ id, name, email, color });
