ALTER TABLE "PhoneVerification" ADD COLUMN "purpose" TEXT NOT NULL DEFAULT 'LEGACY';
ALTER TABLE "CustomerProfile" ADD COLUMN "identityStatus" TEXT NOT NULL DEFAULT 'NOT_SUBMITTED';
CREATE TABLE "CustomerIdentityReview" (
 "id" TEXT NOT NULL, "customerProfileId" TEXT NOT NULL, "documentType" TEXT NOT NULL,
 "status" TEXT NOT NULL DEFAULT 'PENDING', "documentCipher" TEXT, "selfieCipher" TEXT,
 "documentMime" TEXT NOT NULL, "selfieMime" TEXT NOT NULL,
 "consentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "expiresAt" TIMESTAMP(3) NOT NULL,
 "reviewedAt" TIMESTAMP(3), "reviewedBy" TEXT, "reason" TEXT,
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL,
 CONSTRAINT "CustomerIdentityReview_pkey" PRIMARY KEY ("id"));
CREATE UNIQUE INDEX "CustomerIdentityReview_customerProfileId_key" ON "CustomerIdentityReview"("customerProfileId");
CREATE INDEX "CustomerIdentityReview_status_expiresAt_idx" ON "CustomerIdentityReview"("status","expiresAt");
ALTER TABLE "CustomerIdentityReview" ADD CONSTRAINT "CustomerIdentityReview_customerProfileId_fkey" FOREIGN KEY ("customerProfileId") REFERENCES "CustomerProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE;
