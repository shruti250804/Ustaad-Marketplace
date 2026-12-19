ALTER TABLE "ProviderProfile" ADD COLUMN "identityStatus" TEXT NOT NULL DEFAULT 'NOT_SUBMITTED';
CREATE TABLE "ProviderIdentityReview" (
 "id" TEXT NOT NULL, "providerProfileId" TEXT NOT NULL, "documentType" TEXT NOT NULL,
 "status" TEXT NOT NULL DEFAULT 'PENDING', "documentCipher" TEXT, "selfieCipher" TEXT,
 "documentMime" TEXT NOT NULL, "selfieMime" TEXT NOT NULL,
 "consentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "expiresAt" TIMESTAMP(3) NOT NULL,
 "reviewedAt" TIMESTAMP(3), "reviewedBy" TEXT, "reason" TEXT,
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL,
 CONSTRAINT "ProviderIdentityReview_pkey" PRIMARY KEY ("id"));
CREATE UNIQUE INDEX "ProviderIdentityReview_providerProfileId_key" ON "ProviderIdentityReview"("providerProfileId");
CREATE INDEX "ProviderIdentityReview_status_expiresAt_idx" ON "ProviderIdentityReview"("status","expiresAt");
ALTER TABLE "ProviderIdentityReview" ADD CONSTRAINT "ProviderIdentityReview_providerProfileId_fkey" FOREIGN KEY ("providerProfileId") REFERENCES "ProviderProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Existing provider badges were optional and are not evidence of a photo match.
UPDATE "ProviderProfile" SET "approvedAt"=NULL;
DELETE FROM "ProviderBadge" WHERE "type"='IDENTITY_VERIFIED';
UPDATE "User" SET "status"='VERIFICATION_REQUIRED' WHERE "role"='PROVIDER' AND "status"='ACTIVE';
