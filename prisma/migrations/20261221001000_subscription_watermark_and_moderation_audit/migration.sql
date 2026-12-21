-- CreateEnum
CREATE TYPE "ModerationActionType" AS ENUM ('DISMISS_REPORT');

-- AlterTable: durable transactional Stripe subscription event watermark (interim ordering safeguard)
ALTER TABLE "Subscription"
ADD COLUMN "lastStripeEventCreatedAt" TIMESTAMP(3),
ADD COLUMN "lastStripeEventId" TEXT;

-- CreateTable: append-only admin moderation audit log
CREATE TABLE "ModerationAuditLog" (
    "id" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "reportId" TEXT,
    "action" "ModerationActionType" NOT NULL,
    "targetType" "AbuseReportTargetType" NOT NULL,
    "targetId" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ModerationAuditLog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ModerationAuditLog_createdAt_idx" ON "ModerationAuditLog"("createdAt");

-- CreateIndex
CREATE INDEX "ModerationAuditLog_actorId_createdAt_idx" ON "ModerationAuditLog"("actorId", "createdAt");

-- CreateIndex
CREATE INDEX "ModerationAuditLog_reportId_idx" ON "ModerationAuditLog"("reportId");

-- AddForeignKey
ALTER TABLE "ModerationAuditLog" ADD CONSTRAINT "ModerationAuditLog_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ModerationAuditLog" ADD CONSTRAINT "ModerationAuditLog_reportId_fkey" FOREIGN KEY ("reportId") REFERENCES "AbuseReport"("id") ON DELETE SET NULL ON UPDATE CASCADE;
