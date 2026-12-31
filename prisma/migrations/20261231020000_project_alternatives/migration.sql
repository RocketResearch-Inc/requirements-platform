-- Persisted Existing Solution Alternatives & requirement-level evidence assessments
-- attached to public or private projects (scoped by project authorization).
CREATE TABLE "ProjectAlternative" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "authorId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "nameNormalized" TEXT NOT NULL,
    "url" TEXT,
    "pricing" TEXT,
    "summary" TEXT,
    "assessmentsJson" TEXT NOT NULL DEFAULT '[]',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProjectAlternative_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ProjectAlternative_projectId_nameNormalized_key" ON "ProjectAlternative"("projectId", "nameNormalized");
CREATE INDEX "ProjectAlternative_projectId_updatedAt_idx" ON "ProjectAlternative"("projectId", "updatedAt");
CREATE INDEX "ProjectAlternative_authorId_idx" ON "ProjectAlternative"("authorId");

ALTER TABLE "ProjectAlternative" ADD CONSTRAINT "ProjectAlternative_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ProjectAlternative" ADD CONSTRAINT "ProjectAlternative_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
