BEGIN;
-- CreateEnum
CREATE TYPE "SiteCostPeriod" AS ENUM ('WARRANTY', 'SUPPORT');

-- CreateEnum
CREATE TYPE "SiteCostPaymentStatus" AS ENUM ('UNPAID', 'PAID');

-- CreateTable
CREATE TABLE "SiteCost" (
    "id" TEXT NOT NULL DEFAULT gen_random_uuid(),
    "title" TEXT NOT NULL,
    "description" TEXT,
    "period" "SiteCostPeriod" NOT NULL DEFAULT 'WARRANTY',
    "amount" BIGINT NOT NULL,
    "workDate" TIMESTAMP(3) NOT NULL,
    "status" "SiteCostPaymentStatus" NOT NULL DEFAULT 'UNPAID',
    "paidAt" TIMESTAMP(3),
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SiteCost_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "SiteCost_period_status_idx" ON "SiteCost"("period", "status");

-- CreateIndex
CREATE INDEX "SiteCost_workDate_idx" ON "SiteCost"("workDate");

-- Audit trail for site costs: free text (description, note) is never serialized.
CREATE TRIGGER admin_write AFTER INSERT OR UPDATE OR DELETE ON "SiteCost" FOR EACH ROW EXECUTE FUNCTION capture_admin_write('هزینه سایت');

-- Extend the snapshot whitelist with the site-cost business fields.
CREATE OR REPLACE FUNCTION audit_snapshot(doc jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE STRICT AS $$
  SELECT COALESCE(jsonb_object_agg(key, value), '{}'::jsonb)
    || CASE WHEN doc ? 'name' THEN jsonb_build_object('name',audit_title(doc->>'name'))
            WHEN doc ? 'title' THEN jsonb_build_object('name',audit_title(doc->>'title'))
            WHEN doc ? 'firstName' THEN jsonb_build_object('name',audit_title(concat_ws(' ',doc->>'firstName',doc->>'lastName')),
              'hasAvatar',doc->>'avatarFile' IS NOT NULL)
            ELSE '{}'::jsonb END
    || CASE WHEN doc->>'action' IN ('PAYMENT_VERIFIED','PAYMENT_FAILED','REFUND_SUCCEEDED','REFUND_FAILED')
            THEN jsonb_build_object('action',doc->>'action') ELSE '{}'::jsonb END
  FROM jsonb_each(doc)
  WHERE key IN ('isActive','role','permissions','organizationalRank','companyId',
    'definitionId','storeId','employeeId','allocationId','intentId','paymentId',
    'gatewayPaymentId','gatewayRefundId','bookingId','batchId','settlementItemId',
    'deletedAt','expiresAt','kind','defaultCap','cap','spent','amount','type',
    'status','fromStatus','result','refundAmount','refundedAmount',
    'refunded','plannedRefund','bankFee','penalty','cancellationFee','settledAt',
    'itemCount','totalAmount','refundReviewRequired','purpose','gatewayAmount',
    'period','workDate','paidAt')
$$;
COMMIT;
