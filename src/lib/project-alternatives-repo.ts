import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import type { ProjectAlternativeRepo } from "@/lib/project-alternatives-service";

function createPrismaAlternativeRepo(db: Prisma.TransactionClient): ProjectAlternativeRepo {
  return {
    listByProjectId: (projectId) =>
      db.projectAlternative.findMany({
        where: { projectId },
        orderBy: { updatedAt: "desc" },
        include: { author: { select: { username: true, name: true } } },
      }),
    findById: (id) =>
      db.projectAlternative.findUnique({
        where: { id },
        include: { author: { select: { username: true, name: true } } },
      }),
    countByProjectId: (projectId) =>
      db.projectAlternative.count({ where: { projectId } }),
    findByProjectAndName: (projectId, nameNormalized) =>
      db.projectAlternative.findUnique({
        where: { projectId_nameNormalized: { projectId, nameNormalized } },
        select: { id: true },
      }),
    create: (data) =>
      db.projectAlternative.create({
        data,
        include: { author: { select: { username: true, name: true } } },
      }),
    update: (id, data) =>
      db.projectAlternative.update({
        where: { id },
        data,
        include: { author: { select: { username: true, name: true } } },
      }),
    delete: async (id) => {
      await db.projectAlternative.delete({ where: { id } });
    },
  };
}

async function loadProjectForAlternatives(db: Prisma.TransactionClient, slug: string) {
  return db.project.findUnique({
    where: { slug },
    select: {
      id: true,
      slug: true,
      authorId: true,
      title: true,
      description: true,
      deliverable: true,
      tags: true,
      visibility: true,
      status: true,
      voteCount: true,
      requirements: {
        orderBy: { order: "asc" },
        select: { id: true, order: true, title: true, details: true, priority: true },
      },
      acceptedSolution: { select: { authorId: true } },
      invites: {
        select: {
          invitedUserId: true,
          email: true,
          token: true,
          expiresAt: true,
          revokedAt: true,
        },
      },
    },
  });
}

// Serialize the cap, duplicate check and write against edits to the same project.
// Re-read visibility and invitations after acquiring the parent lock.
export function withAlternatives<T>(
  slug: string,
  write: boolean,
  callback: (project: Awaited<ReturnType<typeof loadProjectForAlternatives>>, repo: ProjectAlternativeRepo) => Promise<T>,
) {
  return db.$transaction(async tx => {
    if (write) await tx.$queryRaw`SELECT id FROM "Project" WHERE slug = ${slug} FOR NO KEY UPDATE`;
    const project = await loadProjectForAlternatives(tx, slug);
    return callback(project, createPrismaAlternativeRepo(tx));
  }, { isolationLevel: write ? "ReadCommitted" : "RepeatableRead" });
}
