CREATE TABLE IF NOT EXISTS "MonthlyBilling" (
  "userId" TEXT PRIMARY KEY,
  "subscriptionId" TEXT NOT NULL UNIQUE,
  "providerPlanId" TEXT NOT NULL,
  "planId" TEXT NOT NULL,
  "amount" INTEGER NOT NULL CHECK ("amount" > 0),
  "state" TEXT NOT NULL,
  "paidUntil" TIMESTAMP(3),
  "checkoutUntil" TIMESTAMP(3) NOT NULL,
  "studentNote" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL
);
