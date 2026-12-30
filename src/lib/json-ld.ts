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
 * Builds a structured `@graph` describing the site, publisher, and web
 * application for the public homepage and `/about` page.
 */
export function buildSiteGraphJsonLd(input: {
  appUrl: string;
  appName: string;
  description: string;
  featureList?: readonly string[];
}): Record<string, unknown> {
  const origin = input.appUrl.replace(/\/+$/, "");
  return {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "WebSite",
        "@id": `${origin}/#website`,
        name: input.appName,
        url: origin,
        description: input.description,
        potentialAction: {
          "@type": "SearchAction",
          target: `${origin}/explore?q={search_term_string}`,
          "query-input": "required name=search_term_string",
        },
      },
      {
        "@type": "Organization",
        "@id": `${origin}/#organization`,
        name: input.appName,
        url: origin,
        logo: `${origin}/og-card.png`,
      },
      {
        "@type": "SoftwareApplication",
        "@id": `${origin}/#app`,
        name: input.appName,
        applicationCategory: "DeveloperApplication",
        operatingSystem: "Web",
        url: origin,
        description: input.description,
        isAccessibleForFree: true,
        offers: {
          "@type": "Offer",
          price: "0",
          priceCurrency: "USD",
        },
        ...(input.featureList && input.featureList.length > 0
          ? { featureList: [...input.featureList] }
          : {}),
      },
    ],
  };
}

/**
 * Builds CollectionPage + ItemList JSON-LD for criteria-qualified public
 * `/topics/[tag]` hubs.
 */
export function buildTopicCollectionJsonLd(input: {
  appUrl: string;
  appName: string;
  slug: string;
  label: string;
  description: string;
  items: readonly { slug: string; title: string }[];
}): Record<string, unknown> {
  const origin = input.appUrl.replace(/\/+$/, "");
  const pageUrl = `${origin}/topics/${encodeURIComponent(input.slug)}`;
  return {
    "@context": "https://schema.org",
    "@type": "CollectionPage",
    name: `${input.label} Software Requirements — ${input.appName}`,
    description: input.description,
    url: pageUrl,
    isPartOf: { "@id": `${origin}/#website` },
    mainEntity: {
      "@type": "ItemList",
      numberOfItems: input.items.length,
      itemListElement: input.items.map((item, idx) => ({
        "@type": "ListItem",
        position: idx + 1,
        name: item.title,
        url: `${origin}/projects/${encodeURIComponent(item.slug)}`,
      })),
    },
  };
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
