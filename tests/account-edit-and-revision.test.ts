import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  buildProposalAnchorId,
  buildProposalDeepLink,
  buildSiteMetadata,
  resolveVisibleProposalHashTarget,
  selectActiveSharedPrivateProjects,
  selectVisibleAccountSolutions,
  type AccountSolutionRecord,
  type SharedPrivateInviteRecord,
} from "../src/lib/account-summary.ts";
import { loadConfig } from "../src/lib/config.ts";
import { buildProjectEditPayload } from "../src/lib/draft-storage.ts";
import { canAuthorReviseSolution } from "../src/lib/solutions-service.ts";

const ROOT = process.cwd();
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

test("selectActiveSharedPrivateProjects keeps only active, non-expired, non-owned private invites deduplicated by project", () => {
  const now = new Date("2026-12-19T20:00:00Z");
  const user = { id: "u-viewer", email: "Viewer@Example.com", emailVerified: now };

  const invites: SharedPrivateInviteRecord[] = [
    {
      id: "inv-valid-id",
      invitedUserId: "u-viewer",
      email: null,
      revokedAt: null,
      expiresAt: new Date("2026-12-25T00:00:00Z"),
      project: { id: "p1", slug: "priv-one", title: "Private One", status: "OPEN", visibility: "PRIVATE", authorId: "u-other" },
    },
    {
      id: "inv-duplicate-p1",
      invitedUserId: null,
      email: "viewer@example.com",
      revokedAt: null,
      expiresAt: null,
      project: { id: "p1", slug: "priv-one", title: "Private One", status: "OPEN", visibility: "PRIVATE", authorId: "u-other" },
    },
    {
      id: "inv-valid-email",
      invitedUserId: null,
      email: "viewer@example.com",
      revokedAt: null,
      expiresAt: null,
      project: { id: "p2", slug: "priv-two", title: "Private Two", status: "EVALUATING", visibility: "PRIVATE", authorId: "u-other" },
    },
    {
      id: "inv-revoked",
      invitedUserId: "u-viewer",
      email: null,
      revokedAt: new Date("2026-12-19T19:00:00Z"),
      expiresAt: null,
      project: { id: "p3", slug: "priv-revoked", title: "Revoked", status: "OPEN", visibility: "PRIVATE", authorId: "u-other" },
    },
    {
      id: "inv-expired",
      invitedUserId: "u-viewer",
      email: null,
      revokedAt: null,
      expiresAt: new Date("2026-12-19T19:59:59Z"),
      project: { id: "p4", slug: "priv-expired", title: "Expired", status: "OPEN", visibility: "PRIVATE", authorId: "u-other" },
    },
    {
      id: "inv-own-project",
      invitedUserId: "u-viewer",
      email: null,
      revokedAt: null,
      expiresAt: null,
      project: { id: "p5", slug: "own-priv", title: "Own", status: "OPEN", visibility: "PRIVATE", authorId: "u-viewer" },
    },
    {
      id: "inv-public",
      invitedUserId: "u-viewer",
      email: null,
      revokedAt: null,
      expiresAt: null,
      project: { id: "p6", slug: "pub-proj", title: "Public", status: "OPEN", visibility: "PUBLIC", authorId: "u-other" },
    },
    {
      id: "inv-other-person",
      invitedUserId: "u-stranger",
      email: "stranger@example.com",
      revokedAt: null,
      expiresAt: null,
      project: { id: "p7", slug: "other-priv", title: "Other", status: "OPEN", visibility: "PRIVATE", authorId: "u-other" },
    },
  ];

  const active = selectActiveSharedPrivateProjects(invites, user, now);
  assert.deepEqual(
    active.map((i) => i.project.slug),
    ["priv-one", "priv-two"],
  );
});

test("buildSiteMetadata keeps hosted mode consumer-facing without download/self-hosting pitch", () => {
  const hosted = buildSiteMetadata({ appName: "Requirements", platformMode: "hosted" });
  assert.doesNotMatch(hosted.description, /open-source|self-host|download/i);
  assert.match(hosted.description, /requirements/i);
  assert.match(hosted.description, /solutions/i);

  const selfHosted = buildSiteMetadata({ appName: "Requirements", platformMode: "self-hosted" });
  assert.match(selfHosted.title, /Self-Hosted/i);
  assert.match(selfHosted.description, /open-source self-hosted/i);
});

test("buildProjectEditPayload omits requirements when solutions exist and preserves visibility/metadata edits", () => {
  const lockedPayload = buildProjectEditPayload({
    title: "Updated Spec Title",
    description: "Updated description while proposals exist.",
    deliverable: "Updated deliverable",
    tagsText: "cli, devtools",
    visibility: "PRIVATE",
    requirements: [{ title: "Existing req", priority: "MUST_HAVE" }],
    newReqTitle: "Should not be sent",
    hasSubmittedSolutions: true,
  });

  assert.equal("requirements" in lockedPayload, false);
  assert.equal(lockedPayload.visibility, "PRIVATE");
  assert.deepEqual(lockedPayload.tags, ["cli", "devtools"]);

  const editablePayload = buildProjectEditPayload({
    title: "Editable Spec",
    description: "No solutions exist yet.",
    deliverable: "Deliverable",
    tagsText: "web",
    visibility: "PUBLIC",
    requirements: [{ title: "First req", priority: "MUST_HAVE" }],
    newReqTitle: "Pending typed req",
    hasSubmittedSolutions: false,
  });

  assert.equal(editablePayload.requirements?.length, 2);
  assert.equal(editablePayload.requirements?.[1]?.title, "Pending typed req");
});

test("canAuthorReviseSolution enforces author, open/evaluating project, and revisable solution states", () => {
  assert.equal(
    canAuthorReviseSolution({ isAuthor: true, projectStatus: "OPEN", solutionStatus: "SUBMITTED" }),
    true,
  );
  assert.equal(
    canAuthorReviseSolution({ isAuthor: true, projectStatus: "EVALUATING", solutionStatus: "CHANGES_REQUESTED" }),
    true,
  );
  assert.equal(
    canAuthorReviseSolution({ isAuthor: false, projectStatus: "EVALUATING", solutionStatus: "CHANGES_REQUESTED" }),
    false,
  );
  assert.equal(
    canAuthorReviseSolution({ isAuthor: true, projectStatus: "ACCEPTED", solutionStatus: "SUBMITTED" }),
    false,
  );
  assert.equal(
    canAuthorReviseSolution({ isAuthor: true, projectStatus: "EVALUATING", solutionStatus: "WITHDRAWN" }),
    false,
  );
  assert.equal(
    canAuthorReviseSolution({ isAuthor: true, projectStatus: "EVALUATING", solutionStatus: "SHORTLISTED" }),
    false,
  );
});

test("selectVisibleAccountSolutions hides proposals on revoked or expired private projects", () => {
  const now = new Date("2026-12-19T20:00:00Z");
  const config = loadConfig({ PLATFORM_MODE: "hosted" });
  const contributor = {
    id: "u-contrib",
    email: "contrib@example.com",
    emailVerified: now,
    role: "USER" as const,
    accountTier: "FREE" as const,
    hasActiveOfficialSubscription: false,
  };

  const solutions: AccountSolutionRecord[] = [
    {
      id: "sol-public",
      summary: "Public proposal",
      status: "SUBMITTED",
      project: {
        id: "p-pub",
        authorId: "u-owner",
        slug: "public-spec",
        title: "Public Spec",
        visibility: "PUBLIC",
        status: "OPEN",
        invites: [],
      },
    },
    {
      id: "sol-priv-active",
      summary: "Active private proposal",
      status: "SUBMITTED",
      project: {
        id: "p-priv-active",
        authorId: "u-owner",
        slug: "private-active",
        title: "Private Active",
        visibility: "PRIVATE",
        status: "EVALUATING",
        invites: [
          {
            invitedUserId: "u-contrib",
            email: "contrib@example.com",
            token: "tok1",
            revokedAt: null,
            expiresAt: new Date("2026-12-30T00:00:00Z"),
          },
        ],
      },
    },
    {
      id: "sol-priv-revoked",
      summary: "Revoked private proposal",
      status: "SUBMITTED",
      project: {
        id: "p-priv-revoked",
        authorId: "u-owner",
        slug: "private-revoked-secret",
        title: "Top Secret Revoked Project",
        visibility: "PRIVATE",
        status: "EVALUATING",
        invites: [
          {
            invitedUserId: "u-contrib",
            email: "contrib@example.com",
            token: "tok2",
            revokedAt: new Date("2026-12-19T19:00:00Z"),
            expiresAt: null,
          },
        ],
      },
    },
    {
      id: "sol-priv-expired",
      summary: "Expired private proposal",
      status: "SUBMITTED",
      project: {
        id: "p-priv-expired",
        authorId: "u-owner",
        slug: "private-expired-secret",
        title: "Expired Private Project",
        visibility: "PRIVATE",
        status: "EVALUATING",
        invites: [
          {
            invitedUserId: "u-contrib",
            email: "contrib@example.com",
            token: "tok3",
            revokedAt: null,
            expiresAt: new Date("2026-12-19T19:59:59Z"),
          },
        ],
      },
    },
    {
      id: "sol-priv-accepted-winner",
      summary: "Accepted winning proposal on private project",
      status: "ACCEPTED",
      project: {
        id: "p-priv-won",
        authorId: "u-owner",
        slug: "private-won",
        title: "Private Accepted Winner",
        visibility: "PRIVATE",
        status: "ACCEPTED",
        acceptedSolutionAuthorId: "u-contrib",
        invites: [],
      },
    },
  ];

  const visible = selectVisibleAccountSolutions(solutions, contributor, config, now);
  assert.deepEqual(
    visible.map((s) => s.id),
    ["sol-public", "sol-priv-active", "sol-priv-accepted-winner"],
  );
});

test("proposal deep links build safe anchors and gracefully ignore unavailable or unauthorized hashes", () => {
  assert.equal(buildProposalAnchorId("cm9abc_123-xyz"), "proposal-cm9abc_123-xyz");
  assert.equal(buildProposalAnchorId("bad/id?x=1"), "proposal-badidx1");
  assert.equal(buildProposalAnchorId("   "), "proposed-solutions");

  assert.equal(
    buildProposalDeepLink("my-project-slug", "sol_42"),
    "/projects/my-project-slug#proposal-sol_42",
  );

  // Matches authorized visible proposal
  assert.equal(
    resolveVisibleProposalHashTarget("#proposal-sol_42", ["sol_10", "sol_42"]),
    "proposal-sol_42",
  );

  // Gracefully returns null when proposal is unavailable/unauthorized or hash is unrelated
  assert.equal(resolveVisibleProposalHashTarget("#proposal-secret_99", ["sol_10", "sol_42"]), null);
  assert.equal(resolveVisibleProposalHashTarget("#other-section", ["sol_10", "sol_42"]), null);
  assert.equal(resolveVisibleProposalHashTarget("", ["sol_10", "sol_42"]), null);
});

test("UI pages and components wire sign-out, /account, locked-requirement edit, and inline solution revision", () => {
  const layout = read("src/app/layout.tsx");
  const account = read("src/app/account/page.tsx");
  const signin = read("src/app/(auth)/signin/page.tsx");
  const editPage = read("src/app/projects/[slug]/edit/page.tsx");
  const editForm = read("src/components/ProjectEditForm.tsx");
  const panel = read("src/components/SolutionsPanel.tsx");
  const invites = read("src/components/PrivateInviteManager.tsx");

  assert.match(layout, /buildSiteMetadata/);
  assert.match(layout, /href="\/account"/);
  assert.match(layout, /await signOut\(/);
  assert.match(layout, /Sign out/);

  assert.match(account, /redirect\("\/signin\?returnTo=\/account"\)/);
  assert.match(account, /selectActiveSharedPrivateProjects/);
  assert.match(account, /selectVisibleAccountSolutions/);
  assert.match(account, /buildProposalDeepLink/);
  assert.match(account, /formatBountyListLabel/);
  assert.match(account, /isSimulatedBounty/);

  assert.match(signin, /My Projects &amp; Solutions/);
  assert.match(signin, /await signOut\(/);

  assert.match(editPage, /hasSubmittedSolutions=\{project\._count\.solutions > 0\}/);
  assert.match(editForm, /buildProjectEditPayload/);
  assert.match(editForm, /resolveRequirementFocusTarget/);
  assert.match(editForm, /Itemized requirements are locked while proposed solutions exist/);

  assert.match(panel, /buildProposalAnchorId/);
  assert.match(panel, /resolveVisibleProposalHashTarget/);
  assert.match(panel, /scroll-mt-24/);
  assert.match(panel, /tabIndex=\{-1\}/);
  assert.match(panel, /canAuthorReviseSolution/);
  assert.match(panel, /handleSaveRevision/);
  assert.match(panel, /Revise & Resubmit/);
  assert.match(panel, /Save & Resubmit/);

  assert.match(invites, /aria-label=\{restrictedBeta \? "Invitee email" : "Optional invitee email"\}/);
  assert.match(invites, /required=\{restrictedBeta\}/);
  assert.match(invites, /role="status"/);
  assert.match(invites, /role="alert"/);
});
