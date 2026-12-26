import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { loadConfig } from "../src/lib/config.ts";
import type { EntitlementUser } from "../src/lib/entitlements.ts";
import {
  donateBoundServiceKey,
  listProjectServiceKeys,
  looksLikeRealCredential,
  revokeBoundServiceKey,
  type BoundServiceKeyGrant,
  type BoundServiceKeyRepository,
  type ServiceKeyProjectContext,
} from "../src/lib/service-keys-service.ts";

function makeInMemoryKeyRepo() {
  const grants = new Map<string, BoundServiceKeyGrant>();
  let seq = 1;

  const repo: BoundServiceKeyRepository = {
    async listByProject(projectId) {
      return [...grants.values()].filter((g) => g.projectId === projectId);
    },
    async createGrant(data) {
      const record: BoundServiceKeyGrant = {
        id: `grant_${seq++}`,
        ...data,
        status: "ACTIVE",
        revokedAt: null,
        createdAt: new Date("2026-12-19T12:00:00Z"),
      };
      grants.set(record.id, record);
      return record;
    },
    async findById(grantId) {
      return grants.get(grantId) ?? null;
    },
    async revokeGrant(grantId, revokedAt) {
      const existing = grants.get(grantId);
      if (!existing) throw new Error("not found");
      const updated: BoundServiceKeyGrant = { ...existing, revokedAt, status: "REVOKED" };
      grants.set(grantId, updated);
      return updated;
    },
  };

  return { repo, grants };
}

const hostedConfig = loadConfig({ PLATFORM_MODE: "hosted", BILLING_PROVIDER: "mock" });

const donor: EntitlementUser = {
  id: "u-donor",
  email: "donor@example.com",
  emailVerified: new Date(),
  role: "USER",
  accountTier: "FREE",
  hasActiveOfficialSubscription: false,
};

const outsider: EntitlementUser = {
  id: "u-outsider",
  email: "outsider@example.com",
  emailVerified: new Date(),
  role: "USER",
  accountTier: "FREE",
  hasActiveOfficialSubscription: false,
};

describe("donated bound service keys (local mock)", () => {
  it("allows an account holder to donate a bound service key to any arbitrary accessible project (non-AI or AI)", async () => {
    const { repo } = makeInMemoryKeyRepo();
    const publicProject: ServiceKeyProjectContext = {
      id: "proj-maps",
      authorId: "u-author",
      visibility: "PUBLIC",
      status: "OPEN",
    };

    const res = await donateBoundServiceKey({
      user: donor,
      project: publicProject,
      rawBody: {
        serviceName: "Geocoding & Transit Data API (Mock)",
        scopeSummary: "Read-only routing & geocoding endpoints bound to this project",
        quotaLabel: "50,000 requests",
        expiresInDays: 30,
      },
      config: hostedConfig,
      repo,
    });

    assert.equal(res.ok, true);
    if (!res.ok) return;
    assert.ok(res.grant.mockKeyRef.startsWith("mock_bound_key_"));
    assert.equal(res.grant.status, "ACTIVE");

    const listed = await listProjectServiceKeys({
      user: outsider,
      project: publicProject,
      config: hostedConfig,
      repo,
    });
    assert.equal(listed.ok, true);
    if (listed.ok) assert.equal(listed.grants.length, 1);

    // Non-donor cannot revoke someone else's grant
    const badRevoke = await revokeBoundServiceKey({
      user: outsider,
      project: publicProject,
      grantId: res.grant.id,
      config: hostedConfig,
      repo,
    });
    assert.equal(badRevoke.ok, false);
    if (!badRevoke.ok) assert.equal(badRevoke.statusCode, 403);

    // Donor can revoke immediately
    const okRevoke = await revokeBoundServiceKey({
      user: donor,
      project: publicProject,
      grantId: res.grant.id,
      config: hostedConfig,
      repo,
    });
    assert.equal(okRevoke.ok, true);
    if (okRevoke.ok) assert.equal(okRevoke.grant.status, "REVOKED");
  });

  it("rejects inputs that look like real API keys or raw secrets and hides private projects with 404", async () => {
    const { repo } = makeInMemoryKeyRepo();
    const publicProject: ServiceKeyProjectContext = {
      id: "proj-1",
      authorId: "u-author",
      visibility: "PUBLIC",
      status: "OPEN",
    };

    assert.equal(looksLikeRealCredential("sk-1234567890abcdef123456"), true);
    assert.equal(looksLikeRealCredential("Geocoding Service (Mock)"), false);

    const rejectedKey = await donateBoundServiceKey({
      user: donor,
      project: publicProject,
      rawBody: {
        serviceName: "Test Service",
        scopeSummary: "Using sk-1234567890abcdef123456 directly",
        quotaLabel: "1000 calls",
      },
      config: hostedConfig,
      repo,
    });
    assert.equal(rejectedKey.ok, false);
    if (!rejectedKey.ok) assert.equal(rejectedKey.statusCode, 400);

    const privateProject: ServiceKeyProjectContext = {
      id: "proj-priv",
      authorId: "u-author",
      visibility: "PRIVATE",
      status: "OPEN",
      invites: [],
    };
    const hidden = await donateBoundServiceKey({
      user: outsider,
      project: privateProject,
      rawBody: {
        serviceName: "Storage Bucket (Mock)",
        scopeSummary: "Scoped object uploads",
        quotaLabel: "5 GB",
      },
      config: hostedConfig,
      repo,
    });
    assert.equal(hidden.ok, false);
    if (!hidden.ok) assert.equal(hidden.statusCode, 404);
  });
});

describe("legacy mock grant revocation follows pledge authorization", () => {
  const project: ServiceKeyProjectContext = {
    id: "p", authorId: "requester", status: "OPEN", visibility: "PUBLIC",
  };
  const reviewer: EntitlementUser = { ...outsider, role: "ADMIN" };
  for (const mode of ["restricted-beta", "self-enroll-beta", "public"]) {
    it(mode + " distinguishes a reviewer from a donor", async () => {
      const config = loadConfig({ REQCORE_ACCESS_MODE: mode,
        BETA_ALLOWED_EMAILS: mode === "restricted-beta" ? [donor.email, reviewer.email].join(",") : undefined });
      const { repo, grants } = makeInMemoryKeyRepo();
      const grant = await repo.createGrant({ projectId: project.id, donorId: donor.id,
        serviceName: "Test", scopeSummary: "Synthetic", quotaLabel: "One",
        mockKeyRef: "fixture-only", expiresAt: null });
      const args = { project, grantId: grant.id, config, repo };
      const result = await revokeBoundServiceKey({ ...args, user: reviewer });
      if (mode === "public") {
        assert.equal(result.statusCode, 200);
        assert.equal(grants.get(grant.id)?.status, "REVOKED");
        return;
      }
      assert.equal(result.statusCode, 403);
      assert.equal(grants.get(grant.id)?.revokedAt, null);
      assert.equal((await revokeBoundServiceKey({ ...args, user: { ...donor, emailVerified: null } })).statusCode, mode === "self-enroll-beta" ? 403 : 404);
      assert.equal((await revokeBoundServiceKey({ ...args, user: donor, project: { ...project, id: "other" } })).statusCode, 404);
      assert.equal(grants.get(grant.id)?.status, "ACTIVE");
      assert.equal((await revokeBoundServiceKey({ ...args, user: donor })).statusCode, 200);
      assert.equal(grants.get(grant.id)?.status, "REVOKED");
    });
  }
});
