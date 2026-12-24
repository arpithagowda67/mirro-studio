import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "./generated/client.ts";

export * from "./generated/client.ts";

export function createDb(connectionString: string): PrismaClient {
  return new PrismaClient({
    adapter: new PrismaPg({ connectionString }),
    // Prisma gives up after 2 seconds without a free connection, which a burst of sign-ups can exceed.
    transactionOptions: { maxWait: 10_000, timeout: 10_000 },
  });
}
