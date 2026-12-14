-- لغو از سمت تأمین‌کننده با مبلغ برگشتی نامعلوم: بدون اعتباردهی، منتظر بررسی
ALTER TABLE "HotelBooking" ADD COLUMN "refundReviewRequired" BOOLEAN NOT NULL DEFAULT false;
