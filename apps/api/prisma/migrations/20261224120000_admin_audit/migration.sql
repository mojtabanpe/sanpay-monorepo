BEGIN;
-- CreateTable
CREATE TABLE "AdminAuditLog" (
    "id" TEXT NOT NULL DEFAULT gen_random_uuid(),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actorAdminId" TEXT NOT NULL,
    "actorName" TEXT NOT NULL,
    "actorRole" TEXT NOT NULL,
    "operation" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "entityLabel" TEXT NOT NULL,
    "before" JSONB,
    "after" JSONB,
    "ip" TEXT,
    "userAgent" TEXT,
    "requestId" TEXT NOT NULL,

    CONSTRAINT "AdminAuditLog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AdminAuditLog_createdAt_id_idx" ON "AdminAuditLog"("createdAt", "id");

-- CreateIndex
CREATE INDEX "AdminAuditLog_actorAdminId_createdAt_idx" ON "AdminAuditLog"("actorAdminId", "createdAt");

-- CreateIndex
CREATE INDEX "AdminAuditLog_entityType_entityId_idx" ON "AdminAuditLog"("entityType", "entityId");

-- CreateIndex
CREATE INDEX "AdminAuditLog_requestId_idx" ON "AdminAuditLog"("requestId");

ALTER TABLE "AdminAuditLog" ADD CHECK ("operation" IN ('CREATE','UPDATE','DELETE'));

CREATE FUNCTION deny_audit_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Audit history is append-only';
END $$;
CREATE TRIGGER immutable_audit BEFORE UPDATE OR DELETE OR TRUNCATE ON "AdminAuditLog"
FOR EACH STATEMENT EXECUTE FUNCTION deny_audit_change();

-- Include only known business fields. Never serialize free text, credentials,
-- contact details, account numbers, payloads, headers or provider responses.
CREATE FUNCTION audit_title(title text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN title ~ '^[آ-ی‌ a-zA-Z0-9۰-۹]{1,80}$'
      AND regexp_replace(title,'[ ]','','g') !~ '[0-9۰-۹٠-٩]{4}'
      AND regexp_replace(title,'[ ‌]','','g') !~* '(هتل‌?یار|اقامت۲۴|اقامت24|تومان|hotelyar|eghamat24|toman)'
      AND title !~* '(token|password|bearer|otp|[a-z0-9]{20,})' THEN title ELSE 'محفوظ' END
$$;

CREATE FUNCTION audit_snapshot(doc jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE STRICT AS $$
  SELECT COALESCE(jsonb_object_agg(key, value), '{}'::jsonb)
    || CASE WHEN doc ? 'name' THEN jsonb_build_object('name',audit_title(doc->>'name'))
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
    'itemCount','totalAmount','refundReviewRequired','purpose','gatewayAmount')
$$;

CREATE FUNCTION capture_admin_write() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  ctx jsonb := nullif(current_setting('sanpay.audit', true), '')::jsonb;
  prev jsonb;
  curr jsonb;
  doc jsonb;
  verb text;
  label text;
  changes jsonb := '{}'::jsonb;
BEGIN
  IF ctx IS NULL THEN RETURN NULL; END IF;
  prev := to_jsonb(OLD);
  curr := to_jsonb(NEW);
  doc := coalesce(curr,prev);
  verb := CASE WHEN TG_OP='INSERT' THEN 'CREATE'
    WHEN TG_OP='DELETE' OR (prev->>'deletedAt' IS NULL AND curr->>'deletedAt' IS NOT NULL)
    THEN 'DELETE' ELSE 'UPDATE' END;
  label := coalesce(doc->>'name',nullif(concat_ws(' ',doc->>'firstName',doc->>'lastName'),''));
  -- Indicate edits to private fields without retaining their values.
  IF TG_OP='UPDATE' THEN
    SELECT coalesce(jsonb_object_agg(category,true),'{}'::jsonb) INTO changes
    FROM (VALUES
      ('contactChanged','phone'),('contactChanged','address'),('contactChanged','city'),
      ('contactChanged','latitude'),('contactChanged','longitude'),
      ('identityChanged','nationalCode'),('identityChanged','birthDate'),
      ('identityChanged','personnelCode'),('identityChanged','username'),
      ('bankChanged','settlementIban'),('bankChanged','settlementOwnerName'),
      ('imageChanged','logoUrl'),('imageChanged','avatarFile'),('imageChanged','imageUrl'),
      ('imageChanged','icon'),('descriptionChanged','description'),('categoryChanged','category')
    ) fields(category,field) WHERE prev->field IS DISTINCT FROM curr->field;
  END IF;
  INSERT INTO "AdminAuditLog" ("actorAdminId","actorName","actorRole","operation","action",
    "entityType","entityId","entityLabel","before","after",ip,"userAgent","requestId")
  VALUES (ctx->>'actorAdminId',audit_title(ctx->>'actorName'),ctx->>'actorRole',verb,ctx->>'action',
    TG_TABLE_NAME,coalesce(doc->>'id',doc->>'definitionId'||':'||(doc->>'storeId')),
    CASE WHEN label IS NULL THEN TG_ARGV[0] ELSE audit_title(label) END,
    audit_snapshot(prev),audit_snapshot(curr) || changes,ctx->>'ip',ctx->>'userAgent',ctx->>'requestId');
  RETURN NULL;
END $$;
CREATE TRIGGER admin_write AFTER INSERT OR UPDATE OR DELETE ON "Admin" FOR EACH ROW EXECUTE FUNCTION capture_admin_write('مدیر');
CREATE TRIGGER admin_write AFTER INSERT OR UPDATE OR DELETE ON "Company" FOR EACH ROW EXECUTE FUNCTION capture_admin_write('شرکت');
CREATE TRIGGER admin_write AFTER INSERT OR UPDATE OR DELETE ON "Employee" FOR EACH ROW EXECUTE FUNCTION capture_admin_write('کارمند');
CREATE TRIGGER admin_write AFTER INSERT OR UPDATE OR DELETE ON "WalletDefinition" FOR EACH ROW EXECUTE FUNCTION capture_admin_write('کیف پول');
CREATE TRIGGER admin_write AFTER INSERT OR UPDATE OR DELETE ON "WalletAllocation" FOR EACH ROW EXECUTE FUNCTION capture_admin_write('تخصیص');
CREATE TRIGGER admin_write AFTER INSERT OR UPDATE OR DELETE ON "WalletDefinitionStore" FOR EACH ROW EXECUTE FUNCTION capture_admin_write('اتصال فروشگاه');
CREATE TRIGGER admin_write AFTER INSERT OR UPDATE OR DELETE ON "Store" FOR EACH ROW EXECUTE FUNCTION capture_admin_write('فروشگاه');
CREATE TRIGGER admin_write AFTER INSERT OR UPDATE OR DELETE ON "Transaction" FOR EACH ROW EXECUTE FUNCTION capture_admin_write('تراکنش');
CREATE TRIGGER admin_write AFTER INSERT OR UPDATE OR DELETE ON "Payment" FOR EACH ROW EXECUTE FUNCTION capture_admin_write('پرداخت');
CREATE TRIGGER admin_write AFTER INSERT OR UPDATE OR DELETE ON "PaymentIntent" FOR EACH ROW EXECUTE FUNCTION capture_admin_write('درخواست پرداخت');
CREATE TRIGGER admin_write AFTER INSERT OR UPDATE OR DELETE ON "MerchantPaymentIntent" FOR EACH ROW EXECUTE FUNCTION capture_admin_write('درخواست خرید');
CREATE TRIGGER admin_write AFTER INSERT OR UPDATE OR DELETE ON "GatewayPayment" FOR EACH ROW EXECUTE FUNCTION capture_admin_write('پرداخت بانکی');
CREATE TRIGGER admin_write AFTER INSERT OR UPDATE OR DELETE ON "GatewayRefund" FOR EACH ROW EXECUTE FUNCTION capture_admin_write('استرداد بانکی');
CREATE TRIGGER admin_write AFTER INSERT OR UPDATE OR DELETE ON "GatewayReview" FOR EACH ROW EXECUTE FUNCTION capture_admin_write('بازبینی بانکی');
CREATE TRIGGER admin_write AFTER INSERT OR UPDATE OR DELETE ON "HotelBooking" FOR EACH ROW EXECUTE FUNCTION capture_admin_write('رزرو هتل');
CREATE TRIGGER admin_write AFTER INSERT OR UPDATE OR DELETE ON "HotelCancelRequest" FOR EACH ROW EXECUTE FUNCTION capture_admin_write('درخواست لغو');
CREATE TRIGGER admin_write AFTER INSERT OR UPDATE OR DELETE ON "HotelRefundAction" FOR EACH ROW EXECUTE FUNCTION capture_admin_write('استرداد هتل');
CREATE TRIGGER admin_write AFTER INSERT OR UPDATE OR DELETE ON "FlightBooking" FOR EACH ROW EXECUTE FUNCTION capture_admin_write('رزرو پرواز');
CREATE TRIGGER admin_write AFTER INSERT OR UPDATE OR DELETE ON "SettlementBatch" FOR EACH ROW EXECUTE FUNCTION capture_admin_write('دسته تسویه');
CREATE TRIGGER admin_write AFTER INSERT OR UPDATE OR DELETE ON "SettlementItem" FOR EACH ROW EXECUTE FUNCTION capture_admin_write('ردیف تسویه');
CREATE TRIGGER admin_write AFTER INSERT OR UPDATE OR DELETE ON "GdsWebhookEvent" FOR EACH ROW EXECUTE FUNCTION capture_admin_write('همگام‌سازی رزرو');
COMMIT;
