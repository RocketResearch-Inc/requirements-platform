import { PrismaClient } from "@prisma/client";

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined;
  prismaShutdownRegistered: boolean | undefined;
};

// Always cache the singleton on globalThis (including in production!) so
// separate Next.js standalone route/proxy bundles inside the same Node process
// share one PrismaClient and strictly obey the configured connection_limit.
export const db =
  globalForPrisma.prisma ??
  new PrismaClient({
    log: process.env.NODE_ENV === "development" ? ["warn", "error"] : [],
  });

globalForPrisma.prisma = db;

if (!globalForPrisma.prismaShutdownRegistered && typeof process !== "undefined" && typeof process.once === "function") {
  globalForPrisma.prismaShutdownRegistered = true;
  const disconnect = () => {
    void db.$disconnect().catch(() => undefined);
  };
  process.once("SIGTERM", disconnect);
  process.once("SIGINT", disconnect);
}
