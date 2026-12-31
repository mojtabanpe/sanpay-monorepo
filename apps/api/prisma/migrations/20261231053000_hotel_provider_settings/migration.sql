BEGIN;

-- CreateEnum
CREATE TYPE "HotelProviderName" AS ENUM ('HOTELYAR', 'EGHAMAT24');

-- CreateTable
CREATE TABLE "HotelProviderSetting" (
    "id" TEXT NOT NULL DEFAULT 'default',
    "hotelyarEnabled" BOOLEAN NOT NULL DEFAULT false,
    "eghamat24Enabled" BOOLEAN NOT NULL DEFAULT true,
    "defaultProvider" "HotelProviderName" NOT NULL DEFAULT 'EGHAMAT24',
    "cityProviders" JSONB NOT NULL DEFAULT '{}'::jsonb,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HotelProviderSetting_pkey" PRIMARY KEY ("id")
);

-- At least one provider must stay enabled, and the default provider must be an enabled one.
ALTER TABLE "HotelProviderSetting"
    ADD CONSTRAINT "at_least_one_enabled" CHECK ("hotelyarEnabled" OR "eghamat24Enabled"),
    ADD CONSTRAINT "default_provider_enabled" CHECK (
        ("defaultProvider" = 'HOTELYAR' AND "hotelyarEnabled")
        OR ("defaultProvider" = 'EGHAMAT24' AND "eghamat24Enabled")
    );

-- Audit trail for provider settings: written by capture_admin_write while an
-- admin request scope is active (AdminAuditInterceptor on PUT/PATCH).
CREATE TRIGGER admin_write AFTER INSERT OR UPDATE OR DELETE ON "HotelProviderSetting" FOR EACH ROW EXECUTE FUNCTION capture_admin_write('تنظیمات مسیریابی');

-- Extend the snapshot whitelist with the provider-settings business fields.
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
    'period','workDate','paidAt',
    'hotelyarEnabled','eghamat24Enabled','defaultProvider','cityProviders')
$$;
COMMIT;
