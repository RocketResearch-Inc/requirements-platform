BEGIN;
CREATE TABLE "PendingProjectInvite" (
  "id" TEXT PRIMARY KEY,
  "projectId" TEXT NOT NULL REFERENCES "Project"(id) ON DELETE CASCADE ON UPDATE CASCADE,
  "createdById" TEXT NOT NULL REFERENCES "User"(id) ON DELETE CASCADE ON UPDATE CASCADE,
  "addressTag" TEXT NOT NULL,
  "codeHash" TEXT NOT NULL UNIQUE,
  "accessDays" INTEGER NOT NULL CHECK ("accessDays" BETWEEN 1 AND 365),
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "claimUntil" TIMESTAMPTZ(3) NOT NULL,
  CHECK ("claimUntil" > "createdAt" AND "claimUntil" <= "createdAt" + interval '72 hours'),
  UNIQUE ("projectId", "addressTag")
);
CREATE INDEX "PendingProjectInvite_claimUntil_idx" ON "PendingProjectInvite" ("claimUntil");
CREATE INDEX "PendingProjectInvite_createdById_idx" ON "PendingProjectInvite" ("createdById");

-- The existing recipient FK uses SET NULL. Retire and redact a formerly
-- bound invitation in the same statement, including outside self-enrollment.
CREATE FUNCTION reqcore_retire_detached_invite() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW."revokedAt" := coalesce(NEW."revokedAt", clock_timestamp() AT TIME ZONE 'UTC');
  NEW.email := NULL;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "ProjectInvite_retire_detached"
BEFORE UPDATE OF "invitedUserId" ON "ProjectInvite"
FOR EACH ROW WHEN (OLD."invitedUserId" IS NOT NULL AND NEW."invitedUserId" IS NULL)
EXECUTE FUNCTION reqcore_retire_detached_invite();

-- Suspension, changes of address and changes in ownership invalidate grants.
CREATE FUNCTION reqcore_retire_beta_shares() RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
DECLARE affected TEXT;
BEGIN
  IF TG_TABLE_NAME = 'Project' THEN
    DELETE FROM "PendingProjectInvite" WHERE "projectId" = NEW.id;
    UPDATE "ProjectInvite" SET "revokedAt" = clock_timestamp() AT TIME ZONE 'UTC'
      WHERE "projectId" = NEW.id AND "revokedAt" IS NULL;
  ELSE
    IF TG_TABLE_NAME = 'User' THEN affected := NEW.id;
    ELSE affected := NEW."userId"; END IF;
    DELETE FROM "PendingProjectInvite" WHERE "createdById" = affected;
    UPDATE "ProjectInvite" SET "revokedAt" = clock_timestamp() AT TIME ZONE 'UTC'
      WHERE ("invitedUserId" = affected OR "createdById" = affected) AND "revokedAt" IS NULL;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "BetaRemoval_retire_shares" AFTER INSERT ON "BetaRemoval"
FOR EACH ROW EXECUTE FUNCTION reqcore_retire_beta_shares();
CREATE TRIGGER "User_retire_shares" AFTER UPDATE OF email ON "User"
FOR EACH ROW WHEN (OLD.email IS DISTINCT FROM NEW.email)
EXECUTE FUNCTION reqcore_retire_beta_shares();
CREATE TRIGGER "Project_retire_shares" AFTER UPDATE OF "authorId" ON "Project"
FOR EACH ROW WHEN (OLD."authorId" IS DISTINCT FROM NEW."authorId")
EXECUTE FUNCTION reqcore_retire_beta_shares();
-- Apply retirement to existing removal records too.
UPDATE "ProjectInvite" i SET "revokedAt" = clock_timestamp() AT TIME ZONE 'UTC'
WHERE i."revokedAt" IS NULL AND EXISTS (
  SELECT 1 FROM "BetaRemoval" r WHERE r."userId" IN (i."createdById",i."invitedUserId")
);
-- Prevent a bare account cascade from silently losing moderation evidence,
-- breaking accepted projects or leaving stale aggregate vote counts.
CREATE FUNCTION reqcore_guard_member_deletion() RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM "ModerationAuditLog" WHERE "actorId"=OLD.id)
    OR EXISTS (SELECT 1 FROM "ProjectVote" WHERE "userId"=OLD.id)
    OR EXISTS (SELECT 1 FROM "Project" WHERE "authorId"=OLD.id)
    OR EXISTS (SELECT 1 FROM "Solution" WHERE "authorId"=OLD.id)
    OR EXISTS (SELECT 1 FROM "AbuseReport" WHERE "reporterId"=OLD.id)
    OR EXISTS (SELECT 1 FROM "ServicePledge" WHERE "donorId"=OLD.id)
    OR EXISTS (SELECT 1 FROM "ProjectImage" WHERE "uploadedById"=OLD.id)
    OR EXISTS (SELECT 1 FROM "SolutionComment" WHERE "authorId"=OLD.id)
    OR EXISTS (SELECT 1 FROM "Subscription" WHERE "userId"=OLD.id)
    OR EXISTS (SELECT 1 FROM "Payout" WHERE "recipientId"=OLD.id)
  THEN
    RAISE EXCEPTION 'Account dependencies require reviewed disposition' USING ERRCODE = '23503';
  END IF;
  RETURN OLD;
END;
$$;
CREATE TRIGGER "User_guard_member_deletion" BEFORE DELETE ON "User"
FOR EACH ROW EXECUTE FUNCTION reqcore_guard_member_deletion();
COMMIT;
