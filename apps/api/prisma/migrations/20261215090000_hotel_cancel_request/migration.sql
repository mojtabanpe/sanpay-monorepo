-- CreateEnum
CREATE TYPE "HotelCancelRequestStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

-- AlterEnum
ALTER TYPE "BookingStatus" ADD VALUE 'CANCEL_REQUESTED';

-- CreateTable
CREATE TABLE "HotelCancelRequest" (
    "id" TEXT NOT NULL,
    "bookingId" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "status" "HotelCancelRequestStatus" NOT NULL DEFAULT 'PENDING',
    "refundAmount" BIGINT,
    "note" TEXT,
    "decidedById" TEXT,
    "decidedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HotelCancelRequest_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "HotelCancelRequest_status_createdAt_idx" ON "HotelCancelRequest"("status", "createdAt");

-- CreateIndex
CREATE INDEX "HotelCancelRequest_bookingId_createdAt_idx" ON "HotelCancelRequest"("bookingId", "createdAt");

-- CreateIndex
CREATE INDEX "HotelCancelRequest_employeeId_idx" ON "HotelCancelRequest"("employeeId");

-- AddForeignKey
ALTER TABLE "HotelCancelRequest" ADD CONSTRAINT "HotelCancelRequest_bookingId_fkey" FOREIGN KEY ("bookingId") REFERENCES "HotelBooking"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HotelCancelRequest" ADD CONSTRAINT "HotelCancelRequest_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

