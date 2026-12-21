import { getCurrentEntitlementUser } from "@/lib/auth";
import { getConfig } from "@/lib/config";
import { db } from "@/lib/db";
import { handleDeleteProjectImage, handleGetProjectImage } from "@/lib/image-route-handlers";
import { createLocalFileImageStore } from "@/lib/image-storage";
import type { ImageProjectContext, ProjectImageRepository } from "@/lib/images-service";

export const runtime = "nodejs";

interface RouteContext {
  params: Promise<{ slug: string; imageId: string }>;
}

const prismaImageRepo: Pick<ProjectImageRepository, "findById" | "deleteImage"> = {
  async findById(imageId) {
    return db.projectImage.findUnique({ where: { id: imageId } });
  },
  async deleteImage(imageId) {
    await db.projectImage.delete({ where: { id: imageId } });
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

export async function GET(request: Request, context: RouteContext) {
  const { slug, imageId } = await context.params;
  const config = getConfig();
  return handleGetProjectImage(request, slug, imageId, {
    config,
    getUser: getCurrentEntitlementUser,
    loadProject: loadImageProject,
    repo: prismaImageRepo,
    store: createLocalFileImageStore(config.uploadStorageDir),
  });
}

export async function DELETE(request: Request, context: RouteContext) {
  const { slug, imageId } = await context.params;
  const config = getConfig();
  return handleDeleteProjectImage(request, slug, imageId, {
    config,
    getUser: getCurrentEntitlementUser,
    loadProject: loadImageProject,
    repo: prismaImageRepo,
    store: createLocalFileImageStore(config.uploadStorageDir),
  });
}
