-- Flight cancellation flow: provider phase, penalty quote and decision time.
ALTER TABLE "FlightBooking"
  ADD COLUMN "cancelPhase" TEXT,
  ADD COLUMN "cancelFee" BIGINT,
  ADD COLUMN "cancelDecidedAt" TIMESTAMP(3);
