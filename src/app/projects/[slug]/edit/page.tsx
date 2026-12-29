import { notFound, redirect } from "next/navigation";
import { canAccessAiPilot } from "@/lib/ai/pilot";
import { FeaturedToggle } from "@/components/FeaturedToggle";
import { getCurrentEntitlementUser } from "@/lib/auth";
import { getConfig } from "@/lib/config";
import { db } from "@/lib/db";
import { canFeatureProject, canManageOwnedResource, isProMemberActive } from "@/lib/entitlements";
import { buildProjectImageUrl } from "@/lib/images-service";
import { ProjectEditForm } from "@/components/ProjectEditForm";
import { ProjectImagesManager } from "@/components/ProjectImagesManager";

interface EditProjectPageProps {
  params: Promise<{ slug: string }>;
}

export default async function EditProjectPage({ params }: EditProjectPageProps) {
  const { slug } = await params;
  const config = getConfig();
  const user = await getCurrentEntitlementUser().catch(() => null);

  if (!user) {
    redirect(`/signin?returnTo=${encodeURIComponent(`/projects/${slug}/edit`)}`);
  }

  const project = await db.project.findUnique({
    where: { slug },
    include: {
      bounty: {
        select: { status: true },
      },
      requirements: {
        orderBy: { order: "asc" },
      },
      images: {
        where: { hiddenAt: null },
        orderBy: { order: "asc" },
        select: { id: true, altText: true, mimeType: true, byteSize: true },
      },
      _count: {
        select: { solutions: true },
      },
    },
  });

  if (!project || !canManageOwnedResource(user, project.authorId, config)) {
    notFound();
  }

  if (project.status === "ACCEPTED" || project.status === "CANCELLED") {
    redirect(`/projects/${encodeURIComponent(project.slug)}`);
  }

  const showAiPixelArt =
    config.aiPixelArtEnabled &&
    canAccessAiPilot(user) &&
    (!config.aiRequirePro || isProMemberActive(user) || config.proBillingEnabled || config.billingProvider === "mock");

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div>
        <span className="rounded-full border border-sky-400/30 bg-sky-400/10 px-3 py-1 font-mono text-xs uppercase text-sky-300">
          Author Settings
        </span>
        <h1 className="mt-3 text-3xl font-extrabold tracking-tight text-slate-100">Edit Requirements</h1>
        <p className="mt-1.5 text-sm text-slate-400">
          Update structured requirements, deliverable criteria, or switch between public and private visibility at any
          time.
        </p>
      </div>

      <ProjectEditForm
        slug={project.slug}
        hasSubmittedSolutions={project._count.solutions > 0}
        hasFundedBounty={project.bounty?.status === "FUNDED"}
        initial={{
          title: project.title,
          description: project.description,
          deliverable: project.deliverable,
          acceptanceChecks: project.acceptanceChecks ?? "",
          tags: project.tags,
          visibility: project.visibility,
          requirements: project.requirements.map((r) => ({
            title: r.title,
            details: r.details ?? undefined,
            priority: r.priority,
          })),
        }}
      />

      <ProjectImagesManager
        slug={project.slug}
        canManage={true}
        uploadsEnabled={config.imageUploadsEnabled}
        initialImages={project.images.map((img) => ({
          id: img.id,
          url: buildProjectImageUrl(project.slug, img.id),
          altText: img.altText,
          mimeType: img.mimeType,
          byteSize: img.byteSize,
        }))}
        projectTitle={project.title}
        projectDescription={project.description}
        projectVisibility={project.visibility}
        aiPixelArtEnabled={showAiPixelArt}
        aiAllowPrivateProjects={config.aiAllowPrivateProjects}
        aiRequirePro={config.aiRequirePro}
        isProActive={isProMemberActive(user)}
        aiPixelArtMonthlyLimit={config.aiPixelArtMonthlyLimit}
        aiArtProcessor={config.aiArtProcessor}
      />

      {canFeatureProject(user, project, config) && (
        <FeaturedToggle
          slug={project.slug}
          initialFeaturedUntil={project.featuredUntil ? project.featuredUntil.toISOString() : null}
        />
      )}
    </div>
  );
}
