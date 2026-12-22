BEGIN;
-- Missing row means awaiting first registration. A row with a NULL user is
-- permanently retired. Keep it until the pending code expires or is removed.
CREATE TABLE "PendingInviteRecipient" (
  "inviteId" TEXT PRIMARY KEY REFERENCES "PendingProjectInvite"(id) ON DELETE CASCADE ON UPDATE CASCADE,
  "userId" TEXT REFERENCES "User"(id) ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE INDEX "PendingInviteRecipient_userId_idx" ON "PendingInviteRecipient" ("userId");
CREATE INDEX "PendingProjectInvite_addressTag_idx" ON "PendingProjectInvite" ("addressTag");
-- There is no reliable account history for already-issued codes. Require reissue.
INSERT INTO "PendingInviteRecipient" ("inviteId") SELECT id FROM "PendingProjectInvite";
CREATE FUNCTION reqcore_retire_recipient() RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
BEGIN
  IF TG_TABLE_NAME = 'User' THEN
    IF current_setting('transaction_isolation') <> 'read committed' THEN
      RAISE EXCEPTION 'Identity changes require read committed isolation' USING ERRCODE = '25000';
    END IF;
    -- An UPDATE already holds the user row. Abort rather than wait in
    -- reverse order for a concurrent sign-in, removal or claim transaction.
    IF NOT pg_try_advisory_xact_lock(hashtext('reqcore.beta-removal.v1'), hashtext(OLD.id)) THEN
      RAISE EXCEPTION 'Identity transition busy' USING ERRCODE = '40001';
    END IF;
    NEW."emailVerified" := NULL;
    DELETE FROM "Session" WHERE "userId"=OLD.id;
    DELETE FROM "BetaEnrollment" WHERE "userId"=OLD.id;
    UPDATE "PendingInviteRecipient" SET "userId"=NULL WHERE "userId"=OLD.id;
  ELSE
    UPDATE "PendingInviteRecipient" SET "userId"=NULL WHERE "userId"=NEW."userId";
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "User_reset_email_identity" BEFORE UPDATE OF email ON "User"
FOR EACH ROW WHEN (OLD.email IS DISTINCT FROM NEW.email)
EXECUTE FUNCTION reqcore_retire_recipient();
CREATE TRIGGER "BetaRemoval_retire_recipient" AFTER INSERT ON "BetaRemoval"
FOR EACH ROW EXECUTE FUNCTION reqcore_retire_recipient();
COMMIT;
