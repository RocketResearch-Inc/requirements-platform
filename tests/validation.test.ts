import { generateInviteToken } from "../src/lib/invites-service.ts";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  parseTagsInput,
  sanitizeReturnPath,
  slugifyProjectTitle,
  validateCreateInviteInput,
  validateCreateProjectInput,
  validateCreateSolutionInput,
  validateEvaluateSolutionInput,
  validateSolutionCommentInput,
  validateUpdateProjectInput,
} from "../src/lib/validation.ts";
import {
  clearRequirementDraft,
  flushPendingRequirement,
  loadRequirementDraft,
  reconcileDraftForAccount,
  reorderRequirements,
  saveRequirementDraft,
} from "../src/lib/draft-storage.ts";

describe("validation and draft preservation", () => {
  it("validates a well-formed quick-add requirements payload and defaults visibility to PUBLIC", () => {
    const res = validateCreateProjectInput({
      title: "Local Postgres Migration Guard CLI",
      description: "Detect destructive SQL migrations locally before CI runs.",
      deliverable: "Open-source CLI package + test suite",
      tags: ["Postgres", "CLI", "postgres"],
      requirements: [
        { title: "Parse SQL migration files offline", priority: "MUST_HAVE" },
        { title: "Emit JSON output for GitHub Actions", priority: "NICE_TO_HAVE" },
      ],
    });

    assert.equal(res.ok, true);
    if (res.ok) {
      assert.equal(res.data.visibility, "PUBLIC");
      assert.equal(res.data.bountyAmountCents, 0);
      assert.deepEqual(res.data.tags, ["postgres", "cli"]);
      assert.equal(res.data.requirements.length, 2);
    }
  });

  it("rejects missing requirements and negative bounties", () => {
    const res = validateCreateProjectInput({
      title: "No",
      description: "short",
      deliverable: "ok",
      bountyAmountCents: -100,
      requirements: [],
    });

    assert.equal(res.ok, false);
    if (!res.ok) {
      assert.ok(res.errors.length >= 4);
    }
  });

  it("generates clean URL slugs and prevents open-redirect return paths", () => {
    assert.equal(
      slugifyProjectTitle("Zero-Config OTLP Viewer (Docker)!", "a1b2c3"),
      "zero-config-otlp-viewer-docker-a1b2c3",
    );

    assert.equal(sanitizeReturnPath("/projects/new?draft=1"), "/projects/new?draft=1");
    assert.equal(sanitizeReturnPath("https://evil.example.com"), "/projects/new");
    assert.equal(sanitizeReturnPath("//evil.example.com/phish"), "/projects/new");
    assert.equal(sanitizeReturnPath("/\r\nLocation: https://evil.example"), "/projects/new");
  });

  it("saves, restores, and clears drafts cleanly across SSO sign-in", () => {
    const store = new Map<string, string>();
    const memoryStorage = {
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
      getItem: (k: string) => store.get(k) ?? null,
      removeItem: (k: string) => {
        store.delete(k);
      },
    };

    saveRequirementDraft(
      {
        title: "Private Team Spec",
        description: "Internal requirements draft.",
        deliverable: "Working prototype",
        tags: ["internal"],
        visibility: "PRIVATE",
        bountyAmountCents: 0,
        requirements: [{ title: "Must work offline", priority: "MUST_HAVE" }],
      },
      memoryStorage,
    );

    const restored = loadRequirementDraft(memoryStorage);
    assert.ok(restored);
    assert.equal(restored.title, "Private Team Spec");
    assert.equal(restored.visibility, "PRIVATE");
    assert.equal(restored.requirements.length, 1);

    clearRequirementDraft(memoryStorage);
    assert.equal(loadRequirementDraft(memoryStorage), null);
  });

  it("resets paid bounty on restored draft for Free accounts while keeping PRIVATE visibility intact", () => {
    const draft = {
      title: "Private Spec With Attempted Bounty",
      description: "Draft created before sign-in.",
      deliverable: "Working repo",
      tags: [],
      visibility: "PRIVATE" as const,
      bountyAmountCents: 50_000,
      requirements: [{ title: "Requirement one", priority: "MUST_HAVE" as const }],
      savedAt: new Date().toISOString(),
    };

    const forFree = reconcileDraftForAccount(draft, {
      isAuthenticated: true,
      canOfferBounty: false,
    });
    assert.equal(forFree.draft.visibility, "PRIVATE");
    assert.equal(forFree.draft.bountyAmountCents, 0);
    assert.ok(forFree.bountyResetNotice);

    const forOfficial = reconcileDraftForAccount(draft, {
      isAuthenticated: true,
      canOfferBounty: true,
    });
    assert.equal(forOfficial.draft.bountyAmountCents, 50_000);
    assert.equal(forOfficial.bountyResetNotice, null);
  });

  it("flushes pending requirement text on quick-add submit without pressing Enter", () => {
    const existing = [{ title: "First requirement", priority: "MUST_HAVE" as const }];
    const flushed = flushPendingRequirement(existing, "  Second requirement typed last  ");
    assert.equal(flushed.length, 2);
    assert.equal(flushed[1].title, "Second requirement typed last");
    assert.equal(flushed[1].priority, "MUST_HAVE");

    // Ignores empty or too-short fragments
    assert.equal(flushPendingRequirement(existing, "  ").length, 1);
  });

  it("validates partial project updates, private invite inputs, and high-entropy invite tokens", () => {
    assert.equal(validateUpdateProjectInput({}).ok, false);
    const validPatch = validateUpdateProjectInput({
      visibility: "PRIVATE",
      tags: ["Security", "internal"],
    });
    assert.equal(validPatch.ok, true);
    if (validPatch.ok) {
      assert.equal(validPatch.data.visibility, "PRIVATE");
      assert.deepEqual(validPatch.data.tags, ["security", "internal"]);
    }

    assert.equal(validateCreateInviteInput({}).ok, true);
    assert.equal(validateCreateInviteInput({ email: "not-an-email" }).ok, false);
    assert.equal(validateCreateInviteInput({ expiresInDays: 0 }).ok, false);
    assert.equal(validateCreateInviteInput({ email: "Dev@Company.example", expiresInDays: 14 }).ok, true);

    const t1 = generateInviteToken();
    const t2 = generateInviteToken();
    assert.ok(t1.length >= 43);
    assert.notEqual(t1, t2);
  });

  it("validates solution proposals, blocks unsafe URLs and unknown requirement IDs, and validates evaluation actions", () => {
    const validSol = validateCreateSolutionInput(
      {
        summary: "Working TypeScript CLI meeting both core requirements.",
        repositoryUrl: "https://github.com/example/repo",
        deliverableUrl: "https://demo.example.com",
        responses: [{ requirementItemId: "req-1", status: "MET" }],
      },
      ["req-1", "req-2"],
    );
    assert.equal(validSol.ok, true);

    const unsafeSol = validateCreateSolutionInput(
      {
        summary: "Valid summary length here.",
        deliverableUrl: "javascript:alert(1)",
        responses: [{ requirementItemId: "unknown-req", status: "MET" }],
      },
      ["req-1"],
    );
    assert.equal(unsafeSol.ok, false);
    if (!unsafeSol.ok) {
      assert.ok(unsafeSol.errors.some((e) => e.includes("http:// or https://")));
      assert.ok(unsafeSol.errors.some((e) => e.includes("unknown requirement")));
    }

    assert.equal(validateEvaluateSolutionInput({ action: "ACCEPT", comment: "Great work" }).ok, true);
    assert.equal(validateEvaluateSolutionInput({ action: "APPROVE_MAGIC" }).ok, false);
    assert.equal(validateSolutionCommentInput({ body: "Looks good!" }).ok, true);
    assert.equal(validateSolutionCommentInput({ body: "a" }).ok, false);
  });

  it("normalizes comma-separated tags and reorders requirements safely via keyboard helpers", () => {
    assert.deepEqual(
      parseTagsInput(" DevTools, AI!!, devtools, , postgres-16 "),
      ["devtools", "ai", "postgres-16"],
    );

    const items = [
      { title: "First", priority: "MUST_HAVE" as const },
      { title: "Second", priority: "NICE_TO_HAVE" as const },
      { title: "Third", priority: "MUST_HAVE" as const },
    ];
    const movedUp = reorderRequirements(items, 2, -1);
    assert.deepEqual(
      movedUp.map((i) => i.title),
      ["First", "Third", "Second"],
    );
    // Out-of-bounds move returns unchanged order
    assert.deepEqual(
      reorderRequirements(items, 0, -1).map((i) => i.title),
      ["First", "Second", "Third"],
    );
  });
});
