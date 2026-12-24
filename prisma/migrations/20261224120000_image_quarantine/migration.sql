-- Non-destructive image quarantine so admins can immediately hide reported images
-- while preserving the binary object and database record as moderation evidence.
ALTER TYPE "ModerationActionType" ADD VALUE IF NOT EXISTS 'HIDE_IMAGE';

ALTER TABLE "ProjectImage"
  ADD COLUMN IF NOT EXISTS "hiddenAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "hiddenById" TEXT,
  ADD COLUMN IF NOT EXISTS "hiddenReason" TEXT;
