import type { MetadataRoute } from "next";
import { getConfig } from "@/lib/config";

export const dynamic = "force-dynamic";

export default function robots(): MetadataRoute.Robots {
  const config = getConfig();
  if (config.allowReadOnlyPreview || config.requireAuthToBrowse || (config.restrictedBeta && !config.selfEnrollBeta)) {
    return {
      rules: {
        userAgent: "*",
        disallow: "/",
      },
    };
  }

  return {
    rules: {
      userAgent: "*",
      allow: "/",
      disallow: ["/api/", "/account", "/admin/"],
    },
    sitemap: `${config.appUrl.replace(/\/+$/, "")}/sitemap.xml`,
  };
}
