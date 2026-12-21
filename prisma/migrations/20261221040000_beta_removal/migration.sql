BEGIN;

CREATE TABLE "BetaRemoval" (
    "userId" TEXT NOT NULL,
    "requestedAt" TIMESTAMPTZ(3) NOT NULL,
    "revokedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "BetaRemoval_pkey" PRIMARY KEY ("userId"),
    CONSTRAINT "BetaRemoval_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id")
        ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE VIEW "BetaRemovalDeletionDue" AS
SELECT "userId", "requestedAt", "revokedAt",
       "requestedAt" + INTERVAL '720 hours' AS "deleteDueAt"
FROM "BetaRemoval";

CREATE FUNCTION reqcore_lock_beta_removal(p_user_id TEXT)
RETURNS VOID
LANGUAGE plpgsql VOLATILE
SET search_path FROM CURRENT
AS $$
BEGIN
    -- Queries after a lock wait must see the previous holder's committed changes.
    IF current_setting('transaction_isolation') <> 'read committed' THEN
        RAISE EXCEPTION 'Beta session transitions require read committed isolation';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtext('reqcore.beta-removal.v1'), hashtext(p_user_id));
END;
$$;

CREATE FUNCTION reqcore_revoke_beta_sessions()
RETURNS TRIGGER
LANGUAGE plpgsql VOLATILE
SET search_path FROM CURRENT
AS $$
BEGIN
    PERFORM reqcore_lock_beta_removal(NEW."userId");
    DELETE FROM "Session" WHERE "userId" = NEW."userId";
    RETURN NEW;
END;
$$;

CREATE TRIGGER "BetaRemoval_revoke_sessions"
BEFORE INSERT ON "BetaRemoval"
FOR EACH ROW EXECUTE FUNCTION reqcore_revoke_beta_sessions();

CREATE FUNCTION reqcore_block_removed_beta_sessions()
RETURNS TRIGGER
LANGUAGE plpgsql VOLATILE
SET search_path FROM CURRENT
AS $$
BEGIN
    PERFORM reqcore_lock_beta_removal(NEW."userId");
    IF EXISTS (SELECT 1 FROM "BetaRemoval" WHERE "userId" = NEW."userId") THEN
        RAISE EXCEPTION 'Session unavailable' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER "Session_block_removed_beta_user_insert"
BEFORE INSERT ON "Session"
FOR EACH ROW EXECUTE FUNCTION reqcore_block_removed_beta_sessions();

CREATE TRIGGER "Session_block_removed_beta_user_reassignment"
BEFORE UPDATE OF "userId" ON "Session"
FOR EACH ROW WHEN (OLD."userId" IS DISTINCT FROM NEW."userId")
EXECUTE FUNCTION reqcore_block_removed_beta_sessions();

COMMIT;
