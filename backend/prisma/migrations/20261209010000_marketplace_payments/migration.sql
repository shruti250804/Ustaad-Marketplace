CREATE TABLE "BookingPayment" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "bookingId" TEXT NOT NULL UNIQUE REFERENCES "Booking"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "amountPaise" INTEGER NOT NULL CHECK ("amountPaise" > 0),
  "currency" TEXT NOT NULL DEFAULT 'INR',
  "mode" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "gatewayOrderId" TEXT UNIQUE,
  "gatewayPaymentId" TEXT UNIQUE,
  "refundedPaise" INTEGER NOT NULL DEFAULT 0 CHECK ("refundedPaise" >= 0 AND "refundedPaise" <= "amountPaise"),
  "paidAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE TABLE "SavedProvider" (
  "customerId" TEXT NOT NULL REFERENCES "CustomerProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "providerId" TEXT NOT NULL REFERENCES "ProviderProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY ("customerId", "providerId")
);
