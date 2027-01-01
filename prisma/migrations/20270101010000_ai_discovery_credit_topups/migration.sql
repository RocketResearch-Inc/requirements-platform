-- Durable AI discovery bonus credit balance and idempotent Stripe top-up ledger.
ALTER TABLE "User"
  ADD COLUMN "aiDiscoveryBonusCredits" INTEGER NOT NULL DEFAULT 0,
  ADD CONSTRAINT "User_aiDiscoveryBonusCredits_nonnegative" CHECK ("aiDiscoveryBonusCredits" >= 0);

CREATE TYPE "AiCreditPurchaseStatus" AS ENUM ('GRANTED', 'PARTIALLY_REFUNDED', 'REFUNDED', 'DISPUTED');

CREATE TABLE "AiCreditPurchase" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "creditScope" TEXT NOT NULL DEFAULT 'DISCOVERY',
  "stripeCheckoutSessionId" TEXT NOT NULL,
  "stripePaymentIntentId" TEXT,
  "amountCents" INTEGER NOT NULL,
  "currency" TEXT NOT NULL,
  "creditsGranted" INTEGER NOT NULL,
  "creditsRefunded" INTEGER NOT NULL DEFAULT 0,
  "disputeClosed" BOOLEAN NOT NULL DEFAULT false,
  "creditsSpent" INTEGER NOT NULL DEFAULT 0,
  "creditsRevoked" INTEGER NOT NULL DEFAULT 0,
  "status" "AiCreditPurchaseStatus" NOT NULL DEFAULT 'GRANTED',
  "grantedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "AiCreditPurchase_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "AiCreditPurchase_amountCents_positive" CHECK ("amountCents" > 0),
  CONSTRAINT "AiCreditPurchase_creditsGranted_positive" CHECK ("creditsGranted" > 0),
  CONSTRAINT "AiCreditPurchase_refunded_bounds" CHECK ("creditsRefunded" >= 0 AND "creditsRefunded" <= "creditsRevoked"),
  CONSTRAINT "AiCreditPurchase_creditsSpent_bounds" CHECK ("creditsSpent" >= 0 AND "creditsSpent" <= "creditsGranted"),
  CONSTRAINT "AiCreditPurchase_creditsRevoked_bounds" CHECK ("creditsRevoked" >= 0 AND "creditsRevoked" <= "creditsGranted")
);

CREATE UNIQUE INDEX "AiCreditPurchase_stripeCheckoutSessionId_key" ON "AiCreditPurchase"("stripeCheckoutSessionId");
CREATE UNIQUE INDEX "AiCreditPurchase_stripePaymentIntentId_key" ON "AiCreditPurchase"("stripePaymentIntentId");
CREATE INDEX "AiCreditPurchase_userId_grantedAt_idx" ON "AiCreditPurchase"("userId", "grantedAt");
CREATE INDEX "AiCreditPurchase_status_grantedAt_idx" ON "AiCreditPurchase"("status", "grantedAt");

ALTER TABLE "AiCreditPurchase"
  ADD CONSTRAINT "AiCreditPurchase_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
