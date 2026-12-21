-- Leave existing subscriptions untouched. New records must name their plan.
ALTER TABLE "Subscription" ALTER COLUMN "plan" DROP DEFAULT;
