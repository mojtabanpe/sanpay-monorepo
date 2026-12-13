-- دامنهٔ اپ کارمند که خرید از آن شروع شد (callback و صفحهٔ نتیجه همان دامنه می‌مانند)
ALTER TABLE "PaymentIntent" ADD COLUMN "publicOrigin" TEXT;