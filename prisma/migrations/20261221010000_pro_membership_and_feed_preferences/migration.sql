-- AlterEnum: add PRO account tier alongside FREE and OFFICIAL
ALTER TYPE "AccountTier" ADD VALUE IF NOT EXISTS 'PRO';

-- CreateEnum: distinguish PRO supporter utility subscriptions from OFFICIAL reward-sponsor subscriptions
CREATE TYPE "SubscriptionPlan" AS ENUM ('PRO', 'OFFICIAL');

-- AlterTable: User preferences (per-user dismissible feed instructions, Pro badge visibility, pinned public accepted solution)
ALTER TABLE "User"
ADD COLUMN "feedInstructionsDismissedAt" TIMESTAMP(3),
ADD COLUMN "showProBadge" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN "pinnedSolutionId" TEXT;

-- AlterTable: Subscription plan discriminator (defaults existing rows to OFFICIAL)
ALTER TABLE "Subscription"
ADD COLUMN "plan" "SubscriptionPlan" NOT NULL DEFAULT 'OFFICIAL';

-- AlterTable: Project bounded sponsored/featured placement window (strictly separate from organic votes)
ALTER TABLE "Project"
ADD COLUMN "featuredUntil" TIMESTAMP(3);

-- CreateTable: Pro Membership saved multi-tag/query feed filters
CREATE TABLE "SavedFilter" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "query" TEXT,
    "tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "sort" TEXT NOT NULL DEFAULT 'trending',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SavedFilter_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Subscription_userId_plan_status_idx" ON "Subscription"("userId", "plan", "status");

-- CreateIndex
CREATE INDEX "Project_visibility_featuredUntil_idx" ON "Project"("visibility", "featuredUntil");

-- CreateIndex
CREATE INDEX "SavedFilter_userId_createdAt_idx" ON "SavedFilter"("userId", "createdAt");

-- AddForeignKey
ALTER TABLE "SavedFilter" ADD CONSTRAINT "SavedFilter_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
