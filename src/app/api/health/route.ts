import { NextResponse } from "next/server";
import { getConfig, validateRuntimeReadiness } from "@/lib/config";
import { db } from "@/lib/db";
import { buildPreviewRobotsHeaders, createCachedHealthProbe } from "@/lib/preview-headers";

const dbHealthProbe = createCachedHealthProbe(async () => {
  // Check the deployed schema without touching any user rows or mutating counters.
  const [schema] = await db.$queryRaw<Array<{ ready: boolean }>>`
    SELECT NOT EXISTS (
      SELECT 1 FROM unnest(ARRAY[
        'User', 'Account', 'Session', 'VerificationToken', 'Subscription', 'Project',
        'RequirementItem', 'ProjectVote', 'ProjectInvite', 'PendingProjectInvite', 'PendingInviteRecipient', 'Solution', 'SolutionRequirementResponse',
        'SolutionComment', 'ProjectComment', 'ProjectBuilderClaim', 'ProjectAlternative', 'AiCreditPurchase', 'Bounty', 'Payout', 'ProjectStar', 'ServicePledge', 'ProjectImage',
        'StripeWebhookEvent', 'AbuseReport', 'ModerationAuditLog', 'SavedFilter', 'WriteRateLimitCounter',
        'BetaRemoval', 'BetaEnrollment', 'BetaRemovalDeletionDue', 'ModerationNotice'
      ]) AS required(name)
      WHERE to_regclass(quote_ident(required.name)) IS NULL
    ) AND EXISTS (
      SELECT 1 FROM pg_attribute
      WHERE attrelid = '"Subscription"'::regclass AND attname = 'plan'
        AND attnotnull AND NOT atthasdef AND NOT attisdropped
    ) AND NOT EXISTS (
      SELECT 1 FROM (VALUES
        ('User', 'feedInstructionsDismissedAt'), ('User', 'showProBadge'), ('User', 'pinnedSolutionId'), ('User', 'aiDiscoveryBonusCredits'),
        ('Project', 'featuredUntil'), ('Project', 'acceptanceChecks'), ('Subscription', 'lastStripeEventCreatedAt'),
        ('Subscription', 'lastStripeEventId')
      ) AS required(relation, field)
      WHERE NOT EXISTS (
        SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass(quote_ident(required.relation))
          AND attname = required.field AND NOT attisdropped
      )
    ) AND (SELECT count(*) = 3 FROM pg_trigger
      WHERE tgenabled IN ('O', 'A') AND (
        (tgrelid = '"BetaRemoval"'::regclass AND tgname = 'BetaRemoval_revoke_sessions') OR
        (tgrelid = '"Session"'::regclass AND tgname IN
          ('Session_block_removed_beta_user_insert', 'Session_block_removed_beta_user_reassignment'))
      )
    ) AND EXISTS (
      SELECT 1 FROM pg_trigger WHERE tgrelid = '"AbuseReport"'::regclass
        AND tgname = 'AbuseReport_queue_notice' AND tgenabled IN ('O', 'A')
    ) AND (SELECT count(*) = 7 FROM pg_trigger WHERE tgenabled IN ('O','A') AND (
      (tgrelid = '"User"'::regclass AND tgname = 'User_reset_email_identity') OR
      (tgrelid = '"BetaRemoval"'::regclass AND tgname = 'BetaRemoval_retire_recipient') OR
      (tgrelid = '"ProjectInvite"'::regclass AND tgname = 'ProjectInvite_retire_detached') OR
      (tgrelid = '"BetaRemoval"'::regclass AND tgname = 'BetaRemoval_retire_shares') OR
      (tgrelid = '"User"'::regclass AND tgname = 'User_retire_shares') OR
      (tgrelid = '"User"'::regclass AND tgname = 'User_guard_member_deletion') OR
      (tgrelid = '"Project"'::regclass AND tgname = 'Project_retire_shares')
    )) AND has_table_privilege('"PendingProjectInvite"', 'SELECT')
    AND has_table_privilege('"PendingProjectInvite"', 'INSERT')
    AND has_table_privilege('"PendingInviteRecipient"', 'SELECT')
    AND has_table_privilege('"PendingInviteRecipient"', 'INSERT')
    AND has_table_privilege('"ProjectComment"', 'SELECT')
    AND has_table_privilege('"ProjectComment"', 'INSERT')
    AND has_table_privilege('"ProjectComment"', 'UPDATE')
    AND has_table_privilege('"ProjectComment"', 'DELETE')
    AND has_table_privilege('"ProjectBuilderClaim"', 'SELECT')
    AND has_table_privilege('"ProjectBuilderClaim"', 'INSERT')
    AND has_table_privilege('"ProjectBuilderClaim"', 'UPDATE')
    AND has_table_privilege('"ProjectBuilderClaim"', 'DELETE')
    AND has_table_privilege('"ProjectAlternative"', 'SELECT')
    AND has_table_privilege('"ProjectAlternative"', 'INSERT')
    AND has_table_privilege('"ProjectAlternative"', 'UPDATE')
    AND has_table_privilege('"ProjectAlternative"', 'DELETE')
    AND has_column_privilege('"User"', 'aiDiscoveryBonusCredits', 'SELECT')
    AND has_column_privilege('"User"', 'aiDiscoveryBonusCredits', 'UPDATE')
    AND has_table_privilege('"AiCreditPurchase"', 'SELECT')
    AND has_table_privilege('"AiCreditPurchase"', 'INSERT')
    AND has_table_privilege('"AiCreditPurchase"', 'UPDATE')
    AND has_column_privilege('"PendingInviteRecipient"', 'userId', 'UPDATE')
    AND has_table_privilege('"PendingProjectInvite"', 'DELETE')
    AND has_any_column_privilege('"PendingProjectInvite"', 'UPDATE')
    AND has_any_column_privilege('"User"', 'UPDATE')
    AND has_any_column_privilege('"Project"', 'UPDATE')
    AND has_column_privilege('"ProjectInvite"', 'revokedAt', 'UPDATE')
    AND has_function_privilege('reqcore_lock_beta_removal(text)', 'EXECUTE')
    AND has_function_privilege('reqcore_claim_moderation_notices(uuid)', 'EXECUTE')
    AND has_column_privilege('"ModerationNotice"', 'reportId', 'INSERT')
    AND has_column_privilege('"ModerationNotice"', 'reportId', 'SELECT')
    AND has_column_privilege('"ModerationNotice"', 'availableAt', 'SELECT')
    AND has_column_privilege('"ModerationNotice"', 'availableAt', 'UPDATE')
    AND has_column_privilege('"ModerationNotice"', 'attempts', 'SELECT')
    AND has_column_privilege('"ModerationNotice"', 'attempts', 'UPDATE')
    AND has_column_privilege('"AbuseReport"', 'id', 'SELECT')
    AND has_column_privilege('"AbuseReport"', 'status', 'SELECT')
    AND has_column_privilege('"ModerationNotice"', 'acceptedAt', 'UPDATE')
    AND has_column_privilege('"ModerationNotice"', 'acceptedAt', 'SELECT')
    AND has_column_privilege('"ModerationNotice"', 'leaseId', 'UPDATE')
    AND has_column_privilege('"ModerationNotice"', 'leaseId', 'SELECT')
    AND has_function_privilege(
      'reqcore_check_write_rate_limit(text,text,integer,bigint,integer)', 'EXECUTE'
    ) AND current_setting('transaction_isolation') = 'read committed' AS ready
  `;
  if (schema?.ready !== true) throw new Error("Incomplete database schema");
}, 3000);

export async function GET() {
  const config = getConfig();
  const readiness = validateRuntimeReadiness(config);
  const database = await dbHealthProbe.check();

  const healthy = database === "ok" && readiness.ready;
  return NextResponse.json(
    {
      status: healthy ? "ok" : "degraded",
      database,
      timestamp: new Date().toISOString(),
    },
    {
      status: healthy ? 200 : 503,
      headers: {
        "Cache-Control": "private, no-store, max-age=0",
        ...buildPreviewRobotsHeaders(process.env),
      },
    },
  );
}
