ALTER TABLE "FlightBooking" ADD COLUMN "cancelRequestedAt" TIMESTAMP(3), ADD COLUMN "cancelNote" TEXT;
ALTER TABLE "HotelCancelRequest" ADD COLUMN "providerPhase" TEXT, ADD COLUMN "penalty" BIGINT;
