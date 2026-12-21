import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";
import { loadConfig } from "../src/lib/config.ts";

const runtime = "data:text/javascript," + encodeURIComponent(`
  export const fixture = {};
  export const db = {};
  export const getConfig = () => fixture.config;
  export const getCurrentEntitlementUser = async () => fixture.user;
  export const redirect = (path) => { throw new Error(path); };
  export const useRouter = () => ({});
  export default "a";
`);
const { fixture, db } = await import(runtime);
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (["next/link", "next/navigation", "@/lib/auth", "@/lib/db", "@/lib/config"].includes(specifier)) {
      return { shortCircuit: true, url: runtime };
    }
    if (specifier.startsWith("@/")) {
      const extension = specifier.startsWith("@/components/") ? ".tsx" : ".ts";
      return { shortCircuit: true, url: new URL("../src/" + specifier.slice(2) + extension, import.meta.url).href };
    }
    if (specifier.startsWith("./") && !specifier.endsWith(".ts") && context.parentURL?.endsWith(".tsx")) {
      return { shortCircuit: true, url: new URL(specifier + ".tsx", context.parentURL).href };
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (!url.endsWith(".tsx")) return next(url, context);
    const fileName = fileURLToPath(url);
    const result = ts.transpileModule(readFileSync(fileName, "utf8"), {
      fileName,
      reportDiagnostics: true,
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX },
    });
    assert.equal(result.diagnostics?.length, 0, "TSX syntax errors in " + fileName);
    return { shortCircuit: true, format: "module", source: result.outputText };
  },
});
const { SolutionsPanel } = await import("../src/components/SolutionsPanel.tsx");
const { ServicePledgesPanel } = await import("../src/components/ServicePledgesPanel.tsx");
const { ProjectImagesManager } = await import("../src/components/ProjectImagesManager.tsx");
const { ExploreFeed } = await import("../src/components/ExploreFeed.tsx");
const { default: queue } = await import("../src/app/admin/moderation/page.tsx");
hooks.deregister();

const createdAt = "2026-01-01T00:00:00.000Z";
const image = {
  id: "mockup-1", url: "/synthetic/mockup.png", altText: "Station layout", mimeType: "image/png", byteSize: 256,
};

it("renders in-place proposal and comment flags only for authenticated viewers", () => {
  const render = (currentUserId: string | null) => renderToStaticMarkup(createElement(SolutionsPanel, {
    slug: "transit",
    inviteToken: "synthetic-invite",
    projectStatus: "OPEN",
    currentUserId,
    hasFundedBounty: false,
    isRequester: false,
    solutions: [{
      id: "proposal-1", authorId: "builder", authorLabel: "builder",
      summary: "Transit proposal", approach: null, deliverableUrl: null, repositoryUrl: null,
      deliverableNotes: null, status: "SUBMITTED", createdAt, responses: [],
      comments: [{ id: "comment-1", authorLabel: "reviewer", body: "Review note", createdAt }],
    }],
  }));
  const signedIn = render("viewer");
  assert.match(signedIn, /id="proposal-proposal-1"/);
  assert.match(signedIn, /id="comment-comment-1"/);
  assert.match(signedIn, /Transit proposal.*aria-expanded="false"[^>]*>.*Report proposal/);
  assert.match(signedIn, /Review note.*aria-expanded="false"[^>]*>.*Report comment/);
  assert.doesNotMatch(signedIn, /synthetic-invite/);
  assert.doesNotMatch(render(null), /Report proposal|Report comment/);
});

it("renders flags for visible pledges and uploaded images only when enabled for the viewer", () => {
  const renderPledges = (isAuthenticated: boolean) => renderToStaticMarkup(createElement(ServicePledgesPanel, {
    slug: "transit",
    projectStatus: "OPEN",
    currentUserId: isAuthenticated ? "viewer" : null,
    isAuthenticated,
    pledges: [{
      id: "pledge-1", donorId: "donor", donorLabel: "donor", serviceName: "Map tiles", scopeSummary: "Map preview",
      quotaLabel: "100 tiles", delegationNotes: null, status: "PLEDGED", expiresAt: null, createdAt,
    }],
  }));
  const renderImages = (canReport: boolean) => renderToStaticMarkup(createElement(ProjectImagesManager, {
    slug: "transit", canManage: false, canReport, initialImages: [image],
  }));
  assert.match(renderPledges(true), /id="pledge-pledge-1"/);
  assert.match(renderImages(true), /id="image-mockup-1"/);
  assert.match(renderPledges(true), /Map tiles.*Report pledge/);
  assert.doesNotMatch(renderPledges(false), /Report pledge/);
  assert.match(renderImages(true), /Station layout.*Report image/);
  assert.doesNotMatch(renderImages(false), /Report image/);
});

it("renders project flags beside public feed cards and image flags only for actual uploads", async () => {
  const baseConfig = loadConfig({});
  fixture.config = { ...baseConfig, authDevLogin: true };
  fixture.user = { id: "viewer", role: "USER", accountTier: "FREE", hasActiveProSubscription: false };
  const project = {
    id: "project-1", slug: "uploaded", visibility: "PUBLIC", status: "OPEN",
    authorId: "author", author: { id: "author", username: "builder", subscriptions: [] },
    title: "Station mapping", description: "Map the station", tags: [], requirements: [],
    voteCount: 3, createdAt: new Date(createdAt), votes: [], bounty: null, images: [image],
    _count: { solutions: 0, servicePledges: 0, stars: 0, images: 1 },
  };
  const sample = {
    ...project, id: "project-2", slug: "project-without-images",
    title: "Station signage", images: [], _count: { ...project._count, images: 0 },
  };
  db.project = { findMany: async () => [project, sample], findFirst: async () => null };
  db.solution = { groupBy: async () => [] };
  const render = async () => renderToStaticMarkup(await ExploreFeed({
    basePath: "/explore", searchParams: Promise.resolve({}),
  }));
  const signedIn = await render();
  assert.equal(signedIn.match(/Report project/g)?.length, 2);
  assert.equal(signedIn.match(/Report image/g)?.length, 1);

  fixture.config = { ...baseConfig, allowReadOnlyPreview: true, requireAuthToBrowse: false };
  fixture.user = null;
  assert.doesNotMatch(await render(), /Report project|Report image/);
});

it("renders queue links and mail state for admins only, without exposing reporter information", async () => {
  let reads = 0;
  const run = async () => renderToStaticMarkup(await queue({ searchParams: Promise.resolve({}) }));
  db.abuseReport = { findMany: async () => {
    reads++;
    return [{
      id: "flag-1", status: "OPEN", targetType: "COMMENT", targetId: "target-1", reason: "SPAM",
      details: "Example issue.", createdAt: new Date(createdAt), project: { slug: "uploaded" },
      notice: { attempts: 1, acceptedAt: new Date(createdAt) }, reporterId: "private-reporter-id",
    }];
  } };
  db.moderationAuditLog = { findMany: async () => [] };
  fixture.user = null;
  await assert.rejects(run(), /signin/);
  fixture.user = { role: "USER" };
  assert.match(await run(), /Admin Access Required/);
  assert.equal(reads, 0);
  fixture.user = { role: "ADMIN" };
  const html = await run();
  assert.equal(reads, 1);
  assert.match(html, /Accepted by email service/);
  assert.match(html, /href="\/projects\/uploaded#comment-target-1"/);
  assert.match(html, /Record completed action/);
  assert.doesNotMatch(html, /private-reporter-id/);
});
