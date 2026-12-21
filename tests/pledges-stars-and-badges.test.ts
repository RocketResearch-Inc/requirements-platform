import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { loadConfig } from "../src/lib/config.ts";
import {
  PRO_MEMBERSHIP_INVARIANTS,
  countPublicAcceptedSolutions,
  resolveEarnedCompletionBadge,
} from "../src/lib/completion-badges.ts";
import {
  selectVisibleAccountPledges,
  selectVisibleStarredProjects,
} from "../src/lib/account-summary.ts";
import {
  createServicePledge,
  listProjectServicePledges,
  resolveEffectivePledgeStatus,
  transitionServicePledge,
  type ServicePledgeRecord,
} from "../src/lib/service-pledges-service.ts";
import { toggleProjectStar } from "../src/lib/stars-service.ts";

const ROOT = process.cwd();
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

const config = loadConfig({ PLATFORM_MODE: "hosted" });
const now = new Date("2026-12-20T00:00:00Z");

const donor = {
  id: "u-donor",
  email: "donor@example.com",
  emailVerified: now,
  role: "USER" as const,
  accountTier: "FREE" as const,
  hasActiveOfficialSubscription: false,
};

const stranger = {
  id: "u-stranger",
  email: "stranger@example.com",
  emailVerified: now,
  role: "USER" as const,
  accountTier: "FREE" as const,
  hasActiveOfficialSubscription: false,
};

test("zero-custody service pledges accept arbitrary non-secret pledges, reject secrets, and enforce lifecycle & private 404", async () => {
  const store: ServicePledgeRecord[] = [];
  const repo = {
    async listByProject(projectId: string) {
      return store.filter((p) => p.projectId === projectId);
    },
    async createPledge(data: Omit<ServicePledgeRecord, "id" | "status" | "delegatedAt" | "withdrawnAt" | "createdAt">) {
      const rec: ServicePledgeRecord = {
        id: `pl_${store.length + 1}`,
        ...data,
        status: "PLEDGED",
        delegatedAt: null,
        withdrawnAt: null,
        createdAt: now,
      };
      store.push(rec);
      return rec;
    },
    async findById(id: string) {
      return store.find((p) => p.id === id) ?? null;
    },
    async updatePledgeStatus(
      id: string,
      data: { status: ServicePledgeRecord["status"]; delegatedAt?: Date | null; withdrawnAt?: Date | null },
    ) {
      const found = store.find((p) => p.id === id)!;
      found.status = data.status;
      if (data.delegatedAt !== undefined) found.delegatedAt = data.delegatedAt;
      if (data.withdrawnAt !== undefined) found.withdrawnAt = data.withdrawnAt;
      return found;
    },
  };

  const publicProj = {
    id: "p-pub",
    authorId: "u-owner",
    visibility: "PUBLIC" as const,
    status: "OPEN" as const,
    invites: [],
  };
  const privateProj = {
    id: "p-priv",
    authorId: "u-owner",
    visibility: "PRIVATE" as const,
    status: "OPEN" as const,
    invites: [],
  };

  // Unauthorized stranger on PRIVATE project -> 404 on create and list
  const privCreate = await createServicePledge({
    user: stranger,
    project: privateProj,
    rawBody: { serviceName: "Mapbox", scopeSummary: "Read-only geocoding", quotaLabel: "10k reqs" },
    config,
    repo,
    now,
  });
  assert.equal(privCreate.ok, false);
  assert.equal(privCreate.statusCode, 404);

  const privList = await listProjectServicePledges({
    user: stranger,
    project: privateProj,
    config,
    repo,
    now,
  });
  assert.equal(privList.ok, false);
  assert.equal(privList.statusCode, 404);

  // Rejects real-looking secrets or forbidden secret fields
  for (const badBody of [
    {
      serviceName: "Cloud API",
      scopeSummary: "Use sk-live1234567890abcdef123456",
      quotaLabel: "$20 cap",
    },
    {
      serviceName: "Cloud API",
      scopeSummary: "Valid non-secret scope",
      quotaLabel: "$20 cap",
      apiKey: "should-never-be-accepted",
    },
  ]) {
    const rejected = await createServicePledge({
      user: donor,
      project: publicProj,
      rawBody: badBody,
      config,
      repo,
      now,
    });
    assert.equal(rejected.ok, false);
    assert.equal(rejected.statusCode, 400);
  }

  // Accepts clean arbitrary non-AI pledge
  const created = await createServicePledge({
    user: donor,
    project: publicProj,
    rawBody: {
      serviceName: "Managed Postgres Staging Sandbox",
      scopeSummary: "Read/write test database for integration verification",
      quotaLabel: "2 GB / 30 days",
      delegationNotes: "Will coordinate directly off-platform once shortlisted.",
      expiresInDays: 30,
    },
    config,
    repo,
    now,
  });
  assert.equal(created.ok, true);
  assert.equal(created.statusCode, 201);
  assert.equal(created.pledge.status, "PLEDGED");

  // Non-donor cannot transition -> 403
  const forbidden = await transitionServicePledge({
    user: stranger,
    project: publicProj,
    pledgeId: created.pledge.id,
    action: "WITHDRAW",
    config,
    repo,
    now,
  });
  assert.equal(forbidden.ok, false);
  assert.equal(forbidden.statusCode, 403);

  // Donor marks directly delegated -> DELEGATED_DIRECTLY -> then withdraws -> WITHDRAWN -> second withdraw -> 409
  const delegated = await transitionServicePledge({
    user: donor,
    project: publicProj,
    pledgeId: created.pledge.id,
    action: "MARK_DELEGATED",
    config,
    repo,
    now,
  });
  assert.equal(delegated.ok, true);
  assert.equal(delegated.pledge.status, "DELEGATED_DIRECTLY");

  const withdrawn = await transitionServicePledge({
    user: donor,
    project: publicProj,
    pledgeId: created.pledge.id,
    action: "WITHDRAW",
    config,
    repo,
    now,
  });
  assert.equal(withdrawn.ok, true);
  assert.equal(withdrawn.pledge.status, "WITHDRAWN");

  const alreadyWithdrawn = await transitionServicePledge({
    user: donor,
    project: publicProj,
    pledgeId: created.pledge.id,
    action: "MARK_DELEGATED",
    config,
    repo,
    now,
  });
  assert.equal(alreadyWithdrawn.ok, false);
  assert.equal(alreadyWithdrawn.statusCode, 409);

  // Expired pledge status computed automatically
  assert.equal(
    resolveEffectivePledgeStatus(
      {
        status: "PLEDGED",
        withdrawnAt: null,
        delegatedAt: null,
        expiresAt: new Date("2026-12-19T00:00:00Z"),
      },
      now,
    ),
    "EXPIRED",
  );
});

test("public completion badges strictly exclude PRIVATE project acceptances and avoid platform-endorsement wording", () => {
  const solutions = [
    { status: "ACCEPTED", projectVisibility: "PUBLIC" as const },
    { status: "ACCEPTED", projectVisibility: "PUBLIC" as const },
    { status: "ACCEPTED", projectVisibility: "PRIVATE" as const }, // MUST NOT COUNT!
    { status: "SUBMITTED", projectVisibility: "PUBLIC" as const },
    { status: "WITHDRAWN", projectVisibility: "PUBLIC" as const },
  ];

  const publicCount = countPublicAcceptedSolutions(solutions);
  assert.equal(publicCount, 2, "Private-project acceptance must be excluded from public badge counts");

  // User with ONLY private acceptances gets 0 public count (no private activity disclosure)
  const privateOnlyCount = countPublicAcceptedSolutions([
    { status: "ACCEPTED", projectVisibility: "PRIVATE" },
    { status: "ACCEPTED", projectVisibility: "PRIVATE" },
  ]);
  assert.equal(privateOnlyCount, 0);
  assert.equal(resolveEarnedCompletionBadge(privateOnlyCount).level, "NONE");

  const badge = resolveEarnedCompletionBadge(publicCount);
  assert.equal(badge.label, "2 Requester-Accepted (Public)");
  assert.match(badge.description, /requester acceptance/i);
  assert.match(badge.description, /Private projects are excluded/i);
  assert.doesNotMatch(badge.label, /verified|endorsed|pro|official/i);

  // Pro membership preserves non-live billing guard and equal 1x vote weight
  assert.equal(PRO_MEMBERSHIP_INVARIANTS.liveBillingEnabled, false);
  assert.equal(PRO_MEMBERSHIP_INVARIANTS.equalVoteWeightPreserved, true);
  assert.equal(PRO_MEMBERSHIP_INVARIANTS.voteWeightMultiplier, 1);
});

test("starring enforces account auth and private 404 isolation, and /account filters revoked private stars & pledges", async () => {
  const starredSet = new Set<string>();
  const repo = {
    async toggleStar(projectId: string, userId: string) {
      const key = `${userId}:${projectId}`;
      if (starredSet.has(key)) starredSet.delete(key);
      else starredSet.add(key);
      return { starred: starredSet.has(key), starCount: starredSet.size };
    },
  };

  const publicProj = { id: "p1", authorId: "u-owner", visibility: "PUBLIC" as const, status: "OPEN" as const, invites: [] };
  const privateProj = { id: "p2", authorId: "u-owner", visibility: "PRIVATE" as const, status: "OPEN" as const, invites: [] };

  const guestRes = await toggleProjectStar({ user: null, project: publicProj, config, repo, now });
  assert.equal(guestRes.ok, false);
  assert.equal(guestRes.statusCode, 401);

  const strangerPriv = await toggleProjectStar({ user: stranger, project: privateProj, config, repo, now });
  assert.equal(strangerPriv.ok, false);
  assert.equal(strangerPriv.statusCode, 404);

  const starOn = await toggleProjectStar({ user: donor, project: publicProj, config, repo, now });
  assert.equal(starOn.ok, true);
  assert.equal(starOn.starred, true);
  assert.equal(starOn.starCount, 1);

  // Revoked private project hidden from /account stars & pledges
  const revokedPrivate = {
    id: "p-revoked",
    authorId: "u-owner",
    slug: "secret-revoked",
    title: "Secret Revoked Spec",
    visibility: "PRIVATE" as const,
    status: "OPEN" as const,
    voteCount: 0,
    invites: [
      {
        invitedUserId: donor.id,
        email: donor.email,
        token: "tok",
        revokedAt: new Date("2026-12-19T12:00:00Z"),
        expiresAt: null,
      },
    ],
  };

  const visibleStars = selectVisibleStarredProjects(
    [{ projectId: "p-revoked", project: revokedPrivate }],
    donor,
    config,
    now,
  );
  assert.equal(visibleStars.length, 0);

  const visiblePledges = selectVisibleAccountPledges(
    [
      {
        id: "pl-revoked",
        serviceName: "Staging DB",
        quotaLabel: "1 GB",
        status: "PLEDGED",
        project: revokedPrivate,
      },
    ],
    donor,
    config,
    now,
  );
  assert.equal(visiblePledges.length, 0);
});

test("Prisma schema & public pages enforce zero secret columns and public-only completion aggregation", () => {
  const schema = read("prisma/schema.prisma");
  const explore = read("src/components/ExploreFeed.tsx");
  const detail = read("src/app/projects/[slug]/page.tsx");
  const account = read("src/app/account/page.tsx");

  // ServicePledge model must never store raw keys/secrets/tokens
  const pledgeModelMatch = schema.match(/model ServicePledge \{[\s\S]*?\n\}/);
  assert.ok(pledgeModelMatch, "ServicePledge model must exist");
  assert.doesNotMatch(pledgeModelMatch[0], /\b(rawKey|apiKey|secret|token|privateKey|credential)\b/i);

  // Public pages strictly filter accepted solution counts to visibility: "PUBLIC"
  assert.match(explore, /project:\s*\{\s*visibility:\s*"PUBLIC"\s*\}/);
  assert.match(detail, /project:\s*\{\s*visibility:\s*"PUBLIC"\s*\}/);
  assert.match(account, /project:\s*\{\s*visibility:\s*"PUBLIC"\s*\}/);

  // Exploratory /pro-concept page has been removed in favor of real /account Pro utilities
  assert.equal(fs.existsSync(path.join(ROOT, "src/app/pro-concept/page.tsx")), false);
});
