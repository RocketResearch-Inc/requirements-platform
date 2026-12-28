import { ImageResponse } from "next/og";
import { NextResponse } from "next/server";
import { getConfig } from "@/lib/config";
import { db } from "@/lib/db";
import { canBrowsePublic } from "@/lib/entitlements";
import { publicFeedWhere } from "@/lib/feed-selection";

interface RouteContext {
  params: Promise<{ slug: string }>;
}

function truncateText(raw: string, maxChars: number): string {
  const normalized = raw.replace(/\s+/g, " ").trim();
  if (normalized.length <= maxChars) return normalized;
  return `${normalized.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`;
}

function statusMeta(status: string): { label: string; bg: string; border: string; text: string } {
  if (status === "ACCEPTED") {
    return {
      label: "ACCEPTED SOLUTION",
      bg: "rgba(16, 185, 129, 0.16)",
      border: "rgba(52, 211, 153, 0.55)",
      text: "#6ee7b7",
    };
  }
  if (status === "EVALUATING") {
    return {
      label: "REVIEWING PROPOSALS",
      bg: "rgba(56, 189, 248, 0.16)",
      border: "rgba(56, 189, 248, 0.55)",
      text: "#7dd3fc",
    };
  }
  return {
    label: "OPEN FOR PROPOSALS",
    bg: "rgba(14, 165, 233, 0.16)",
    border: "rgba(56, 189, 248, 0.55)",
    text: "#38bdf8",
  };
}

/**
 * Dynamic 1200x630 PNG social card for public, non-draft project specs.
 * Strictly fails closed (404) for PRIVATE, DRAFT, hidden, or auth-gated projects.
 */
export async function GET(_request: Request, context: RouteContext) {
  const { slug } = await context.params;
  const config = getConfig();

  if (!canBrowsePublic(null, config)) {
    return new NextResponse(null, { status: 404, headers: { "Cache-Control": "private, no-store" } });
  }

  const project = await db.project
    .findFirst({
      where: { slug, ...publicFeedWhere },
      select: {
        title: true,
        description: true,
        status: true,
        voteCount: true,
        tags: true,
        author: { select: { username: true, name: true } },
        requirements: { select: { priority: true } },
        _count: { select: { solutions: true } },
      },
    })
    .catch(() => null);

  if (!project) {
    return new NextResponse(null, { status: 404, headers: { "Cache-Control": "private, no-store" } });
  }

  const badge = statusMeta(project.status);
  const mustHaveCount = project.requirements.filter((r) => r.priority === "MUST_HAVE").length;
  const totalReqs = project.requirements.length;
  const authorHandle = project.author.username
    ? `@${project.author.username}`
    : project.author.name || "member";
  const displayTags = project.tags.slice(0, 4);
  const titleText = truncateText(project.title, 92);
  const descText = truncateText(project.description, 175);

  const response = new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          background: "linear-gradient(135deg, #07090e 0%, #0f172a 55%, #09131d 100%)",
          color: "#f1f5f9",
          padding: "56px 64px",
          fontFamily: "sans-serif",
          position: "relative",
        }}
      >
        <div
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            right: 0,
            height: 8,
            background: "linear-gradient(90deg, #38bdf8 0%, #34d399 60%, #818cf8 100%)",
            display: "flex",
          }}
        />

        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
            <div
              style={{
                width: 44,
                height: 44,
                borderRadius: 12,
                background: "linear-gradient(135deg, #38bdf8, #34d399)",
                color: "#020617",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                fontWeight: 800,
                fontSize: 20,
              }}
            >
              GR
            </div>
            <div style={{ display: "flex", flexDirection: "column" }}>
              <span style={{ fontSize: 24, fontWeight: 800, letterSpacing: "-0.02em", color: "#f8fafc" }}>
                {config.appName}
              </span>
              <span style={{ fontSize: 14, color: "#94a3b8" }}>Structured Software Spec</span>
            </div>
          </div>

          <div
            style={{
              display: "flex",
              alignItems: "center",
              borderRadius: 999,
              border: `2px solid ${badge.border}`,
              background: badge.bg,
              color: badge.text,
              padding: "8px 18px",
              fontSize: 15,
              fontWeight: 700,
              letterSpacing: "0.06em",
            }}
          >
            {badge.label}
          </div>
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: 18, marginTop: 12, marginBottom: 12 }}>
          <div
            style={{
              fontSize: titleText.length > 56 ? 44 : 52,
              fontWeight: 800,
              lineHeight: 1.12,
              letterSpacing: "-0.025em",
              color: "#f8fafc",
              display: "flex",
            }}
          >
            {titleText}
          </div>
          <div
            style={{
              fontSize: 22,
              lineHeight: 1.4,
              color: "#cbd5e1",
              display: "flex",
            }}
          >
            {descText}
          </div>

          {displayTags.length > 0 && (
            <div style={{ display: "flex", gap: 10, flexWrap: "wrap", marginTop: 4 }}>
              {displayTags.map((tag) => (
                <div
                  key={tag}
                  style={{
                    display: "flex",
                    borderRadius: 999,
                    border: "1px solid #334155",
                    background: "#0f172a",
                    color: "#94a3b8",
                    padding: "5px 14px",
                    fontSize: 16,
                    fontWeight: 600,
                  }}
                >
                  #{tag}
                </div>
              ))}
            </div>
          )}
        </div>

        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            borderTop: "1px solid rgba(148, 163, 184, 0.22)",
            paddingTop: 22,
          }}
        >
          <div style={{ display: "flex", gap: 28, alignItems: "center" }}>
            <div style={{ display: "flex", flexDirection: "column" }}>
              <span style={{ fontSize: 13, color: "#64748b", textTransform: "uppercase" }}>Votes</span>
              <span style={{ fontSize: 24, fontWeight: 800, color: "#38bdf8" }}>▲ {project.voteCount}</span>
            </div>
            <div style={{ display: "flex", flexDirection: "column" }}>
              <span style={{ fontSize: 13, color: "#64748b", textTransform: "uppercase" }}>Requirements</span>
              <span style={{ fontSize: 24, fontWeight: 800, color: "#f8fafc" }}>
                {totalReqs} ({mustHaveCount} MUST)
              </span>
            </div>
            <div style={{ display: "flex", flexDirection: "column" }}>
              <span style={{ fontSize: 13, color: "#64748b", textTransform: "uppercase" }}>Proposals</span>
              <span style={{ fontSize: 24, fontWeight: 800, color: "#34d399" }}>
                {project._count.solutions}
              </span>
            </div>
          </div>

          <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-end" }}>
            <span style={{ fontSize: 14, color: "#64748b" }}>Posted by</span>
            <span style={{ fontSize: 20, fontWeight: 700, color: "#e2e8f0" }}>{authorHandle}</span>
          </div>
        </div>
      </div>
    ),
    {
      width: 1200,
      height: 630,
      headers: {
        "Cache-Control": "public, max-age=300, stale-while-revalidate=600",
      },
    },
  );

  return response;
}
