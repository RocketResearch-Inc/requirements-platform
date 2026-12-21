-- CreateEnum
CREATE TYPE "ServicePledgeStatus" AS ENUM ('PLEDGED', 'DELEGATED_DIRECTLY', 'WITHDRAWN', 'EXPIRED');

-- CreateTable
CREATE TABLE "ProjectStar" (
    "userId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProjectStar_pkey" PRIMARY KEY ("userId","projectId")
);

-- CreateTable
CREATE TABLE "ServicePledge" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "donorId" TEXT NOT NULL,
    "serviceName" TEXT NOT NULL,
    "scopeSummary" TEXT NOT NULL,
    "quotaLabel" TEXT NOT NULL,
    "delegationNotes" TEXT,
    "status" "ServicePledgeStatus" NOT NULL DEFAULT 'PLEDGED',
    "expiresAt" TIMESTAMP(3),
    "delegatedAt" TIMESTAMP(3),
    "withdrawnAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ServicePledge_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ProjectStar_projectId_idx" ON "ProjectStar"("projectId");

-- CreateIndex
CREATE INDEX "ProjectStar_userId_createdAt_idx" ON "ProjectStar"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "ServicePledge_projectId_status_idx" ON "ServicePledge"("projectId", "status");

-- CreateIndex
CREATE INDEX "ServicePledge_donorId_createdAt_idx" ON "ServicePledge"("donorId", "createdAt");

-- AddForeignKey
ALTER TABLE "ProjectStar" ADD CONSTRAINT "ProjectStar_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProjectStar" ADD CONSTRAINT "ProjectStar_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ServicePledge" ADD CONSTRAINT "ServicePledge_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ServicePledge" ADD CONSTRAINT "ServicePledge_donorId_fkey" FOREIGN KEY ("donorId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
