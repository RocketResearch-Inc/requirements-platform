import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { loadConfig } from "../src/lib/config.ts";
import type { EntitlementUser, ProjectStatus } from "../src/lib/entitlements.ts";
import { ConflictError, ForbiddenStateError } from "../src/lib/errors.ts";
import { updateProjectWithRequirements, type CreatedProjectRecord } from "../src/lib/projects-service.ts";
import {
  addSolutionComment,
  evaluateSolution,
  reviseSolution,
  submitSolution,
  type SolutionProjectContext,
  type SolutionRecord,
} from "../src/lib/solutions-service.ts";
import { toggleProjectVote } from "../src/lib/votes-service.ts";

const hostedConfig = loadConfig({ PLATFORM_MODE: "hosted", BILLING_PROVIDER: "mock" });

const requester: EntitlementUser = {
  id: "u-req",
  email: "req@example.com",
  emailVerified: new Date(),
  role: "USER",
  accountTier: "FREE",
  hasActiveOfficialSubscription: false,
};

const adminUser: EntitlementUser = {
  id: "u-admin",
  email: "admin@example.com",
  emailVerified: new Date(),
  role: "ADMIN",
  accountTier: "FREE",
  hasActiveOfficialSubscription: false,
};

const implementerA: EntitlementUser = {
  id: "u-impl-a",
  email: "a@example.com",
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

function makeSolution(overrides: Partial<SolutionRecord> = {}): SolutionRecord {
  const now = new Date("2026-12-19T12:00:00Z");
  return {
    id: "sol-1",
    projectId: "proj-1",
    authorId: implementerA.id,
    summary: "Complete solution meeting the project requirements.",
    status: "SUBMITTED",
    createdAt: now,
    updatedAt: now,
    responses: [],
    comments: [],
    ...overrides,
  };
}

describe("Phase 2 & 3 security, authorization & concurrency regressions", () => {
  it("prevents private slug/solution existence leaks across evaluate, revise, and vote endpoints", async () => {
    const privateProject: SolutionProjectContext = {
      id: "proj-priv",
      authorId: requester.id,
      visibility: "PRIVATE",
      status: "EVALUATING",
      requirementIds: ["r1"],
      invites: [{ invitedUserId: implementerA.id, token: "tok-a" }],
    };
    const sol = makeSolution({ id: "sol-priv", projectId: privateProject.id });

    // Unauthorized outsider probing evaluateSolution -> 404 (not 403)
    const evalProbe = await evaluateSolution({
      user: outsider,
      project: privateProject,
      solution: sol,
      rawBody: { action: "ACCEPT" },
      repo: {
        async evaluateSolution() {
          throw new Error("should not reach repo");
        },
      },
      config: hostedConfig,
    });
    assert.equal(evalProbe.ok, false);
    if (!evalProbe.ok) assert.equal(evalProbe.statusCode, 404);

    // Invited collaborator trying to evaluate -> 403 (they have access, just not requester role)
    const invitedEval = await evaluateSolution({
      user: implementerA,
      project: privateProject,
      solution: sol,
      rawBody: { action: "ACCEPT" },
      repo: {
        async evaluateSolution() {
          throw new Error("should not reach repo");
        },
      },
      config: hostedConfig,
    });
    assert.equal(invitedEval.ok, false);
    if (!invitedEval.ok) assert.equal(invitedEval.statusCode, 403);
  });

  it("blocks even ADMIN from accepting a solution on behalf of the original requester", async () => {
    const publicProject: SolutionProjectContext = {
      id: "proj-pub",
      authorId: requester.id,
      visibility: "PUBLIC",
      status: "EVALUATING",
      requirementIds: ["r1"],
    };
    const sol = makeSolution({ id: "sol-pub", projectId: publicProject.id });

    const adminEval = await evaluateSolution({
      user: adminUser,
      project: publicProject,
      solution: sol,
      rawBody: { action: "ACCEPT" },
      repo: {
        async evaluateSolution() {
          throw new Error("should not reach repo");
        },
      },
      config: hostedConfig,
    });
    assert.equal(adminEval.ok, false);
    if (!adminEval.ok) assert.equal(adminEval.statusCode, 403);
  });

  it("immediately blocks solution revision and commenting when a private invite is revoked", async () => {
    const now = new Date("2026-12-19T14:00:00Z");
    const privateWithRevokedInvite: SolutionProjectContext = {
      id: "proj-priv-rev",
      authorId: requester.id,
      visibility: "PRIVATE",
      status: "EVALUATING",
      requirementIds: ["r1"],
      invites: [
        {
          invitedUserId: implementerA.id,
          email: implementerA.email,
          token: "tok-revoked",
          revokedAt: new Date("2026-12-19T13:00:00Z"),
        },
      ],
    };
    const sol = makeSolution({
      id: "sol-a",
      projectId: privateWithRevokedInvite.id,
      authorId: implementerA.id,
      status: "CHANGES_REQUESTED",
    });

    const reviseRes = await reviseSolution({
      user: implementerA,
      project: privateWithRevokedInvite,
      solution: sol,
      rawBody: { summary: "Attempting to revise after invite revocation." },
      repo: {
        async updateSolution() {
          throw new Error("should not reach repo");
        },
      },
      config: hostedConfig,
      now,
    });
    assert.equal(reviseRes.ok, false);
    if (!reviseRes.ok) assert.equal(reviseRes.statusCode, 404);

    const commentRes = await addSolutionComment({
      user: implementerA,
      project: privateWithRevokedInvite,
      solution: sol,
      rawBody: { body: "Attempting to comment after revocation." },
      config: hostedConfig,
      repo: {
        async addComment() {
          throw new Error("should not reach repo");
        },
      },
      now,
    });
    assert.equal(commentRes.ok, false);
    if (!commentRes.ok) assert.equal(commentRes.statusCode, 404);
  });

  it("protects existing solution requirement responses from destructive edits while keeping privacy toggles open", async () => {
    const projectWithSolutions: CreatedProjectRecord & { hasSolutions: boolean } = {
      id: "proj-has-sol",
      slug: "has-solutions",
      authorId: requester.id,
      title: "Project With Solutions",
      description: "Already has active solution proposals.",
      deliverable: "Working deliverable",
      tags: ["cli"],
      visibility: "PUBLIC",
      status: "EVALUATING",
      requirements: [{ order: 0, title: "Core requirement", priority: "MUST_HAVE" }],
      hasSolutions: true,
    };

    // Destructive requirement replacement is blocked (409)
    const blockedReqEdit = await updateProjectWithRequirements({
      user: requester,
      existingProject: projectWithSolutions,
      rawBody: {
        requirements: [{ title: "Completely different requirement", priority: "MUST_HAVE" }],
      },
      repo: {
        async updateProject() {
          throw new Error("should not reach repo");
        },
      },
    });
    assert.equal(blockedReqEdit.ok, false);
    if (!blockedReqEdit.ok) assert.equal(blockedReqEdit.statusCode, 409);

    // Non-destructive visibility change (PUBLIC -> PRIVATE) remains allowed for Free account
    const allowedPrivacyToggle = await updateProjectWithRequirements({
      user: requester,
      existingProject: projectWithSolutions,
      rawBody: { visibility: "PRIVATE" },
      repo: {
        async updateProject(_id, data) {
          return { ...projectWithSolutions, visibility: data.visibility ?? projectWithSolutions.visibility };
        },
      },
    });
    assert.equal(allowedPrivacyToggle.ok, true);
    if (allowedPrivacyToggle.ok) assert.equal(allowedPrivacyToggle.project.visibility, "PRIVATE");
  });

  it("enforces atomic single-winner acceptance under concurrent double-ACCEPT calls", async () => {
    let projectStatus: ProjectStatus = "EVALUATING";
    let acceptedSolutionId: string | null = null;
    const sols = new Map<string, SolutionRecord>([
      ["sol-a", makeSolution({ id: "sol-a", projectId: "proj-race", authorId: "u-a" })],
      ["sol-b", makeSolution({ id: "sol-b", projectId: "proj-race", authorId: "u-b" })],
    ]);

    const atomicRepo = {
      async evaluateSolution(params: {
        projectId: string;
        solutionId: string;
        nextSolutionStatus: SolutionRecord["status"];
        nextProjectStatus?: ProjectStatus;
        acceptWinner?: boolean;
      }) {
        // Yield once to overlap the two concurrent callers before CAS check
        await Promise.resolve();
        if (params.acceptWinner) {
          if (projectStatus !== "OPEN" && projectStatus !== "EVALUATING") {
            throw new ConflictError("Project has already been accepted concurrently.");
          }
          if (acceptedSolutionId !== null) {
            throw new ConflictError("Another solution was already accepted.");
          }
          projectStatus = "ACCEPTED";
          acceptedSolutionId = params.solutionId;
          for (const [id, s] of sols.entries()) {
            sols.set(id, {
              ...s,
              status: id === params.solutionId ? "ACCEPTED" : "REJECTED",
            });
          }
        }
        return sols.get(params.solutionId)!;
      },
    };

    const staleProjectSnapshot: SolutionProjectContext = {
      id: "proj-race",
      authorId: requester.id,
      visibility: "PUBLIC",
      status: "EVALUATING",
      requirementIds: ["r1"],
    };

    const [resA, resB] = await Promise.all([
      evaluateSolution({
        user: requester,
        project: staleProjectSnapshot,
        solution: sols.get("sol-a"),
        rawBody: { action: "ACCEPT" },
        repo: atomicRepo,
      }),
      evaluateSolution({
        user: requester,
        project: staleProjectSnapshot,
        solution: sols.get("sol-b"),
        rawBody: { action: "ACCEPT" },
        repo: atomicRepo,
      }),
    ]);

    const successes = [resA, resB].filter((r) => r.ok);
    const conflicts = [resA, resB].filter((r) => !r.ok && r.statusCode === 409);
    assert.equal(successes.length, 1);
    assert.equal(conflicts.length, 1);

    const acceptedSolutions = [...sols.values()].filter((s) => s.status === "ACCEPTED");
    assert.equal(acceptedSolutions.length, 1);
    assert.equal(acceptedSolutions[0].id, acceptedSolutionId);
  });

  it("maps concurrent transaction conflicts cleanly to 409/403 in submitSolution and toggleProjectVote", async () => {
    const openProject: SolutionProjectContext = {
      id: "proj-open",
      authorId: requester.id,
      visibility: "PUBLIC",
      status: "OPEN",
      requirementIds: ["r1"],
    };

    const submitRace = await submitSolution({
      user: implementerA,
      project: openProject,
      rawBody: { summary: "Concurrent solution arriving right after acceptance." },
      config: hostedConfig,
      repo: {
        async createSolution() {
          throw new ConflictError("This project is no longer accepting proposed solutions.");
        },
      },
    });
    assert.equal(submitRace.ok, false);
    if (!submitRace.ok) assert.equal(submitRace.statusCode, 409);

    const voteSwitchedPrivateRace = await toggleProjectVote({
      user: implementerA,
      project: openProject,
      repo: {
        async toggleVote() {
          throw new ForbiddenStateError("Private projects are excluded from community voting.");
        },
      },
    });
    assert.equal(voteSwitchedPrivateRace.ok, false);
    if (!voteSwitchedPrivateRace.ok) assert.equal(voteSwitchedPrivateRace.statusCode, 403);

    const voteClosedRace = await toggleProjectVote({
      user: implementerA,
      project: openProject,
      repo: {
        async toggleVote() {
          throw new ConflictError("Voting is closed for projects in ACCEPTED status.");
        },
      },
    });
    assert.equal(voteClosedRace.ok, false);
    if (!voteClosedRace.ok) assert.equal(voteClosedRace.statusCode, 409);
  });
});
