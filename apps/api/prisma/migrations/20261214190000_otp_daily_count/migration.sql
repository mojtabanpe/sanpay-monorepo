-- CreateTable
CREATE TABLE "OtpDailyCount" (
    "nationalCode" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "day" TEXT NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OtpDailyCount_pkey" PRIMARY KEY ("nationalCode","phone","day")
);

-- CreateIndex
CREATE INDEX "OtpDailyCount_day_idx" ON "OtpDailyCount"("day");
