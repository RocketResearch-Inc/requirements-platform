import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { loadConfig } from "../src/lib/config.ts";
import type { EntitlementUser, ProjectStatus } from "../src/lib/entitlements.ts";
import {
  addSolutionComment,
  evaluateSolution,
  listProjectSolutions,
  reviseSolution,
  submitSolution,
  type SolutionCommentRecord,
  type SolutionProjectContext,
  type SolutionRecord,
  type SolutionRepository,
} from "../src/lib/solutions-service.ts";

function makeInMemorySolutionStore(initialProject: SolutionProjectContext) {
  let project: SolutionProjectContext = { ...initialProject };
  const solutions = new Map<string, SolutionRecord>();
  const comments: SolutionCommentRecord[] = [];
  let seq = 1;

  const repo: SolutionRepository = {
    async listByProject(projectId) {
      return [...solutions.values()].filter((s) => s.projectId === projectId);
    },
    async createSolution({ projectId, authorId, input, moveProjectToEvaluating }) {
      const now = new Date();
      const record: SolutionRecord = {
        id: `sol_${seq++}`,
        projectId,
        authorId,
        summary: input.summary,
        approach: input.approach ?? null,
        deliverableUrl: input.deliverableUrl ?? null,
        repositoryUrl: input.repositoryUrl ?? null,
        deliverableNotes: input.deliverableNotes ?? null,
        status: "SUBMITTED",
        createdAt: now,
        updatedAt: now,
        responses: input.responses.map((r) => ({
          requirementItemId: r.requirementItemId,
          status: r.status,
          notes: r.notes ?? null,
        })),
        comments: [],
      };
      solutions.set(record.id, record);
      if (moveProjectToEvaluating) {
        project = { ...project, status: "EVALUATING" };
      }
      return record;
    },
    async updateSolution(solutionId, data) {
      const existing = solutions.get(solutionId);
      if (!existing) throw new Error("not found");
      const updated: SolutionRecord = {
        ...existing,
        ...(data.summary !== undefined ? { summary: data.summary } : {}),
        ...(data.approach !== undefined ? { approach: data.approach } : {}),
        ...(data.deliverableUrl !== undefined ? { deliverableUrl: data.deliverableUrl } : {}),
        ...(data.repositoryUrl !== undefined ? { repositoryUrl: data.repositoryUrl } : {}),
        ...(data.deliverableNotes !== undefined ? { deliverableNotes: data.deliverableNotes } : {}),
        ...(data.responses
          ? {
              responses: data.responses.map((r) => ({
                requirementItemId: r.requirementItemId,
                status: r.status,
                notes: r.notes ?? null,
              })),
            }
          : {}),
        ...(data.nextStatus ? { status: data.nextStatus } : {}),
        updatedAt: new Date(),
      };
      solutions.set(solutionId, updated);
      return updated;
    },
    async evaluateSolution({
      projectId,
      solutionId,
      nextSolutionStatus,
      nextProjectStatus,
      acceptWinner,
      comment,
    }) {
      if (acceptWinner) {
        for (const [id, sol] of solutions.entries()) {
          if (
            sol.projectId === projectId &&
            id !== solutionId &&
            (sol.status === "SUBMITTED" || sol.status === "SHORTLISTED" || sol.status === "CHANGES_REQUESTED")
          ) {
            solutions.set(id, { ...sol, status: "REJECTED", updatedAt: new Date() });
          }
        }
      }

      const existing = solutions.get(solutionId);
      if (!existing) throw new Error("not found");

      const nextComments = [...(existing.comments ?? [])];
      if (comment) {
        const c: SolutionCommentRecord = {
          id: `cmt_${seq++}`,
          solutionId,
          authorId: comment.authorId,
          body: comment.body,
          createdAt: new Date(),
        };
        comments.push(c);
        nextComments.push(c);
      }

      const updated: SolutionRecord = {
        ...existing,
        status: nextSolutionStatus,
        comments: nextComments,
        updatedAt: new Date(),
      };
      solutions.set(solutionId, updated);

      if (nextProjectStatus) {
        project = {
          ...project,
          status: nextProjectStatus as ProjectStatus,
          ...(acceptWinner ? { acceptedSolutionAuthorId: existing.authorId } : {}),
        };
      }

      return updated;
    },
    async addComment({ solutionId, authorId, body }) {
      const c: SolutionCommentRecord = {
        id: `cmt_${seq++}`,
        solutionId,
        authorId,
        body,
        createdAt: new Date(),
      };
      comments.push(c);
      const existing = solutions.get(solutionId);
      if (existing) {
        solutions.set(solutionId, {
          ...existing,
          comments: [...(existing.comments ?? []), c],
        });
      }
      return c;
    },
  };

  return {
    getProject: () => project,
    getSolution: (id: string) => solutions.get(id),
    repo,
    solutions,
    comments,
  };
}

const hostedConfig = loadConfig({ PLATFORM_MODE: "hosted", BILLING_PROVIDER: "mock" });

const requester: EntitlementUser = {
  id: "u-req",
  email: "maya@example.com",
  emailVerified: new Date(),
  role: "USER",
  accountTier: "OFFICIAL",
  hasActiveOfficialSubscription: true,
};

const implementerA: EntitlementUser = {
  id: "u-impl-a",
  email: "kieran@example.com",
  emailVerified: new Date(),
  role: "USER",
  accountTier: "FREE",
  hasActiveOfficialSubscription: false,
};

const implementerB: EntitlementUser = {
  id: "u-impl-b",
  email: "sara@example.com",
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

describe("solutions proposal, evaluation & acceptance service", () => {
  it("gates solution submission on account, non-author, and private project access", async () => {
    const store = makeInMemorySolutionStore({
      id: "proj-priv",
      authorId: requester.id,
      visibility: "PRIVATE",
      status: "OPEN",
      requirementIds: ["r1", "r2"],
      invites: [
        { invitedUserId: implementerA.id, token: "tok-direct-a" },
        { token: "tok-share-link" },
      ],
    });

    const validPayload = {
      summary: "Built a fast Go binary meeting every requirement with unit tests.",
      repositoryUrl: "https://github.com/example/solution",
      responses: [
        { requirementItemId: "r1", status: "MET", notes: "Covered in parser.go" },
        { requirementItemId: "r2", status: "PARTIAL", notes: "JSON output included" },
      ],
    };

    // Unauthenticated guest -> 401
    const guestRes = await submitSolution({
      user: null,
      project: store.getProject(),
      rawBody: validPayload,
      config: hostedConfig,
      repo: store.repo,
    });
    assert.equal(guestRes.ok, false);
    if (!guestRes.ok) assert.equal(guestRes.statusCode, 401);

    // Unauthorized outsider on PRIVATE project -> 404 (no slug leak)
    const outsiderRes = await submitSolution({
      user: outsider,
      project: store.getProject(),
      rawBody: validPayload,
      config: hostedConfig,
      repo: store.repo,
    });
    assert.equal(outsiderRes.ok, false);
    if (!outsiderRes.ok) assert.equal(outsiderRes.statusCode, 404);

    // Original requester cannot propose to own project -> 403
    const selfRes = await submitSolution({
      user: requester,
      project: store.getProject(),
      rawBody: validPayload,
      config: hostedConfig,
      repo: store.repo,
    });
    assert.equal(selfRes.ok, false);
    if (!selfRes.ok) assert.equal(selfRes.statusCode, 403);

    // Invited Free account holder succeeds and transitions project OPEN -> EVALUATING
    const invitedRes = await submitSolution({
      user: implementerA,
      project: store.getProject(),
      rawBody: validPayload,
      config: hostedConfig,
      repo: store.repo,
    });
    assert.equal(invitedRes.ok, true);
    if (invitedRes.ok) {
      assert.equal(invitedRes.solution.status, "SUBMITTED");
      assert.equal(invitedRes.solution.responses.length, 2);
      assert.equal(store.getProject().status, "EVALUATING");
    }

    // Outsider WITH valid untargeted share link token can also propose
    const tokenRes = await submitSolution({
      user: implementerB,
      project: store.getProject(),
      rawBody: { ...validPayload, summary: "Rust implementation submitted via valid invite link." },
      config: hostedConfig,
      repo: store.repo,
      inviteToken: "tok-share-link",
    });
    assert.equal(tokenRes.ok, true);
  });

  it("supports full evaluation lifecycle: shortlist -> request changes -> revise -> accept (with payout paused)", async () => {
    const store = makeInMemorySolutionStore({
      id: "proj-pub",
      authorId: requester.id,
      visibility: "PUBLIC",
      status: "OPEN",
      requirementIds: ["r1"],
      hasFundedBounty: true,
    });

    const subA = await submitSolution({
      user: implementerA,
      project: store.getProject(),
      rawBody: {
        summary: "Solution A initial implementation addressing requirement r1.",
        responses: [{ requirementItemId: "r1", status: "MET" }],
      },
      config: hostedConfig,
      repo: store.repo,
    });
    const subB = await submitSolution({
      user: implementerB,
      project: store.getProject(),
      rawBody: {
        summary: "Solution B competing implementation addressing requirement r1.",
        responses: [{ requirementItemId: "r1", status: "PARTIAL" }],
      },
      config: hostedConfig,
      repo: store.repo,
    });
    assert.equal(subA.ok && subB.ok, true);
    if (!subA.ok || !subB.ok) return;

    // Visibility rule: requester sees both; implementer A sees only their own before acceptance
    const listForRequester = await listProjectSolutions({
      user: requester,
      project: store.getProject(),
      config: hostedConfig,
      repo: store.repo,
    });
    const listForA = await listProjectSolutions({
      user: implementerA,
      project: store.getProject(),
      config: hostedConfig,
      repo: store.repo,
    });
    assert.equal(listForRequester.ok && listForRequester.solutions.length === 2, true);
    assert.equal(listForA.ok && listForA.solutions.length === 1, true);

    // Non-requester cannot evaluate -> 403
    const badEval = await evaluateSolution({
      user: implementerA,
      project: store.getProject(),
      solution: store.getSolution(subA.solution.id),
      rawBody: { action: "ACCEPT" },
      repo: store.repo,
    });
    assert.equal(badEval.ok, false);
    if (!badEval.ok) assert.equal(badEval.statusCode, 403);

    // Requester requests changes on A with feedback comment
    const reqChanges = await evaluateSolution({
      user: requester,
      project: store.getProject(),
      solution: store.getSolution(subA.solution.id),
      rawBody: { action: "REQUEST_CHANGES", comment: "Please add Docker healthcheck docs." },
      repo: store.repo,
    });
    assert.equal(reqChanges.ok, true);
    if (reqChanges.ok) {
      assert.equal(reqChanges.solution.status, "CHANGES_REQUESTED");
      assert.equal(reqChanges.solution.comments?.length, 1);
    }

    // Implementer A revises proposal -> moves back to SUBMITTED for re-review
    const revised = await reviseSolution({
      user: implementerA,
      project: store.getProject(),
      solution: store.getSolution(subA.solution.id),
      rawBody: {
        summary: "Updated Solution A with Docker healthcheck documentation and verified tests.",
      },
      repo: store.repo,
    });
    assert.equal(revised.ok, true);
    if (revised.ok) assert.equal(revised.solution.status, "SUBMITTED");

    // Requester accepts Solution A -> winner ACCEPTED, B REJECTED, project ACCEPTED, payout PAUSED
    const accepted = await evaluateSolution({
      user: requester,
      project: store.getProject(),
      solution: store.getSolution(subA.solution.id),
      rawBody: { action: "ACCEPT", comment: "Meets every requirement cleanly!" },
      repo: store.repo,
    });
    assert.equal(accepted.ok, true);
    if (accepted.ok) {
      assert.equal(accepted.projectAccepted, true);
      assert.equal(accepted.solution.status, "ACCEPTED");
      assert.equal(accepted.bountyPayoutStatus, "PAUSED_PENDING_INTEGRATION");
    }

    assert.equal(store.getProject().status, "ACCEPTED");
    assert.equal(store.getSolution(subB.solution.id)?.status, "REJECTED");

    // Further submissions & edits are locked (409) once project is ACCEPTED
    const lateSubmit = await submitSolution({
      user: outsider,
      project: store.getProject(),
      rawBody: { summary: "Late proposal after acceptance should be rejected." },
      config: hostedConfig,
      repo: store.repo,
    });
    assert.equal(lateSubmit.ok, false);
    if (!lateSubmit.ok) assert.equal(lateSubmit.statusCode, 409);

    // After acceptance, public viewers can see the ACCEPTED winning solution
    const listForOutsider = await listProjectSolutions({
      user: outsider,
      project: store.getProject(),
      config: hostedConfig,
      repo: store.repo,
    });
    assert.equal(listForOutsider.ok && listForOutsider.solutions.length === 1, true);
  });

  it("allows solution withdrawal before acceptance and restricts comments to requester & author", async () => {
    const store = makeInMemorySolutionStore({
      id: "proj-pub-2",
      authorId: requester.id,
      visibility: "PUBLIC",
      status: "OPEN",
      requirementIds: ["r1"],
    });

    const created = await submitSolution({
      user: implementerA,
      project: store.getProject(),
      rawBody: { summary: "Draft solution proposal ready for discussion." },
      config: hostedConfig,
      repo: store.repo,
    });
    assert.equal(created.ok, true);
    if (!created.ok) return;

    // Outsider cannot comment on someone else's proposal -> 403
    const badComment = await addSolutionComment({
      user: outsider,
      project: store.getProject(),
      solution: store.getSolution(created.solution.id),
      rawBody: { body: "Uninvited comment" },
      config: hostedConfig,
      repo: store.repo,
    });
    assert.equal(badComment.ok, false);
    if (!badComment.ok) assert.equal(badComment.statusCode, 403);

    // Requester and author can comment
    const okComment = await addSolutionComment({
      user: requester,
      project: store.getProject(),
      solution: store.getSolution(created.solution.id),
      rawBody: { body: "Looks promising—how fast is startup?" },
      config: hostedConfig,
      repo: store.repo,
    });
    assert.equal(okComment.ok, true);

    // Author withdraws solution -> requester can no longer accept a withdrawn solution (409)
    const withdrawn = await reviseSolution({
      user: implementerA,
      project: store.getProject(),
      solution: store.getSolution(created.solution.id),
      rawBody: { withdraw: true },
      repo: store.repo,
    });
    assert.equal(withdrawn.ok, true);
    if (withdrawn.ok) assert.equal(withdrawn.solution.status, "WITHDRAWN");

    const evalWithdrawn = await evaluateSolution({
      user: requester,
      project: store.getProject(),
      solution: store.getSolution(created.solution.id),
      rawBody: { action: "ACCEPT" },
      repo: store.repo,
    });
    assert.equal(evalWithdrawn.ok, false);
    if (!evalWithdrawn.ok) assert.equal(evalWithdrawn.statusCode, 409);
  });
});
