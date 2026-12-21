ALTER TABLE "GatewayPayment" ADD COLUMN "bankFee" BIGINT NOT NULL DEFAULT 0 CHECK ("bankFee" >= 0);
