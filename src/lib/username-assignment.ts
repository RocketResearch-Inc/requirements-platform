import { randomBytes } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { generateDefaultUsernameBase, validateProfileInput } from "./profile-service.ts";

/**
 * Ensures a user has a clean unique `@username`.
 * If `preferred` is supplied and valid, tries that first; otherwise derives a base
 * slug from `name`/`email` and appends a short random suffix on collision.
 */
export async function assignUsernameIfMissing(
  prisma: Pick<PrismaClient, "user">,
  userId: string,
  opts: { preferred?: string | null; name?: string | null; email?: string | null; overwrite?: boolean } = {},
): Promise<string | null> {
  if (!prisma?.user?.findUnique || !prisma?.user?.update) return null;
  const existing = await prisma.user
    .findUnique({
      where: { id: userId },
      select: { username: true, name: true, email: true },
    })
    .catch(() => null);
  if (!existing) return null;
  if (existing.username && !opts.overwrite) return existing.username;

  let base: string | null = null;
  if (opts.preferred && opts.preferred.trim().length > 0) {
    const validated = validateProfileInput({ username: opts.preferred });
    if (validated.ok && validated.data.username) {
      base = validated.data.username;
    }
  }
  if (!base) {
    base = generateDefaultUsernameBase(opts.name ?? existing.name, opts.email ?? existing.email);
  }

  for (let attempt = 0; attempt < 6; attempt += 1) {
    const candidate =
      attempt === 0
        ? base
        : `${base.slice(0, 24)}-${randomBytes(2).toString("hex")}`;
    try {
      const updated = await prisma.user.update({
        where: { id: userId },
        data: { username: candidate },
        select: { username: true },
      });
      return updated.username;
    } catch (err) {
      const isUnique = Boolean(
        err && typeof err === "object" && "code" in err && (err as { code?: unknown }).code === "P2002",
      );
      if (!isUnique) return existing.username ?? null;
    }
  }
  return existing.username ?? null;
}
