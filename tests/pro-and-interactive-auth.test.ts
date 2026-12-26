import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  GOOGLE_MINIMAL_AUTH_PARAMS,
  evaluateSignInPolicy,
  sanitizeLinkedAccountForStorage,
} from "../src/lib/auth-policy.ts";
import { loadConfig } from "../src/lib/config.ts";
import { validateSameOriginMutation } from "../src/lib/csrf-origin.ts";
import {
  canAccessFeed,
  canFeatureProject,
  canUseProFeatures,
  isProMemberActive,
  type EntitlementUser,
} from "../src/lib/entitlements.ts";
import {
  MAX_SAVED_FILTERS_PER_USER,
  PRO_UPGRADE_UNAVAILABLE_MESSAGE,
  buildAuthorizedWatchlistExport,
  createSavedFilter,
  deleteSavedFilter,
  listSavedFilters,
  resolveVisiblePinnedSolution,
  toggleProjectFeaturedPlacement,
  updatePinnedPublicSolution,
  updateUserPreferences,
  type PinnedSolutionCandidate,
  type SavedFilterRecord,
} from "../src/lib/pro-membership-service.ts";

const ROOT = process.cwd();
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");
const now = new Date("2026-12-20T19:30:00Z");

const interactiveHostedConfig = loadConfig({
  REQCORE_ACCESS_MODE: "public",
  NODE_ENV: "production",
  PLATFORM_MODE: "hosted",
  APP_URL: "https://app.example.invalid",
  AUTH_URL: "https://app.example.invalid",
  AUTH_GOOGLE_ID: "synthetic-google-id",
  AUTH_GOOGLE_SECRET: "synthetic-google-secret",
  BILLING_PROVIDER: "disabled",
  LIVE_BILLING_ENABLED: "false",
});

const readOnlyPreviewConfig = loadConfig({
  NODE_ENV: "production",
  PLATFORM_MODE: "hosted",
  RENDER: "true",
  RENDER_EXTERNAL_URL: "https://fixture-preview.onrender.com",
  ALLOW_READ_ONLY_PREVIEW: "true",
  IMAGE_UPLOADS_ENABLED: "false",
  BILLING_PROVIDER: "disabled",
  LIVE_BILLING_ENABLED: "false",
});

const freeUser: EntitlementUser = {
  id: "u-free",
  email: "free@example.com",
  emailVerified: now,
  role: "USER",
  accountTier: "FREE",
  hasActiveOfficialSubscription: false,
  hasActiveProSubscription: false,
  showProBadge: true,
};

const proUser: EntitlementUser = {
  id: "u-pro",
  email: "pro@example.com",
  emailVerified: now,
  role: "USER",
  accountTier: "PRO",
  hasActiveOfficialSubscription: false,
  hasActiveProSubscription: true,
  showProBadge: true,
};

const lapsedProUser: EntitlementUser = {
  ...proUser,
  id: "u-lapsed-pro",
  hasActiveProSubscription: false,
};

const officialUser: EntitlementUser = {
  id: "u-official",
  email: "official@example.com",
  emailVerified: now,
  role: "USER",
  accountTier: "OFFICIAL",
  hasActiveOfficialSubscription: true,
  hasActiveProSubscription: true,
  showProBadge: true,
};

describe("Google sign-in, authenticated feed gating, dismissible guidance & Pro Membership", () => {
  it("enforces strict Google email_verified === true, uses 'Sign In' copy, and removes /pro-concept", () => {
    assert.equal(
      evaluateSignInPolicy({ provider: "google", email: "user@example.com", emailVerifiedClaim: true }, interactiveHostedConfig).allowed,
      true,
    );
    assert.equal(
      evaluateSignInPolicy({ provider: "google", email: "user@example.com", emailVerifiedClaim: false }, interactiveHostedConfig).allowed,
      false,
    );
    assert.equal(
      evaluateSignInPolicy({ provider: "google", email: "user@example.com", emailVerifiedClaim: undefined }, interactiveHostedConfig).allowed,
      false,
      "Google sign-in must fail closed when email_verified claim is missing",
    );

    const layout = read("src/app/layout.tsx");
    const signin = read("src/app/(auth)/signin/page.tsx");
    const proposalForm = read("src/components/SolutionProposalForm.tsx");
    const explore = read("src/components/ExploreFeed.tsx");
    const authSrc = read("src/lib/auth.ts");

    assert.doesNotMatch(layout, /Sign in with SSO/);
    assert.doesNotMatch(signin, /Sign in with SSO/);
    assert.doesNotMatch(proposalForm, /Sign in with SSO/);
    assert.match(layout, />\s*Sign In\s*</);
    assert.match(signin, /google:\s*"Sign In with Google"/);
    assert.match(authSrc, /GOOGLE_MINIMAL_AUTH_PARAMS/);
    assert.match(authSrc, /sanitizeLinkedAccountForStorage/);
    assert.match(authSrc, /emailVerified:\s*new Date\(\)/);

    // Verify minimal Google OIDC scopes (no offline refresh tokens, no sensitive/restricted scopes)
    assert.equal(GOOGLE_MINIMAL_AUTH_PARAMS.scope, "openid email profile");
    assert.equal(GOOGLE_MINIMAL_AUTH_PARAMS.access_type, "online");
    assert.equal(GOOGLE_MINIMAL_AUTH_PARAMS.prompt, "select_account");
    assert.doesNotMatch(GOOGLE_MINIMAL_AUTH_PARAMS.scope, /drive|gmail|calendar|contacts|youtube|offline/i);

    // Verify OAuth bearer/ID/refresh tokens are stripped before Account table persistence
    const minimized = sanitizeLinkedAccountForStorage({
      userId: "u-1",
      type: "oidc",
      provider: "google",
      providerAccountId: "sub-12345",
      scope: "openid email profile",
      access_token: "ya29.synthetic_access_token",
      refresh_token: "1//synthetic_refresh_token",
      id_token: "header.payload.signature",
      expires_at: 1999999999,
      token_type: "Bearer",
      session_state: "sess-123",
    });
    assert.deepEqual(minimized, {
      userId: "u-1",
      type: "oidc",
      provider: "google",
      providerAccountId: "sub-12345",
      scope: "openid email profile",
      access_token: null,
      refresh_token: null,
      id_token: null,
      expires_at: null,
      token_type: null,
      session_state: null,
    });

    // Check that visitors can reach the privacy notice from the layout and sign-in page.
    const privacy = read("src/app/privacy/page.tsx");
    assert.doesNotMatch(privacy, /redirect\(["']\/signin/);
    assert.match(privacy, /GOOGLE_MINIMAL_AUTH_PARAMS\.scope/);
    assert.match(privacy, /before it saves a new account link/);
    assert.match(privacy, /sessionStorage/);
    assert.match(privacy, /unrestricted share link/);
    assert.match(privacy, /config.requireAuthToBrowse/);
    assert.match(privacy, /myaccount\.google\.com\/permissions/);
    assert.match(layout, /href="\/privacy"/);
    assert.match(signin, /href="\/privacy"/);

    // /pro-concept route and navigation links are completely removed
    assert.equal(fs.existsSync(path.join(ROOT, "src/app/pro-concept/page.tsx")), false);
    assert.doesNotMatch(layout, /\/pro-concept/);
    assert.doesNotMatch(explore, /\/pro-concept/);
  });

  it("allows anonymous public feed browsing by default and enforces login when REQUIRE_AUTH_TO_BROWSE is enabled", () => {
    assert.equal(canAccessFeed(null, interactiveHostedConfig), true);
    assert.equal(canAccessFeed(null, { ...interactiveHostedConfig, requireAuthToBrowse: true }), false);
    assert.equal(canAccessFeed(freeUser, interactiveHostedConfig), true);
    assert.equal(canAccessFeed(proUser, interactiveHostedConfig), true);

    // Preserved zero-SSO read-only preview remains accessible anonymously
    assert.equal(canAccessFeed(null, readOnlyPreviewConfig), true);

    // Server-side ExploreFeed & GET /api/projects gate BEFORE querying projects
    const explore = read("src/components/ExploreFeed.tsx");
    const gateIdx = explore.indexOf("if (!canAccessFeed(user, config))");
    const queryIdx = explore.indexOf("db.project");
    assert.ok(gateIdx > 0 && queryIdx > gateIdx, "ExploreFeed must enforce canAccessFeed before DB queries");
    assert.match(explore, /sanitizeReturnPath/);

    const projectsApi = read("src/app/api/projects/route.ts");
    const apiGateIdx = projectsApi.indexOf("if (!canAccessFeed(user, config))");
    const apiQueryIdx = projectsApi.indexOf("db.project.findMany");
    assert.ok(apiGateIdx > 0 && apiQueryIdx > apiGateIdx, "GET /api/projects must enforce canAccessFeed before DB queries");
  });

  it("persists per-user dismissible feed instructions for all signed-in accounts and gates showProBadge to active Pro", async () => {
    const dbPrefs = new Map<string, { feedInstructionsDismissedAt: Date | null; showProBadge: boolean }>();
    const repo = {
      async updatePreferences(userId: string, data: { feedInstructionsDismissedAt?: Date | null; showProBadge?: boolean }) {
        const prev = dbPrefs.get(userId) ?? { feedInstructionsDismissedAt: null, showProBadge: true };
        const next = {
          feedInstructionsDismissedAt:
            data.feedInstructionsDismissedAt !== undefined ? data.feedInstructionsDismissedAt : prev.feedInstructionsDismissedAt,
          showProBadge: data.showProBadge !== undefined ? data.showProBadge : prev.showProBadge,
        };
        dbPrefs.set(userId, next);
        return next;
      },
    };

    // Unauthenticated rejected (401)
    const guest = await updateUserPreferences({
      user: null,
      rawBody: { feedInstructionsDismissed: true },
      repo,
      now,
    });
    assert.equal(guest.ok, false);
    if (!guest.ok) assert.equal(guest.statusCode, 401);

    // Free user can dismiss & restore feed instructions
    const dismissed = await updateUserPreferences({
      user: freeUser,
      rawBody: { feedInstructionsDismissed: true },
      repo,
      now,
    });
    assert.equal(dismissed.ok, true);
    if (dismissed.ok) assert.equal(dismissed.preferences.feedInstructionsDismissedAt?.getTime(), now.getTime());

    const restored = await updateUserPreferences({
      user: freeUser,
      rawBody: { feedInstructionsDismissed: false },
      repo,
      now,
    });
    assert.equal(restored.ok, true);
    if (restored.ok) assert.equal(restored.preferences.feedInstructionsDismissedAt, null);

    // Free user cannot toggle Pro badge (403 with honest non-live upgrade notice)
    const freeBadge = await updateUserPreferences({
      user: freeUser,
      rawBody: { showProBadge: false },
      repo,
      now,
    });
    assert.equal(freeBadge.ok, false);
    if (!freeBadge.ok) {
      assert.equal(freeBadge.statusCode, 403);
      assert.equal(freeBadge.error, PRO_UPGRADE_UNAVAILABLE_MESSAGE);
    }

    // Active Pro user can toggle Pro badge
    const proBadge = await updateUserPreferences({
      user: proUser,
      rawBody: { showProBadge: false },
      repo,
      now,
    });
    assert.equal(proBadge.ok, true);
    if (proBadge.ok) assert.equal(proBadge.preferences.showProBadge, false);

    // UI accessibility wiring check
    const guidance = read("src/components/DismissibleFeedGuidance.tsx");
    assert.match(guidance, /aria-label=\{`Dismiss \$\{appName\} Feed instructions`\}/);
    assert.match(guidance, /role="status"/);
    assert.match(guidance, /role="alert"/);
    assert.match(guidance, /\/api\/account\/preferences/);
  });

  it("enforces Pro Membership entitlements on saved filters, watchlist export, pinned public solutions, and labeled featured slots", async () => {
    assert.equal(isProMemberActive(freeUser), false);
    assert.equal(isProMemberActive(lapsedProUser), false);
    assert.equal(isProMemberActive(proUser), true);
    assert.equal(isProMemberActive(officialUser), true);
    assert.equal(canUseProFeatures(freeUser), false);
    assert.equal(canUseProFeatures(proUser), true);

    // 1. Saved Filters: owner-isolated, Pro-gated, max-20 capped
    const savedStore: SavedFilterRecord[] = [];
    const filterRepo = {
      async listByUser(userId: string) {
        return savedStore.filter((f) => f.userId === userId);
      },
      async countByUser(userId: string) {
        return savedStore.filter((f) => f.userId === userId).length;
      },
      async createFilter(data: { userId: string; name: string; query: string | null; tags: string[]; sort: string }) {
        const rec: SavedFilterRecord = { id: `sf_${savedStore.length + 1}`, ...data, createdAt: now };
        savedStore.push(rec);
        return rec;
      },
      async deleteOwnedFilter(filterId: string, userId: string) {
        const idx = savedStore.findIndex((f) => f.id === filterId && f.userId === userId);
        if (idx === -1) return false;
        savedStore.splice(idx, 1);
        return true;
      },
    };

    assert.equal((await listSavedFilters({ user: null, repo: filterRepo })).statusCode, 401);
    assert.equal((await listSavedFilters({ user: freeUser, repo: filterRepo })).statusCode, 403);
    assert.equal((await createSavedFilter({ user: lapsedProUser, rawBody: { name: "Civic", tags: "civic" }, repo: filterRepo })).statusCode, 403);

    const created = await createSavedFilter({
      user: proUser,
      rawBody: { name: "Civic Transit", query: "gtfs", tags: "civic, transit", sort: "top" },
      repo: filterRepo,
    });
    assert.equal(created.ok, true);
    const createdId = created.ok ? created.filter.id : "";

    // Another Pro user cannot delete proUser's filter (404)
    assert.equal((await deleteSavedFilter({ user: officialUser, filterId: createdId, repo: filterRepo })).statusCode, 404);
    assert.equal((await deleteSavedFilter({ user: proUser, filterId: createdId, repo: filterRepo })).statusCode, 200);

    // Max-20 saved filter cap
    for (let i = 0; i < MAX_SAVED_FILTERS_PER_USER; i += 1) {
      await createSavedFilter({ user: proUser, rawBody: { name: `Filter ${i + 1}`, tags: `tag-${i}` }, repo: filterRepo });
    }
    assert.equal(
      (await createSavedFilter({ user: proUser, rawBody: { name: "Overflow", tags: "extra" }, repo: filterRepo })).statusCode,
      409,
    );

    // 2. Authorized Watchlist Export excludes revoked private projects and blocks Free/lapsed users
    const stars = [
      {
        projectId: "p-pub",
        project: { id: "p-pub", authorId: "u-other", slug: "public-spec", title: "Public Spec", visibility: "PUBLIC" as const, status: "OPEN" as const, voteCount: 5, invites: [] },
      },
      {
        projectId: "p-priv-revoked",
        project: {
          id: "p-priv-revoked",
          authorId: "u-other",
          slug: "secret-revoked",
          title: "Secret Revoked Spec",
          visibility: "PRIVATE" as const,
          status: "OPEN" as const,
          voteCount: 0,
          invites: [{ invitedUserId: proUser.id, email: proUser.email, token: "t1", revokedAt: new Date("2026-12-19T00:00:00Z"), expiresAt: null }],
        },
      },
    ];
    assert.equal(buildAuthorizedWatchlistExport({ user: freeUser, stars, config: interactiveHostedConfig, now }).statusCode, 403);
    const exported = buildAuthorizedWatchlistExport({ user: proUser, stars, config: interactiveHostedConfig, now });
    assert.equal(exported.ok, true);
    if (exported.ok) {
      assert.equal(exported.payload.itemCount, 1);
      assert.equal(exported.payload.items[0].slug, "public-spec");
    }

    // 3. Pinned Public Accepted Solution: strictly PUBLIC + ACCEPTED + owned; hidden if flipped PRIVATE or Pro lapses
    const solutionsMap = new Map<string, PinnedSolutionCandidate>([
      ["sol-pub-acc", { id: "sol-pub-acc", authorId: proUser.id, status: "ACCEPTED", summary: "Built it", project: { slug: "pub", title: "Public", visibility: "PUBLIC" } }],
      ["sol-priv-acc", { id: "sol-priv-acc", authorId: proUser.id, status: "ACCEPTED", summary: "Secret", project: { slug: "priv", title: "Private", visibility: "PRIVATE" } }],
      ["sol-pub-sub", { id: "sol-pub-sub", authorId: proUser.id, status: "SUBMITTED", summary: "Pending", project: { slug: "pub", title: "Public", visibility: "PUBLIC" } }],
    ]);
    let pinnedId: string | null = null;
    const pinRepo = {
      async findSolutionById(id: string) {
        return solutionsMap.get(id) ?? null;
      },
      async setPinnedSolution(_userId: string, id: string | null) {
        pinnedId = id;
      },
    };
    assert.equal((await updatePinnedPublicSolution({ user: freeUser, rawBody: { solutionId: "sol-pub-acc" }, repo: pinRepo })).statusCode, 403);
    assert.equal((await updatePinnedPublicSolution({ user: proUser, rawBody: { solutionId: "sol-priv-acc" }, repo: pinRepo })).statusCode, 400);
    assert.equal((await updatePinnedPublicSolution({ user: proUser, rawBody: { solutionId: "sol-pub-sub" }, repo: pinRepo })).statusCode, 400);
    assert.equal((await updatePinnedPublicSolution({ user: officialUser, rawBody: { solutionId: "sol-pub-acc" }, repo: pinRepo })).statusCode, 404);
    assert.equal((await updatePinnedPublicSolution({ user: proUser, rawBody: { solutionId: "sol-pub-acc" }, repo: pinRepo })).statusCode, 200);
    assert.equal(pinnedId, "sol-pub-acc");
    assert.ok(resolveVisiblePinnedSolution({ ...proUser, pinnedSolutionId: pinnedId }, solutionsMap.get("sol-pub-acc")));
    assert.equal(resolveVisiblePinnedSolution({ ...lapsedProUser, pinnedSolutionId: pinnedId }, solutionsMap.get("sol-pub-acc")), null);
    assert.equal(resolveVisiblePinnedSolution({ ...proUser, pinnedSolutionId: "sol-priv-acc" }, solutionsMap.get("sol-priv-acc")), null);

    // 4. Labeled Sponsored/Featured Placement: bounded (max 1 / 7d), PUBLIC OPEN only, 404 on stranger private probe
    const pubProj = { id: "p1", slug: "p1", authorId: proUser.id, visibility: "PUBLIC" as const, status: "OPEN" as const, featuredUntil: null, invites: [] };
    const privProj = { id: "p2", slug: "p2", authorId: proUser.id, visibility: "PRIVATE" as const, status: "OPEN" as const, featuredUntil: null, invites: [] };
    assert.equal(canFeatureProject(proUser, pubProj, interactiveHostedConfig), true);
    assert.equal(canFeatureProject(proUser, privProj, interactiveHostedConfig), false);
    assert.equal(canFeatureProject(freeUser, pubProj, interactiveHostedConfig), false);

    let activeOtherFeatured = 0;
    const featRepo = {
      async countActiveFeaturedByUser() {
        return activeOtherFeatured;
      },
      async setFeaturedUntil(projectId: string, featuredUntil: Date | null) {
        return { id: projectId, featuredUntil };
      },
    };
    assert.equal(
      (await toggleProjectFeaturedPlacement({ user: freeUser, project: privProj, rawBody: { featured: true }, config: interactiveHostedConfig, repo: featRepo, now })).statusCode,
      404,
    );
    assert.equal(
      (await toggleProjectFeaturedPlacement({ user: proUser, project: privProj, rawBody: { featured: true }, config: interactiveHostedConfig, repo: featRepo, now })).statusCode,
      400,
    );
    const featOn = await toggleProjectFeaturedPlacement({ user: proUser, project: pubProj, rawBody: { featured: true }, config: interactiveHostedConfig, repo: featRepo, now });
    assert.equal(featOn.ok, true);
    if (featOn.ok) assert.ok(featOn.featuredUntil && featOn.featuredUntil.getTime() > now.getTime());
    activeOtherFeatured = 1;
    assert.equal(
      (await toggleProjectFeaturedPlacement({ user: proUser, project: pubProj, rawBody: { featured: true }, config: interactiveHostedConfig, repo: featRepo, now })).statusCode,
      409,
    );
  });

  it("enforces same-origin CSRF checks on custom mutating APIs", () => {
    const env = { APP_URL: "https://app.example.invalid", AUTH_URL: "https://app.example.invalid" };

    // Safe GET allowed
    assert.equal(
      validateSameOriginMutation(new Request("https://app.example.invalid/api/projects", { method: "GET" }), env).allowed,
      true,
    );
    // Same-origin POST allowed
    assert.equal(
      validateSameOriginMutation(
        new Request("https://app.example.invalid/api/projects", {
          method: "POST",
          headers: { origin: "https://app.example.invalid", "sec-fetch-site": "same-origin" },
        }),
        env,
      ).allowed,
      true,
    );
    // Cross-origin POST rejected
    assert.equal(
      validateSameOriginMutation(
        new Request("https://app.example.invalid/api/projects", {
          method: "POST",
          headers: { origin: "https://evil.attacker.invalid" },
        }),
        env,
      ).allowed,
      false,
    );
    // Cross-site Sec-Fetch-Site rejected even without Origin
    assert.equal(
      validateSameOriginMutation(
        new Request("https://app.example.invalid/api/account/preferences", {
          method: "PATCH",
          headers: { "sec-fetch-site": "cross-site" },
        }),
        env,
      ).allowed,
      false,
    );
    // Auth & webhook routes delegate to their own CSRF/signature/503 handlers
    assert.equal(
      validateSameOriginMutation(
        new Request("https://app.example.invalid/api/webhooks/stripe", {
          method: "POST",
          headers: { origin: "https://stripe.com" },
        }),
        env,
      ).allowed,
      true,
    );
  });
});
