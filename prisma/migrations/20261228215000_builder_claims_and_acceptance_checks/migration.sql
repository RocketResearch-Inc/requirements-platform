-- Optional requester-defined acceptance check commands (run locally/CI by builders)
-- and non-exclusive "Building Now" builder intent signals on OPEN/EVALUATING specs.
ALTER TABLE "Project" ADD COLUMN "acceptanceChecks" TEXT;

CREATE TABLE "ProjectBuilderClaim" (
    "userId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProjectBuilderClaim_pkey" PRIMARY KEY ("userId","projectId")
);

CREATE INDEX "ProjectBuilderClaim_projectId_updatedAt_idx" ON "ProjectBuilderClaim"("projectId", "updatedAt");

ALTER TABLE "ProjectBuilderClaim" ADD CONSTRAINT "ProjectBuilderClaim_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ProjectBuilderClaim" ADD CONSTRAINT "ProjectBuilderClaim_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;
