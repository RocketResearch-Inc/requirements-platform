import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { loadConfig } from "../src/lib/config.ts";
import { MockBillingProvider, type BillingProvider } from "../src/lib/billing/index.ts";
import type { EntitlementUser } from "../src/lib/entitlements.ts";
import {
  createProjectWithRequirements,
  resolveProjectDetailAccess,
  updateProjectWithRequirements,
  type CreatedBountyRecord,
  type CreatedProjectRecord,
  type ProjectCreateRepository,
  type ProjectUpdateRepository,
} from "../src/lib/projects-service.ts";

function makeInMemoryRepo() {
  const projects = new Map<string, CreatedProjectRecord>();
  const bounties = new Map<string, CreatedBountyRecord>();
  let seq = 1;

  const repo: ProjectCreateRepository = {
    async createProject(data) {
      const record: CreatedProjectRecord = {
        id: `proj_${seq++}`,
        slug: data.slug,
        authorId: data.authorId,
        title: data.title,
        description: data.description,
        deliverable: data.deliverable,
        tags: data.tags,
        visibility: data.visibility,
        status: data.status,
        requirements: data.requirements.map((r, idx) => ({
          order: idx,
          title: r.title,
          details: r.details ?? null,
          priority: r.priority,
        })),
      };
      projects.set(record.id, record);
      return record;
    },
    async updateProjectStatus(projectId, status) {
      const existing = projects.get(projectId);
      if (!existing) throw new Error("Project not found");
      const updated: CreatedProjectRecord = { ...existing, status };
      projects.set(projectId, updated);
      return updated;
    },
    async deleteProject(projectId) {
      projects.delete(projectId);
    },
    async createBounty(data) {
      const record: CreatedBountyRecord = {
        id: `bounty_${seq++}`,
        ...data,
      };
      bounties.set(record.id, record);
      return record;
    },
  };

  return { repo, projects, bounties };
}

const hostedConfig = loadConfig({ PLATFORM_MODE: "hosted", BILLING_PROVIDER: "mock" });
const validBody = {
  title: "Zero-Config Postgres Drift Guard",
  description: "Checks SQL and Prisma migrations for destructive locks before CI.",
  deliverable: "CLI package + GitHub Action + test suite",
  requirements: [{ title: "Parse SQL migrations offline", priority: "MUST_HAVE" }],
};

const freeUser: EntitlementUser = {
  id: "u-free",
  email: "jordan@example.com",
  emailVerified: new Date(),
  role: "USER",
  accountTier: "FREE",
  hasActiveOfficialSubscription: false,
};

const officialUser: EntitlementUser = {
  id: "u-official",
  email: "maya@example.com",
  emailVerified: new Date(),
  role: "USER",
  accountTier: "OFFICIAL",
  hasActiveOfficialSubscription: true,
};

describe("createProjectWithRequirements service", () => {
  it("requires an account to publish requirements", async () => {
    const { repo, projects } = makeInMemoryRepo();
    const res = await createProjectWithRequirements({
      user: null,
      rawBody: validBody,
      config: hostedConfig,
      billing: new MockBillingProvider(),
      repo,
    });
    assert.equal(res.ok, false);
    if (!res.ok) assert.equal(res.statusCode, 401);
    assert.equal(projects.size, 0);
  });

  it("allows a Free account to publish both PUBLIC (default) and PRIVATE projects without paying", async () => {
    const { repo } = makeInMemoryRepo();
    const billing = new MockBillingProvider();

    const pubRes = await createProjectWithRequirements({
      user: freeUser,
      rawBody: validBody,
      config: hostedConfig,
      billing,
      repo,
      slugSuffix: "pub1",
    });
    assert.equal(pubRes.ok, true);
    if (pubRes.ok) {
      assert.equal(pubRes.project.visibility, "PUBLIC");
      assert.equal(pubRes.project.status, "OPEN");
      assert.equal(pubRes.bounty, undefined);
    }

    const privRes = await createProjectWithRequirements({
      user: freeUser,
      rawBody: { ...validBody, visibility: "PRIVATE" },
      config: hostedConfig,
      billing,
      repo,
      slugSuffix: "priv1",
    });
    assert.equal(privRes.ok, true);
    if (privRes.ok) {
      assert.equal(privRes.project.visibility, "PRIVATE");
      assert.equal(privRes.project.status, "OPEN");
    }
  });

  it("blocks Free accounts and lapsed Official accounts from offering a paid bounty with 403", async () => {
    const { repo, projects } = makeInMemoryRepo();
    const billing = new MockBillingProvider();

    const freeBountyRes = await createProjectWithRequirements({
      user: freeUser,
      rawBody: { ...validBody, bountyAmountCents: 25_000 },
      config: hostedConfig,
      billing,
      repo,
    });
    assert.equal(freeBountyRes.ok, false);
    if (!freeBountyRes.ok) assert.equal(freeBountyRes.statusCode, 403);

    const lapsedRes = await createProjectWithRequirements({
      user: { ...officialUser, hasActiveOfficialSubscription: false },
      rawBody: { ...validBody, bountyAmountCents: 25_000 },
      config: hostedConfig,
      billing,
      repo,
    });
    assert.equal(lapsedRes.ok, false);
    if (!lapsedRes.ok) assert.equal(lapsedRes.statusCode, 403);
    assert.equal(projects.size, 0);
  });

  it("promotes funded Official bounty project to OPEN in mock mode", async () => {
    const { repo } = makeInMemoryRepo();
    const res = await createProjectWithRequirements({
      user: officialUser,
      rawBody: { ...validBody, bountyAmountCents: 100_000 },
      config: hostedConfig,
      billing: new MockBillingProvider(500),
      repo,
      slugSuffix: "off1",
    });

    assert.equal(res.ok, true);
    if (res.ok) {
      assert.equal(res.project.status, "OPEN");
      assert.equal(res.bounty?.status, "FUNDED");
      assert.equal(res.bounty?.platformFeeCents, 5_000);
    }
  });

  it("keeps project in DRAFT and returns checkoutUrl when provider returns PENDING_CHECKOUT", async () => {
    const { repo } = makeInMemoryRepo();
    const pendingStripeLikeBilling: BillingProvider = {
      mode: "stripe",
      async createOfficialSubscription() {
        throw new Error("unused");
      },
      async cancelOfficialSubscription() {
        throw new Error("unused");
      },
      async fundBounty(input) {
        return {
          externalPaymentIntentId: "cs_test_123",
          amountCents: input.amountCents,
          platformFeeCents: 2_500,
          totalChargeCents: input.amountCents + 2_500,
          currency: "usd",
          status: "PENDING_CHECKOUT",
          checkoutUrl: "https://checkout.stripe.test/session/123",
        };
      },
      async releasePayout() {
        throw new Error("unused");
      },
      async refundBounty() {
        throw new Error("unused");
      },
    };

    const res = await createProjectWithRequirements({
      user: officialUser,
      rawBody: { ...validBody, bountyAmountCents: 50_000 },
      config: hostedConfig,
      billing: pendingStripeLikeBilling,
      repo,
      slugSuffix: "str1",
    });

    assert.equal(res.ok, true);
    if (res.ok) {
      assert.equal(res.project.status, "DRAFT");
      assert.equal(res.bounty?.status, "UNFUNDED");
      assert.equal(res.checkoutUrl, "https://checkout.stripe.test/session/123");
    }
  });

  it("rolls back the draft project if bounty funding fails", async () => {
    const { repo, projects, bounties } = makeInMemoryRepo();
    const failingBilling: BillingProvider = {
      mode: "mock",
      async createOfficialSubscription() {
        throw new Error("unused");
      },
      async cancelOfficialSubscription() {
        throw new Error("unused");
      },
      async fundBounty() {
        throw new Error("Gateway timeout");
      },
      async releasePayout() {
        throw new Error("unused");
      },
      async refundBounty() {
        throw new Error("unused");
      },
    };

    const res = await createProjectWithRequirements({
      user: officialUser,
      rawBody: { ...validBody, bountyAmountCents: 50_000 },
      config: hostedConfig,
      billing: failingBilling,
      repo,
    });

    assert.equal(res.ok, false);
    if (!res.ok) {
      assert.equal(res.statusCode, 502);
      assert.match(res.error ?? "", /Gateway timeout/);
    }
    assert.equal(projects.size, 0);
    assert.equal(bounties.size, 0);
  });

  it("returns 404 for unauthorized PRIVATE projects, grants access via valid invite token, and strips raw invites", () => {
    const privateSubject = {
      id: "proj-priv",
      slug: "secret-spec",
      authorId: freeUser.id,
      title: "Secret Internal Spec",
      description: "Private team requirements.",
      deliverable: "Working tool",
      tags: ["internal"],
      visibility: "PRIVATE" as const,
      status: "OPEN" as const,
      voteCount: 0,
      requirements: [{ order: 0, title: "Must stay private", priority: "MUST_HAVE" as const }],
      invites: [{ token: "valid-token-xyz", email: null, invitedUserId: null, revokedAt: null, expiresAt: null }],
    };

    const outsider: EntitlementUser = {
      ...freeUser,
      id: "u-outsider",
      email: "outsider@example.com",
    };

    // Unauthorized access returns 404 (no slug existence leak)
    const denied = resolveProjectDetailAccess({
      user: outsider,
      project: privateSubject,
      config: hostedConfig,
    });
    assert.equal(denied.ok, false);
    if (!denied.ok) assert.equal(denied.statusCode, 404);

    // Valid invite token grants read + submit access, while stripping invites array and hiding author edit controls
    const viaToken = resolveProjectDetailAccess({
      user: outsider,
      project: privateSubject,
      config: hostedConfig,
      inviteToken: "valid-token-xyz",
    });
    assert.equal(viaToken.ok, true);
    if (viaToken.ok) {
      assert.equal("invites" in viaToken.project, false);
      assert.equal(viaToken.permissions.canEdit, false);
      assert.equal(viaToken.permissions.canManageInvites, false);
      assert.equal(viaToken.permissions.canVote, false);
      assert.equal(viaToken.permissions.canSubmitSolution, true);
    }

    // Author gets edit + invite management controls
    const asAuthor = resolveProjectDetailAccess({
      user: freeUser,
      project: privateSubject,
      config: hostedConfig,
    });
    assert.equal(asAuthor.ok, true);
    if (asAuthor.ok) {
      assert.equal(asAuthor.permissions.canEdit, true);
      assert.equal(asAuthor.permissions.canManageInvites, true);
    }
  });

  it("allows Free account authors to edit requirements and toggle PUBLIC <-> PRIVATE freely, while locking ACCEPTED projects", async () => {
    let stored: CreatedProjectRecord & { featuredUntil: Date | null } = {
      id: "proj-edit-1",
      slug: "editable-spec",
      authorId: freeUser.id,
      title: "Original Title",
      description: "Original description long enough.",
      deliverable: "Original deliverable",
      tags: ["cli"],
      visibility: "PUBLIC",
      status: "OPEN",
      featuredUntil: new Date("2030-02-02T00:00:00Z"),
      requirements: [{ order: 0, title: "First requirement", priority: "MUST_HAVE" }],
    };

    const updateRepo: ProjectUpdateRepository = {
      async updateProject(_projectId, data) {
        stored = {
          ...stored,
          ...(data.title !== undefined ? { title: data.title } : {}),
          ...(data.visibility !== undefined ? { visibility: data.visibility } : {}),
          ...(data.featuredUntil === null ? { featuredUntil: null } : {}),
          ...(data.requirements
            ? {
                requirements: data.requirements.map((r, i) => ({
                  order: i,
                  title: r.title,
                  details: r.details ?? null,
                  priority: r.priority,
                })),
              }
            : {}),
        };
        return stored;
      },
    };

    const toggledPrivate = await updateProjectWithRequirements({
      user: freeUser,
      existingProject: stored,
      rawBody: {
        visibility: "PRIVATE",
        requirements: [
          { title: "Updated must-have", priority: "MUST_HAVE" },
          { title: "Added nice-to-have", priority: "NICE_TO_HAVE" },
        ],
      },
      repo: updateRepo,
    });
    assert.equal(toggledPrivate.ok, true);
    if (toggledPrivate.ok) {
      assert.equal(toggledPrivate.project.visibility, "PRIVATE");
      assert.equal(toggledPrivate.project.requirements.length, 2);
    }
    assert.equal(stored.featuredUntil, null);

    // Non-author without private access receives 404 (no private slug leak)
    const nonAuthor = await updateProjectWithRequirements({
      user: officialUser,
      existingProject: stored,
      rawBody: { title: "Hijacked Title" },
      repo: updateRepo,
    });
    assert.equal(nonAuthor.ok, false);
    if (!nonAuthor.ok) assert.equal(nonAuthor.statusCode, 404);

    const republished = await updateProjectWithRequirements({
      user: freeUser,
      existingProject: stored,
      rawBody: { visibility: "PUBLIC", featuredUntil: "2030-02-03T00:00:00Z" },
      repo: updateRepo,
    });
    assert.equal(republished.ok, true);
    assert.equal(stored.visibility, "PUBLIC");
    assert.equal(stored.featuredUntil, null);

    // Accepted project locked with 409
    const locked = await updateProjectWithRequirements({
      user: freeUser,
      existingProject: { ...stored, status: "ACCEPTED" },
      rawBody: { title: "Late Edit" },
      repo: updateRepo,
    });
    assert.equal(locked.ok, false);
    if (!locked.ok) assert.equal(locked.statusCode, 409);
  });
});
