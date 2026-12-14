-- ثبت اقدام‌های استرداد رزرو هتل از پنل ادمین
CREATE TYPE "HotelRefundActionResult" AS ENUM ('STARTED', 'APPLIED', 'DUPLICATE', 'FAILED');

CREATE TABLE "HotelRefundAction" (
    "id" TEXT NOT NULL,
    "bookingId" TEXT NOT NULL,
    "adminId" TEXT NOT NULL,
    "adminUsername" TEXT NOT NULL,
    "mode" TEXT NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "plannedRefund" BIGINT NOT NULL,
    "refunded" BIGINT,
    "result" "HotelRefundActionResult" NOT NULL DEFAULT 'STARTED',
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "HotelRefundAction_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "HotelRefundAction_bookingId_fingerprint_key" ON "HotelRefundAction"("bookingId", "fingerprint");
CREATE INDEX "HotelRefundAction_bookingId_createdAt_idx" ON "HotelRefundAction"("bookingId", "createdAt");

ALTER TABLE "HotelRefundAction" ADD CONSTRAINT "HotelRefundAction_bookingId_fkey" FOREIGN KEY ("bookingId") REFERENCES "HotelBooking"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
