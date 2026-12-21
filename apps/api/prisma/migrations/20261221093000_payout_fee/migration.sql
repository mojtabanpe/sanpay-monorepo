ALTER TABLE "GatewayRefund"
  ADD COLUMN "bankFee" BIGINT NOT NULL DEFAULT 0 CHECK ("bankFee" >= 0),
  ADD COLUMN "payoutId" TEXT;
