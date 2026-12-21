import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  executeAdminModerationAction,
  type AbuseReportRecord,
  type AbuseReportRepository,
  type ModerationAuditRecord,
} from "../src/lib/abuse-reports-service.ts";
import type { EntitlementUser } from "../src/lib/entitlements.ts";

const now = new Date("2026-12-20T18:00:00Z");
const admin: EntitlementUser = {
  id: "admin",
  email: "admin@example.com",
  emailVerified: now,
  role: "ADMIN",
  accountTier: "FREE",
  hasActiveOfficialSubscription: false,
};

function setup() {
  const original: AbuseReportRecord = {
    id: "flag_1",
    reporterId: "reporter",
    targetType: "COMMENT",
    targetId: "comment_1",
    projectId: "project_1",
    reason: "CREDENTIALS_OR_PII_EXPOSURE",
    details: "Reported comment evidence.",
    status: "OPEN",
    reviewedById: null,
    resolutionNote: null,
    reviewedAt: null,
    createdAt: new Date("2026-12-19T18:00:00Z"),
  };
  let report = original;
  let reads = 0;
  const audits: ModerationAuditRecord[] = [];
  const repo: Pick<AbuseReportRepository, "findById" | "applyModerationAction"> = {
    async findById(id) {
      reads++;
      return id === report.id ? report : null;
    },
    async applyModerationAction(data) {
      if (report.id !== data.reportId || report.status !== "OPEN") return null;
      report = {
        ...report,
        status: data.nextStatus,
        resolutionNote: data.resolutionNote,
        reviewedAt: data.reviewedAt,
        reviewedById: data.actorId,
      };
      const audit: ModerationAuditRecord = {
        id: "audit_1",
        action: data.action,
        actorId: data.actorId,
        createdAt: data.reviewedAt,
        reason: data.resolutionNote,
        reportId: report.id,
        targetId: report.targetId,
        targetType: report.targetType,
      };
      audits.push(audit);
      return { report, audit };
    },
  };

  return {
    original,
    audits,
    reads: () => reads,
    run: (rawBody: unknown, user: EntitlementUser | null = admin, reportId = original.id) =>
      executeAdminModerationAction({ user, rawBody, reportId, repo, now }),
  };
}

test("records an externally completed moderation action and preserves a comment flag's evidence", async () => {
  const { original, audits, run } = setup();
  const resolutionNote = "Reviewed and resolved through the support channel.";
  const result = await run({ action: "RECORD_ACTION", resolutionNote: ` ${resolutionNote} ` });
  assert.equal(result.statusCode, 200);
  assert.ok(result.ok);
  assert.deepEqual(result.report, {
    ...original,
    status: "ACTION_TAKEN",
    reviewedById: admin.id,
    reviewedAt: now,
    resolutionNote,
  });
  assert.deepEqual(audits, [{
    id: "audit_1",
    action: "RECORD_ACTION",
    actorId: admin.id,
    reportId: original.id,
    targetType: "COMMENT",
    targetId: original.targetId,
    reason: resolutionNote,
    createdAt: now,
  }]);
});

test("rejects unauthorized, undocumented, destructive, and underdocumented actions before report lookup", async () => {
  const { audits, reads, run } = setup();
  const payload = { action: "RECORD_ACTION", resolutionNote: "Reviewed externally." };
  assert.equal((await run(payload, null)).statusCode, 401);
  assert.equal((await run(payload, { ...admin, role: "USER" })).statusCode, 403);
  assert.equal((await run({ ...payload, action: "PURGE_COMMENT" })).statusCode, 400);
  assert.equal((await run({ ...payload, action: "REMOVE_IMAGE" })).statusCode, 501);
  for (const resolutionNote of [undefined, "  no  ", "x".repeat(1001)]) {
    assert.equal((await run({ ...payload, resolutionNote })).statusCode, 400);
  }
  assert.equal(reads(), 0);
  assert.deepEqual(audits, []);
  assert.equal((await run(payload, admin, "missing")).statusCode, 404);
});

test("concurrent dismissal and action recording produce one resolution and audit entry", async () => {
  const { audits, run } = setup();
  const results = await Promise.all([
    run({ action: "DISMISS_REPORT", resolutionNote: "Reviewed and dismissed." }),
    run({ action: "RECORD_ACTION", resolutionNote: "Reviewed and resolved elsewhere." }),
  ]);
  assert.deepEqual(results.map((result) => result.statusCode).sort(), [200, 409]);
  assert.equal(audits.length, 1);
  assert.equal((await run({ action: "RECORD_ACTION", resolutionNote: "Reviewed again." })).statusCode, 409);
  assert.equal(audits.length, 1);
});

test("admin authorization and the write limiter run before parsing moderation requests", () => {
  const route = readFileSync(new URL("../src/app/api/reports/[reportId]/route.ts", import.meta.url), "utf8");
  assert.match(route, /if \(!user\)[\s\S]*if \(user\.role !== "ADMIN"\)[\s\S]*await enforceWriteRateLimit\(\{\s*bucket: "moderation-action"[\s\S]*await readModerationBody\(request\)/);
});

test("admin queue gates report queries, defaults to open and pages with a stable oldest-first cursor", () => {
  const page = readFileSync(new URL("../src/app/admin/moderation/page.tsx", import.meta.url), "utf8");
  assert.match(page, /user\.role !== "ADMIN"[\s\S]*db\.abuseReport\.findUnique[\s\S]*db\.abuseReport\.findMany/);
  assert.match(page, /const status = .* : "OPEN";/);
  assert.match(page, /const direction = backwards \? "desc" : "asc";/);
  assert.match(page, /orderBy: \[\{ createdAt: direction \}, \{ id: direction \}\]/);
  assert.match(page, /take: PAGE_SIZE \+ 1/);
  assert.match(page, /project: \{ select: \{ slug: true \} \}/);
  assert.doesNotMatch(page, /reporter|inviteToken/);
});
