BEGIN;
ALTER TYPE "AbuseReportTargetType" ADD VALUE 'COMMENT';
ALTER TYPE "ModerationActionType" ADD VALUE 'RECORD_ACTION';

-- The report and its notice commit together. Never email historical records on upgrade.
CREATE TABLE "ModerationNotice" (
  "reportId" TEXT PRIMARY KEY REFERENCES "AbuseReport"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "attempts" INTEGER NOT NULL DEFAULT 0 CHECK ("attempts" >= 0),
  "availableAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "leaseId" UUID,
  "acceptedAt" TIMESTAMPTZ(3)
);
CREATE INDEX "ModerationNotice_acceptedAt_availableAt_idx" ON "ModerationNotice" ("acceptedAt", "availableAt");
CREATE INDEX "ModerationNotice_leaseId_idx" ON "ModerationNotice" ("leaseId");

CREATE FUNCTION reqcore_queue_moderation_notice() RETURNS TRIGGER
LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
BEGIN
  INSERT INTO "ModerationNotice" ("reportId") VALUES (NEW.id);
  RETURN NEW;
END;
$$;

CREATE TRIGGER "AbuseReport_queue_notice" AFTER INSERT ON "AbuseReport"
FOR EACH ROW WHEN (NEW.status = 'OPEN') EXECUTE FUNCTION reqcore_queue_moderation_notice();

-- A single statement claims a bounded digest. A crashed sender releases its
-- claim by time. Retry intervals rise from five minutes to a maximum of one hour.
CREATE FUNCTION reqcore_claim_moderation_notices(p_lease UUID) RETURNS INTEGER
LANGUAGE sql VOLATILE STRICT SET search_path FROM CURRENT AS $$
  WITH due AS (
    SELECT n."reportId" FROM "ModerationNotice" n
    INNER JOIN "AbuseReport" r ON r.id = n."reportId"
    WHERE n."acceptedAt" IS NULL AND n."availableAt" <= now() AND r.status = 'OPEN'
    ORDER BY n."availableAt", n."reportId"
    LIMIT 100 FOR UPDATE OF n SKIP LOCKED
  ), claimed AS (
    UPDATE "ModerationNotice" n
    SET "leaseId" = p_lease, attempts = attempts + 1,
      "availableAt" = now() + interval '5 minutes' * LEAST(12, 1 << LEAST(n.attempts, 4))
    FROM due WHERE n."reportId" = due."reportId"
    RETURNING 1
  )
  SELECT count(*)::integer FROM claimed;
$$;
COMMIT;
