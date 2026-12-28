/**
 * Pure, XSS-safe JSON-LD builder for public non-draft project pages.
 * Strictly returns null for PRIVATE or DRAFT projects so non-public metadata
 * is never emitted into structured data tags.
 */

export interface ProjectJsonLdInput {
  appUrl: string;
  appName: string;
  slug: string;
  title: string;
  description: string;
  visibility: "PUBLIC" | "PRIVATE";
  status: string;
  tags: readonly string[];
  voteCount: number;
  requirementCount: number;
  createdAt?: Date | string | null;
  updatedAt?: Date | string | null;
  authorName: string;
  authorUsername?: string | null;
  imageUrl?: string | null;
  acceptedSolution?: {
    authorName: string;
    authorUsername?: string | null;
    repositoryUrl?: string | null;
    deliverableUrl?: string | null;
  } | null;
}

function toIsoDate(value: Date | string | null | undefined): string | undefined {
  if (!value) return undefined;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

export function buildPublicProjectJsonLd(input: ProjectJsonLdInput): Record<string, unknown> | null {
  if (input.visibility !== "PUBLIC" || input.status === "DRAFT") {
    return null;
  }

  const origin = input.appUrl.replace(/\/+$/, "");
  const canonicalUrl = `${origin}/projects/${encodeURIComponent(input.slug)}`;
  const summary = input.description.replace(/\s+/g, " ").trim().slice(0, 300);
  const datePublished = toIsoDate(input.createdAt);
  const dateModified = toIsoDate(input.updatedAt);

  const author: Record<string, unknown> = {
    "@type": "Person",
    name: input.authorUsername ? `@${input.authorUsername}` : input.authorName,
  };
  if (input.authorUsername) {
    author.url = `${origin}/u/${encodeURIComponent(input.authorUsername)}`;
  }

  const jsonLd: Record<string, unknown> = {
    "@context": "https://schema.org",
    "@type": "CreativeWork",
    name: input.title,
    description: summary,
    url: canonicalUrl,
    inLanguage: "en",
    isAccessibleForFree: true,
    publisher: {
      "@type": "Organization",
      name: input.appName,
      url: origin,
    },
    author,
    ...(datePublished ? { datePublished } : {}),
    ...(dateModified ? { dateModified } : {}),
    ...(input.tags.length > 0 ? { keywords: input.tags.join(", ") } : {}),
    ...(input.imageUrl ? { image: input.imageUrl } : {}),
    interactionStatistic: {
      "@type": "InteractionCounter",
      interactionType: "https://schema.org/LikeAction",
      userInteractionCount: input.voteCount,
    },
    additionalProperty: [
      {
        "@type": "PropertyValue",
        name: "Spec Status",
        value: input.status,
      },
      {
        "@type": "PropertyValue",
        name: "Requirements Count",
        value: input.requirementCount,
      },
    ],
  };

  if (input.status === "ACCEPTED" && input.acceptedSolution) {
    const sol = input.acceptedSolution;
    const solAuthor: Record<string, unknown> = {
      "@type": "Person",
      name: sol.authorUsername ? `@${sol.authorUsername}` : sol.authorName,
    };
    if (sol.authorUsername) {
      solAuthor.url = `${origin}/u/${encodeURIComponent(sol.authorUsername)}`;
    }
    jsonLd.workExample = {
      "@type": "SoftwareSourceCode",
      name: `Accepted Solution — ${input.title}`,
      author: solAuthor,
      ...(sol.repositoryUrl ? { codeRepository: sol.repositoryUrl } : {}),
      ...(sol.deliverableUrl ? { url: sol.deliverableUrl } : {}),
    };
  }

  return jsonLd;
}

/**
 * Escapes characters that could break out of a `<script type="application/ld+json">` tag.
 */
export function serializeJsonLd(data: Record<string, unknown>): string {
  return JSON.stringify(data)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}
