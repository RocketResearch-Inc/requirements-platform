import { PrismaClient } from "@prisma/client";

const DEFAULT_PROD_CONNECTION_LIMIT = 2;
const DEFAULT_POOL_TIMEOUT_SECONDS = 15;

export function resolveBoundedDatabaseUrl(
  rawUrl: string | undefined,
  env: Record<string, string | undefined> = process.env,
): string | undefined {
  if (!rawUrl || !/^postgres(?:ql)?:\/\//i.test(rawUrl)) return rawUrl;
  if (env.NODE_ENV !== "production") return rawUrl;

  const overrideRaw = env.PRISMA_CONNECTION_LIMIT?.trim();
  const parsedOverride = overrideRaw && /^[1-9]\d?$/.test(overrideRaw) ? Number(overrideRaw) : null;
  const maxPool = parsedOverride && parsedOverride <= 20 ? parsedOverride : DEFAULT_PROD_CONNECTION_LIMIT;

  try {
    const parsed = new URL(rawUrl);
    const existingRaw = parsed.searchParams.get("connection_limit")?.trim();
    const existing = existingRaw && /^[1-9]\d*$/.test(existingRaw) ? Number(existingRaw) : null;
    const effective = existing ? Math.min(existing, maxPool) : maxPool;
    parsed.searchParams.set("connection_limit", String(effective));
    if (!parsed.searchParams.has("pool_timeout")) {
      parsed.searchParams.set("pool_timeout", String(DEFAULT_POOL_TIMEOUT_SECONDS));
    }
    return parsed.toString();
  } catch {
    return rawUrl;
  }
}

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined;
  prismaShutdownRegistered: boolean | undefined;
};

// Always cache the singleton on globalThis (including in production!) and bound
// the runtime pool so separate Next.js standalone route/proxy bundles share one
// PrismaClient and two overlapping rolling-deploy containers stay within tight
// PostgreSQL role CONNECTION LIMITs.
const datasourceUrl = resolveBoundedDatabaseUrl(process.env.DATABASE_URL);

export const db =
  globalForPrisma.prisma ??
  new PrismaClient({
    ...(datasourceUrl ? { datasourceUrl } : {}),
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
