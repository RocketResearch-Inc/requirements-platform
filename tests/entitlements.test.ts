import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { loadConfig } from "../src/lib/config.ts";
import {
  canAccessProject,
  canBrowsePublic,
  canCreatePrivateProject,
  canCreateProject,
  canEvaluateSolutions,
  canFeatureProject,
  canOfferBounty,
  canSubmitSolution,
  canUseProFeatures,
  canVoteOnProject,
  getEffectiveAccountTier,
  hasValidActiveSubscription,
  isEmailAllowedForInstance,
  type EntitlementUser,
  type ProjectPolicySubject,
  type SubscriptionRecord,
} from "../src/lib/entitlements.ts";

const hostedConfig = loadConfig({ PLATFORM_MODE: "hosted", BILLING_PROVIDER: "mock" });
const selfHostedPrivateConfig = loadConfig({
  PLATFORM_MODE: "self-hosted",
  REQUIRE_AUTH_TO_BROWSE: "true",
  ALLOWED_EMAIL_DOMAINS: "company.example",
});

const freeUser: EntitlementUser = {
  id: "user-free",
  email: "jordan@company.example",
  emailVerified: new Date(),
  role: "USER",
  accountTier: "FREE",
  hasActiveOfficialSubscription: false,
};

const officialUser: EntitlementUser = {
  id: "user-official",
  email: "maya@company.example",
  emailVerified: new Date(),
  role: "USER",
  accountTier: "OFFICIAL",
  hasActiveOfficialSubscription: true,
};

const lapsedOfficialUser: EntitlementUser = {
  ...officialUser,
  id: "user-lapsed",
  hasActiveOfficialSubscription: false,
};

const proUser: EntitlementUser = {
  ...freeUser,
  id: "user-pro",
  accountTier: "PRO",
  hasActiveProSubscription: true,
};

const unverifiedUser: EntitlementUser = {
  ...freeUser,
  id: "user-unverified",
  emailVerified: null,
};

const strangerUser: EntitlementUser = {
  ...freeUser,
  id: "user-stranger",
  email: "stranger@other.example",
};

describe("entitlements policy engine", () => {
  it("allows any signed-in account holder (Free or Official) to create public and private projects", () => {
    assert.equal(canCreateProject(null), false);
    assert.equal(canCreatePrivateProject(null), false);

    assert.equal(canCreateProject(freeUser), true);
    assert.equal(canCreatePrivateProject(freeUser), true);
    assert.equal(canCreateProject(officialUser), true);
    assert.equal(canCreatePrivateProject(officialUser), true);
  });

  it("restricts offering a paid bounty strictly to active Official Accounts in hosted mode", () => {
    assert.equal(canOfferBounty(null, hostedConfig), false);
    assert.equal(canOfferBounty(freeUser, hostedConfig), false);
    assert.equal(canOfferBounty(proUser, hostedConfig), false);
    assert.equal(canOfferBounty(lapsedOfficialUser, hostedConfig), false);
    assert.equal(canOfferBounty(officialUser, hostedConfig), true);
    assert.equal(canOfferBounty(officialUser, { ...hostedConfig, billingProvider: "stripe", liveBillingEnabled: true }), false);
    assert.equal(canOfferBounty(officialUser, { ...hostedConfig, allowReadOnlyPreview: true }), false);
    assert.equal(canOfferBounty(officialUser, selfHostedPrivateConfig), false);
  });

  it("requires a current Pro or Official subscription for Pro utilities", () => {
    const project: ProjectPolicySubject = {
      id: "proj-pro",
      authorId: proUser.id,
      visibility: "PUBLIC",
      status: "OPEN",
    };
    const lapsedProUser = { ...proUser, hasActiveProSubscription: false };
    const lapsedOfficialWithPro = { ...lapsedOfficialUser, hasActiveProSubscription: true };

    assert.equal(canUseProFeatures(freeUser), false);
    assert.equal(canUseProFeatures(lapsedProUser), false);
    assert.equal(canUseProFeatures(lapsedOfficialUser), false);
    assert.equal(canUseProFeatures(proUser), true);
    assert.equal(canUseProFeatures(officialUser), true);
    assert.equal(canUseProFeatures(lapsedOfficialWithPro), true);
    assert.equal(canOfferBounty(lapsedOfficialWithPro, hostedConfig), false);
    assert.equal(canFeatureProject(proUser, project, hostedConfig), true);
    assert.equal(canFeatureProject(lapsedProUser, project, hostedConfig), false);
    assert.equal(canFeatureProject(proUser, project, selfHostedPrivateConfig), false);
  });

  it("enforces strict isolation on private projects while honoring valid invites and blocking revoked/expired ones", () => {
    const privateProject: ProjectPolicySubject = {
      id: "proj-priv",
      authorId: freeUser.id,
      visibility: "PRIVATE",
      status: "OPEN",
    };

    const now = new Date("2026-12-19T12:00:00Z");
    const invites = [
      {
        invitedUserId: officialUser.id,
        token: "tok-direct",
      },
      {
        email: "invited@external.example",
        token: "tok-targeted-email",
        expiresAt: new Date("2026-12-25T00:00:00Z"),
      },
      {
        token: "tok-valid-link",
        expiresAt: new Date("2026-12-25T00:00:00Z"),
      },
      {
        token: "tok-revoked",
        revokedAt: new Date("2026-12-18T00:00:00Z"),
      },
      {
        token: "tok-expired",
        expiresAt: new Date("2026-12-18T00:00:00Z"),
      },
    ];

    // Author always has access (even as a Free account)
    assert.equal(canAccessProject(freeUser, privateProject, hostedConfig, { invites, now }), true);
    // Directly invited account has access
    assert.equal(canAccessProject(officialUser, privateProject, hostedConfig, { invites, now }), true);
    // Stranger without token is blocked
    assert.equal(canAccessProject(strangerUser, privateProject, hostedConfig, { invites, now }), false);
    // Stranger holding another user's email-targeted invite token is ALSO blocked
    assert.equal(
      canAccessProject(strangerUser, privateProject, hostedConfig, {
        invites,
        inviteToken: "tok-targeted-email",
        now,
      }),
      false,
    );
    // Guest without token is blocked
    assert.equal(canAccessProject(null, privateProject, hostedConfig, { invites, now }), false);
    // Valid untargeted share link token grants access
    assert.equal(
      canAccessProject(strangerUser, privateProject, hostedConfig, {
        invites,
        inviteToken: "tok-valid-link",
        now,
      }),
      true,
    );
    // Revoked and expired tokens are rejected
    assert.equal(
      canAccessProject(strangerUser, privateProject, hostedConfig, {
        invites,
        inviteToken: "tok-revoked",
        now,
      }),
      false,
    );
    assert.equal(
      canAccessProject(strangerUser, privateProject, hostedConfig, {
        invites,
        inviteToken: "tok-expired",
        now,
      }),
      false,
    );
  });

  it("gates community voting on verified accounts and public open projects", () => {
    const publicOpen: ProjectPolicySubject = {
      id: "proj-pub",
      authorId: officialUser.id,
      visibility: "PUBLIC",
      status: "OPEN",
    };
    const privateOpen: ProjectPolicySubject = {
      ...publicOpen,
      id: "proj-priv",
      visibility: "PRIVATE",
    };

    assert.equal(canVoteOnProject(freeUser, publicOpen), true);
    assert.equal(canVoteOnProject(unverifiedUser, publicOpen), false);
    assert.equal(canVoteOnProject(null, publicOpen), false);
    assert.equal(canVoteOnProject(freeUser, privateOpen), false);
  });

  it("gates solution submission and evaluation properly", () => {
    const publicOpen: ProjectPolicySubject = {
      id: "proj-pub",
      authorId: officialUser.id,
      visibility: "PUBLIC",
      status: "OPEN",
    };

    assert.equal(canSubmitSolution(freeUser, publicOpen, hostedConfig), true);
    assert.equal(canSubmitSolution(officialUser, publicOpen, hostedConfig), false); // Author cannot submit to own project
    assert.equal(canSubmitSolution(null, publicOpen, hostedConfig), false);

    assert.equal(canEvaluateSolutions(officialUser, publicOpen), true);
    assert.equal(canEvaluateSolutions(freeUser, publicOpen), false);
  });

  it("enforces self-hosted browse-auth and email domain allowlisting", () => {
    assert.equal(canBrowsePublic(null, hostedConfig), true);
    assert.equal(canBrowsePublic(null, selfHostedPrivateConfig), false);
    assert.equal(canBrowsePublic(freeUser, selfHostedPrivateConfig), true);

    assert.equal(isEmailAllowedForInstance("alice@company.example", selfHostedPrivateConfig), true);
    assert.equal(isEmailAllowedForInstance("alice@other.example", selfHostedPrivateConfig), false);
    assert.equal(isEmailAllowedForInstance("anyone@anywhere.example", hostedConfig), true);
  });

  it("requires an explicit plan and excludes expired or inactive subscriptions", () => {
    const now = new Date("2026-12-19T12:00:00Z");
    const future = new Date("2026-12-25T00:00:00Z");
    const official: SubscriptionRecord = { plan: "OFFICIAL", status: "ACTIVE", currentPeriodEnd: future };
    const pro: SubscriptionRecord = { plan: "PRO", status: "ACTIVE", currentPeriodEnd: future };
    const expiredOfficial: SubscriptionRecord = { ...official, currentPeriodEnd: now };
    const overdueOfficial: SubscriptionRecord = { ...official, status: "PAST_DUE" };
    const cancelledPro: SubscriptionRecord = { ...pro, status: "CANCELLED" };
    const missingPlan: SubscriptionRecord = { status: "ACTIVE", currentPeriodEnd: future };
    const invalidDate = { ...official, currentPeriodEnd: new Date(NaN) };

    assert.equal(hasValidActiveSubscription([official], now), true);
    assert.equal(hasValidActiveSubscription([pro], now, "OFFICIAL"), false);
    assert.equal(hasValidActiveSubscription([missingPlan], now), false);
    assert.equal(hasValidActiveSubscription([invalidDate], now), false);
    assert.equal(getEffectiveAccountTier([pro, official], now), "OFFICIAL");
    assert.equal(getEffectiveAccountTier([expiredOfficial, overdueOfficial, pro], now), "PRO");
    assert.equal(getEffectiveAccountTier([expiredOfficial, cancelledPro, missingPlan], now), "FREE");
  });
});
