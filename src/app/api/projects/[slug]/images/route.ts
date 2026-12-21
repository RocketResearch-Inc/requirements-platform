import { getCurrentEntitlementUser } from "@/lib/auth";
import { getConfig } from "@/lib/config";
import { db } from "@/lib/db";
import { handlePostProjectImage } from "@/lib/image-route-handlers";
import { createLocalFileImageStore } from "@/lib/image-storage";
import type { ImageProjectContext, ProjectImageRepository } from "@/lib/images-service";

export const runtime = "nodejs";

interface RouteContext {
  params: Promise<{ slug: string }>;
}

const prismaUploadImageRepo: Pick<ProjectImageRepository, "countByProject" | "createImage"> = {
  async countByProject(projectId) {
    return db.projectImage.count({ where: { projectId } });
  },
  async createImage(data) {
    return db.projectImage.create({ data });
  },
};

async function loadImageProject(slug: string): Promise<ImageProjectContext | null> {
  const project = await db.project.findUnique({
    where: { slug },
    include: {
      invites: {
        select: { invitedUserId: true, email: true, token: true, expiresAt: true, revokedAt: true },
      },
      acceptedSolution: { select: { authorId: true } },
    },
  });
  if (!project) return null;
  return {
    id: project.id,
    slug: project.slug,
    authorId: project.authorId,
    visibility: project.visibility,
    status: project.status,
    acceptedSolutionAuthorId: project.acceptedSolution?.authorId ?? null,
    invites: project.invites,
  };
}

export async function POST(request: Request, context: RouteContext) {
  const { slug } = await context.params;
  const config = getConfig();
  return handlePostProjectImage(request, slug, {
    config,
    getUser: getCurrentEntitlementUser,
    loadProject: loadImageProject,
    repo: prismaUploadImageRepo,
    store: createLocalFileImageStore(config.uploadStorageDir),
  });
}
