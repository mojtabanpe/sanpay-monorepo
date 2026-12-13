# UPG — درگاه پرداخت یکپارچهٔ سن‌پی

وضعیت: **فاز ۱، ۲ و ۳ پیاده‌سازی شد** — هسته، کیف پول شخصی، هر چهار مسیر پرداخت، درگاه IPG تومان (live و
شبیه‌ساز)، cron استعلام پرداخت‌های بی‌callback، «بازگشت پول» در پروفایل، و در داشبورد: پرداخت‌های درگاه، صف
بررسی دستی، موجودی کیف پول بازگشت و نمایش پیکربندی. حالت live تومان هنوز با حساب واقعی آزموده نشده
(اعتبارنامهٔ فعلی `user_deactivated` است). تاریخ: ۱۴۰۵/۰۸/۰۱ (2026-10-23).

هر پرداختِ کارمند — هتل، پرواز، خرید فروشگاهی — از یک مسیر می‌گذرد: `/upg/:intentId`. بخشِ خرید
خودش پولی کم نمی‌کند؛ فقط یک *intent* می‌سازد و بعد از جمع‌شدن پول، خرید را نهایی می‌کند. UPG
تصمیم می‌گیرد مبلغ از اعتبار برود، از درگاه، یا ترکیبی.

## قاعده: هر پرداختی از UPG رد می‌شود

از این به بعد **هیچ کدی جز UPG `spent` کیف پول را برای خرید زیاد یا برای برگشت کم نمی‌کند.** هر قابلیت
پرداختی تازه (هر نوع خرید یا اپلت جدید) یک `UpgFulfiller` ثبت می‌کند و از همین مسیر می‌گذرد. تنها استثنا
اصلاح دستی مدیر در داشبورد (`adjustAllocation`، تراکنش `ADJUSTMENT`) است، که پرداخت نیست.

مسیرهای فعلی که به UPG منتقل می‌شوند:

| مسیر | قبل از UPG | با UPG |
| --- | --- | --- |
| QR فروشگاه (`POST /api/payments`) | تقسیم بین کیف‌پول‌ها در `PayPage` و `PaymentsService.create` | `PayPage` فقط اسکن می‌کند و intent می‌سازد. تقسیم و پرداخت در `/upg`، رسید زنده بعد از نهایی‌شدن |
| پرداخت با OTP از سمت فروشگاه (`MerchantPaymentsService.verify`) | تقسیم خودکار سمت سرور؛ اعتبار ناکافی = خطا | intent با تقسیم خودکار. اگر اعتبار کافی است، بعد از OTP همان‌جا نهایی می‌شود (کارمند در اپ نیست). اگر کم است، لینک `/upg/:id` پیامک می‌شود تا کارمند باقی را با کارت بدهد و پنل فروشگاه منتظر رسید روی جریان زنده می‌ماند |
| رزرو هتل (`TourismService.book`) | رزرو، بعد `debit()` | intent، بعد `fulfill` = رزرو نزد تأمین‌کننده |
| رزرو پرواز (`FlightsService`) | کسر و برگشت داخل سرویس پرواز | intent، بعد `fulfill` = صدور بلیت |
| برگشت‌ها: `refund()` هتل، webhook هتل‌یار، برگشت پرواز | هر کدام مستقیم `spent` را کم می‌کنند | همه `upg.refund(intentId, amount)` |

## تصمیم‌های گرفته‌شده

| موضوع | تصمیم |
| --- | --- |
| درگاه برای کدام خریدها | **همه** |
| تقسیم پیش‌فرض | اول اعتبار رفاهی، باقی درگاه؛ ورودی‌ها قابل ویرایش‌اند |
| پولِ درگاه کجا می‌رود | به **کیف پول شخصی** واریز و در همان لحظه برداشت می‌شود |
| نمایش کیف پول شخصی | **نمایش داده نمی‌شود.** واریز دستی هم ممکن نیست |
| بازگشت پول | گزینهٔ «بازگشت پول» در پروفایل → refund آنی به کارت از همان درگاه |
| درگاه‌ها | قابل پیکربندی؛ تومان امروز، جیبیت یا هر دو بعداً |

## کیف پول شخصی

- `WalletKind.PERSONAL` — یک تعریف برای هر شرکت (مثل قاعدهٔ تک‌کیف‌پول گردشگری)، یک allocation برای هر
  کارمند که lazily ساخته می‌شود. مانده همان `cap - spent` است؛ شارژ = `cap += x` + تراکنش `TOPUP`.
- انقضا ندارد (`expiresAt` = 2100-01-01؛ ستون nullable نمی‌شود تا هیچ کوئری فعلی عوض نشود).
- به هیچ فروشگاهی لینک نیست؛ UPG مستقیم سراغش می‌رود.
- **از همهٔ کوئری‌های فعلی کنار گذاشته می‌شود** با یک helper مشترک (`welfareWallets()`): خانه، تب فروشگاه‌ها،
  خلاصهٔ پروفایل، کیف‌پول‌های گردشگری/پرواز، checkout فروشگاه، و در داشبورد: فهرست تعریف‌ها، تخصیص
  گروهی/فردی، پروندهٔ کارمند، گزارش‌ها. «اعتبار مصرف‌شده»ی واحد رفاه نباید پول شخصی کارمند را بشمارد.
- ماندهٔ آن فقط وقتی غیرصفر می‌ماند که خرید بعد از شارژ شکست بخورد یا رزرو لغو/رد شود — و در پروفایل فقط
  به شکل «مبلغ قابل بازگشت» دیده می‌شود، نه به‌عنوان کیف پول.

## جریان

```
بخش خرید                 UPG                                      درگاه (تومان/جیبیت)
─────────                ──────────────────────────────           ──────────────────
createIntent()      →    /upg/:id  — خلاصه + کیف‌پول‌های مجاز
                         تقسیم: رفاهی…، کارت = باقی‌مانده
                         ┌ کارت = ۰ → مستقیم «کسر یک‌جا»
                         └ کارت > ۰ → GatewayPayment + redirect →  پرداخت
                         callback/:gateway → verify          ←
                         TOPUP به کیف پول شخصی (نهایی، مستقل)
                         کسر یک‌جا: رفاهی + شخصی در یک تراکنش DB
fulfill(intent)     ←    
  (رزرو نزد تأمین‌کننده)
  شکست → UPG همهٔ سطرها را REFUND می‌کند (سهم کارت به کیف پول شخصی)
                         /upg/:id/result — رسید
```

- **ترتیب رزرو هتل عوض می‌شود:** امروز «رزرو نزد تأمین‌کننده → کسر اعتبار» است. با درگاه، کاربر چند دقیقه
  بیرون از اپ است و اگر رها کند، یک رزرو قطعیِ بی‌پول نزد هتل‌یار می‌ماند. ترتیب جدید: «جمع‌کردن پول → رزرو
  → در صورت شکست برگشت داخلی». برگشت چون کاملاً داخل سیستم است، امن و آنی است. قیمت در `fulfill` دوباره
  گرفته می‌شود و اگر بالا رفته باشد، خرید شکست می‌خورد و پول برمی‌گردد.
- **intent مالک پول است.** `HotelBooking` / `FlightBooking` / `Payment` به `intentId` اشاره می‌کنند؛ `allocationId`
  تکی از رزروها حذف می‌شود (یک خرید ممکن است از چند منبع پرداخت شده باشد). هر برگشتی — شکست، رد،
  کنسلی هتل‌یار — از `upg.refund(intentId, amount)` می‌گذرد.
- **برگشت جزئی** (کنسلی با جریمه): اول سهم کیف پول شخصی برمی‌گردد، بعد رفاهی — پول خود کارمند مقدم است.
- **idempotency:** هر گذار وضعیت با `updateMany where status=…`؛ callback تکراری یا refresh چیزی را دوبار
  انجام نمی‌دهد. به داده‌های callback اعتماد نمی‌شود؛ مبلغ و وضعیت فقط از پاسخ verify.
- **cron:** intentهای منقضی، پرداخت‌های رهاشده در درگاه (استعلام وضعیت)، refundهای غیرنهایی. وضعیت
  «نامعلوم» پرداخت (`-3` تومان) هرگز خودکار تکرار یا برگشت نمی‌خورد و در صف داشبورد می‌ماند؛ `-1` refund
  تومان طبق مستند تومان مثل «در جریان» پیگیری می‌شود. جزئیات در «پیاده‌سازی فاز ۲».

## درگاه‌ها: قابل پیکربندی

```ts
interface PaymentGateway {
  key: 'toman' | 'jibit' | 'mock';
  capabilities: { refund: boolean; partialRefund: boolean };
  create(p: { amountRial; trackerId; callbackUrl; mobile; nationalCode }): Promise<{ ref; redirectUrl }>;
  parseCallback(body): { trackerId; ref };
  verify(ref): Promise<VerifiedPayment>;    // مبلغ/وضعیت معتبر فقط از این‌جا
  inquire(ref): Promise<GatewayStatus>;     // برای cron
  refund?(ref, amountRial, trackerId): Promise<RefundResult>;
}
```

- `GatewayRegistry` همهٔ درگاه‌های شناخته‌شده را دارد؛ پیکربندی تعیین می‌کند کدام برای **پرداخت تازه**
  فعال‌اند و با چه راهبردی: `priority` (اولی، با failover به بعدی اگر ساخت پرداخت شکست خورد —
  مثلاً `no_psp_available` تومان) یا `weighted` (تقسیم درصدی).
- هر `GatewayPayment` کلید درگاهش را نگه می‌دارد؛ verify/inquire/refund همیشه از **همان** درگاه انجام
  می‌شود، حتی اگر بعداً برای پرداخت تازه غیرفعال شده باشد.
- callback: `POST /api/upg/callback/:gateway` — هر درگاه مسیر خودش را دارد.
- **دو دامنهٔ اپ کارمند (production):** `sanpayco.com` و `sanpai.ir` هر دو مجازند. هنگام شروع
  خرید (رزرو هتل/پرواز، پرداخت فروشگاه، یا اولین `pay` روی intent) API فقط `Host` /
  `X-Forwarded-Host` درخواست را با فهرست `EMPLOYEE_HOSTS` می‌سنجد و همان را روی `PaymentIntent.publicOrigin`
  ذخیره می‌کند (فقط هدر `Host` که nginx از `$host` می‌فرستد — نه `X-Forwarded-Host` /
  `X-Forwarded-Proto` دلخواه؛ خارج از localhost همیشه `https`؛ `www.*` به apex مثل
  `sanpayco.com` نگاشت می‌شود). callback تومان و هدایت به `/upg/:id/result` همان دامنه می‌ماند.
  `UPG_PUBLIC_URL` فقط **پیش‌فرض** است (intentهای قدیمی، dev، صفحهٔ mock). روی سرور هر دو
  آدرس callback زیر باید نزد تومن ثبت شوند:
  `https://sanpayco.com/api/upg/callback/toman` و `https://sanpai.ir/api/upg/callback/toman`.
- پیکربندی ابتدا از env (مثل `GDS_MODE`)، بعداً از صفحهٔ تنظیمات داشبورد:
  ```
  UPG_GATEWAYS="toman"          # ترتیب = اولویت؛ مثلاً "toman,jibit"
  UPG_STRATEGY="priority"       # یا weighted
  UPG_WEIGHTS="toman:70,jibit:30"
  EMPLOYEE_HOSTS="sanpayco.com www.sanpayco.com sanpai.ir www.sanpai.ir"  # همان فهرست gateway؛ روی API هم ست کنید
  UPG_PUBLIC_URL="https://sanpai.ir"  # fallback وقتی publicOrigin روی intent خالی است
  TOMAN_IPG_MODE="mock"         # live فقط با ترمینال و دامنهٔ callback ثبت‌شده
  ```
  متغیر جداگانهٔ `TOMAN_CALLBACK_URL` لازم نیست — callback از `publicOrigin` هر تراکنش ساخته می‌شود.
  هر چیزی جز `live` یعنی mock — یک صفحهٔ درگاه ساختگی با «موفق / ناموفق» برای کار بدون اینترنت ایران.

## بازگشت پول به کارت (پروفایل)

- «بازگشت پول» فقط وقتی ماندهٔ کیف پول شخصی > ۰ است دیده می‌شود.
- مبلغ بین `GatewayPayment`های قبلی کارمند به‌ترتیب قدیمی‌ترین پخش می‌شود؛ هر refund حداکثر تا
  «مبلغ پرداخت − refundهای قبلی». تومان refund جزئی روی همان پرداخت را پشتیبانی می‌کند.
- کیف پول شخصی همان لحظهٔ درخواست کسر می‌شود (تراکنش `WITHDRAWAL`). اگر refund به `Failed`/`Denied`
  رسید، مبلغ برمی‌گردد؛ `Pending`/`Unknown` تا وضعیت نهایی پیگیری می‌شود.
- refund تومان از «کیف پول refund» جداگانهٔ ما برداشت می‌شود که باید شارژ بماند (`Denied` یعنی خالی است) —
  موجودی‌اش در داشبورد با هشدار نمایش داده می‌شود.
- درگاهی که refund ندارد (`capabilities.refund = false`) سهمش در «بازگشت پول» حساب نمی‌شود و پروفایل می‌گوید
  «با واحد رفاه تماس بگیرید». صف بازگشت دستیِ چنین درگاهی هنوز ساخته نشده، چون هر دو درگاه فعلی (تومان، mock)
  refund دارند — با جیبیت (فاز ۴) اگر لازم شد.

## مدل داده (خلاصه)

- `WalletKind.PERSONAL`؛ `TransactionType.TOPUP`, `WITHDRAWAL`؛ `Transaction.intentId`.
- `PaymentIntent`: `employeeId`, `purpose (HOTEL|FLIGHT|STORE)`, `targetId`, `amount`,
  `allowedAllocationIds`, `walletAmount`, `gatewayAmount`, `status`, `expiresAt`, `refundedAmount`.
- `GatewayPayment`: `intentId`, `gateway`, `trackerId` (یکتا), `ref` (uuid درگاه، یکتا), `amount`, `status`,
  `psp`, `terminal`, `traceNumber`, `referenceNumber`, `maskedCard`, `raw`, `verifiedAt`, `refundedAmount`.
- `GatewayRefund`: `gatewayPaymentId`, `amount`, `trackerId`, `ref`, `status`.
- همهٔ مبالغ (دیتابیس، API و درگاه) ریال‌اند؛ تبدیلی در مرز درگاه نیست.

## فازها

1. **هسته + همهٔ مسیرهای پرداخت.** مدل‌ها، کیف پول شخصی و کنارگذاشتنش از همهٔ کوئری‌ها، ماژول `upg`
   با `GatewayRegistry` و درگاه mock، اپلت `libs/applets/upg`، و انتقال **هر چهار مسیر** (QR فروشگاه،
   OTP فروشگاه، هتل با ترتیب جدید، پرواز) به‌اضافهٔ هر سه مسیر برگشت. در پایان این فاز هیچ `spent`ای
   بیرون از UPG تغییر نمی‌کند. با درگاه mock، حالت‌های «فقط اعتبار»، «ترکیبی» و «فقط کارت» همه کار می‌کنند.
2. **درگاه تومان** (http)، cron استعلام، و «بازگشت پول» در پروفایل. — انجام شد
3. **داشبورد:** پرداخت‌های درگاه، صف نامعلوم/بازگشت دستی، موجودی کیف پول refund، تنظیمات درگاه‌ها. — انجام شد
   (تنظیمات فعلاً فقط نمایش؛ ویرایش از داشبورد بعداً)
4. **جیبیت** به‌عنوان درگاه دوم، و `live` بعد از گرفتن ترمینال/ثبت دامنه.

## پیش از live از تومان بپرسیم

- مهلت verify (پس از آن خودکار برگشت می‌خورد) و مهلت reverse.
- اعتبارنامه و ترمینال IPG جدا از حساب بانکداری شرکتی؟ کدام دامنه برای callback ثبت شود؟
- کارمزد (`toman_wage` + شاپرک) با کیست — شرکت یا کارمند؟
- نگه‌داشتن موجودی کاربر (حتی گذرا) از نظر مقررات کیف پول الکترونیک مشکلی ندارد؟

## پیاده‌سازی فاز ۱ — یادداشت‌ها

- کد: `apps/api/src/app/upg/` (سرویس، درگاه‌ها، کیف پول شخصی)، اپلت `libs/applets/upg`، و fulfillerها:
  `payments/store-payment.fulfiller.ts`، `tourism/hotel-booking.fulfiller.ts`، `tourism/flights/flight-booking.fulfiller.ts`.
- مهاجرت: `20261021120000_upg_payment_intents`. رزروهای قدیمی (`allocationId` / `transactionId`) دست نخورده‌اند و
  برگشت‌هایشان مسیر قبلی را می‌رود.
- برای پیامک لینک پرداخت، یک قالب در پنل sms.ir با پارامترهای `STORE`، `PRICE`، `LINK` بسازید و شناسه‌اش را در
  `SMSIR_PAYMENT_LINK_TEMPLATE_ID` بگذارید. بدون آن پیامک نمی‌رود (لاگ هشدار) ولی کارمند می‌تواند از اپ پرداخت کند.
- در production تا وقتی درگاه واقعی اضافه نشده، `UPG_GATEWAYS` را خالی بگذارید: UPG فقط پرداخت از اعتبار را
  می‌پذیرد و دکمهٔ کارت غیرفعال است.
- آزمون‌شده (دستی، روی API محلی): فقط اعتبار، ترکیبی، فقط کارت، کارت ناموفق و تلاش دوباره، callback تکراری،
  شکست نهایی‌سازی (پول به کیف پول شخصی و استفادهٔ دوباره)، OTP با و بدون اعتبار کافی، هتل (اعتبار، فقط کارت،
  افزایش قیمت → برگشت کامل)، انقضای intent و حذف رزرو پرداخت‌نشده. پرواز فقط با تست واحد (`api:test-flights`)،
  چون تأمین‌کننده‌اش حالت mock ندارد.

## پیاده‌سازی فاز ۲ — یادداشت‌ها

### درگاه تومان (`apps/api/src/app/upg/gateways/toman/`)

- `TomanIpgGateway` (کلید `toman`) روی `TomanIpgApi` کار می‌کند که دو پیاده‌سازی دارد: `TomanIpgHttpClient`
  (واقعی) و `TomanIpgMockClient` (شبیه‌ساز درون‌حافظه‌ای). `TOMAN_IPG_MODE=live` واقعی را انتخاب می‌کند؛ هر
  چیز دیگری شبیه‌ساز — مثل `GDS_MODE`. شبیه‌ساز صفحهٔ بانک خودش را سرو می‌کند (`GET /api/upg/mock-toman/:uuid`)
  و مثل تومان کاربر را با POST فرم به callback برمی‌گرداند. حالتش با ری‌استارت پاک می‌شود و بین چند نمونهٔ API
  مشترک نیست. شبیه‌ساز تومان هم مثل mock در production خاموش است مگر `UPG_ALLOW_MOCK=true`.
- توکن OAuth2 (password grant) با `TomanOAuth` (`apps/api/src/app/toman/toman-oauth.ts`) گرفته می‌شود — همان
  helper بانکداری شرکتی. برای هر scope توکن جدا: اگر یک scope فعال نباشد فقط همان قابلیت از کار می‌افتد.
  scopeها: `payment.create` (ساخت + verify)، `payment.list` (استعلام)، `ipg.refund.create`، `ipg.refund.read`
  (پیگیری بازگشت — در فهرست اولیه نبود)، و `ipg.payment.reverse` (هنوز استفاده نشده — reverse از داشبورد ساخته نشد).
- env: `TOMAN_IPG_MODE`، `TOMAN_IPG_URL` (staging `https://ipg-staging.toman.ir`، production
  `https://ipg.toman.ir`)، `TOMAN_IPG_AUTH_URL` (staging `auth.qbitpay.org`، production `accounts.qbitpay.org`)،
  `TOMAN_IPG_USERNAME|PASSWORD|CLIENT_ID|CLIENT_SECRET` (خالی = اعتبارنامهٔ `TOMAN_*` بانکداری شرکتی)،
  `TOMAN_IPG_TERMINAL` (اختیاری)، `TOMAN_IPG_TIMEOUT_MS`.
- verify: `status === 5` و برابری مبلغ. خطای `psp_verify_rejected` / `tampered_payment_data` = شکست قطعی. هر
  خطای مبهم دیگر (`status_change_not_allowed`، خطای PSP، timeout) با استعلام `GET /payments/:uuid` روشن می‌شود؛
  اگر استعلام هم نرسید، پرداخت باز می‌ماند تا cron — نه «نامعلوم» دائمی.
- بررسی live (فقط ساخت پرداخت ۱۰٬۰۰۰ ریالی + استعلام، بدون verify/refund/reverse):
  `pnpm nx run api:check-toman-ipg`. تست واحد: `pnpm nx run api:test-toman-ipg`.

### cron استعلام (`UpgService.reconcileGateways`، هر دقیقه)

- پرداخت‌های `CREATED`/`REDIRECTED` بزرگ‌تر از ۵ دقیقه، هر ۳ دقیقه (`GatewayPayment.checkedAt`):
  - در بانک / رهاشده → صبر؛ `expired` / `failed` → بستن پرداخت و برگرداندن intent به PENDING اگر منتظرش بود.
  - «برگشته ولی verify نشده» (۴) → مثل callback دیرهنگام: اگر intent هنوز منتظر همین پرداخت است verify و
    نهایی‌سازی، وگرنه verify نمی‌شود تا تومان خودش برگرداند.
  - verifyشده (۵) → واریز به کیف پول شخصی؛ اگر intent بسته شده بود همان‌جا می‌ماند و قابل بازگشت است.
  - `-3` تومان → `UNKNOWN`، فقط دستی.
- پرداختی که هرگز uuid درگاه نگرفت (crash وسط ساخت) بعد از یک ساعت `EXPIRED` می‌شود.
- `expireStale` دیگر پرداخت‌های باز درگاه را `EXPIRED` نمی‌کند: ممکن است پول گرفته شده باشد، پس تکلیفشان با
  استعلام روشن می‌شود.

### بازگشت پول به کارت (`CardRefundService`، `GET/POST /api/upg/card-refunds`)

- `GET` مانده (`balance`)، مقدار قابل بازگشت از درگاه (`refundable`)، کف درخواست (`minimum`، ۱٬۰۰۰ تومان مگر کل
  مانده کمتر باشد — هر بازگشت کارمزد تومان دارد) و ۱۰ درخواست آخر را می‌دهد. `POST { amount }` (تومان).
- در یک تراکنش DB: مبلغ بین پرداخت‌های VERIFIED کارمند، قدیمی‌ترین اول، پخش می‌شود؛ سهم هر پرداخت در
  `GatewayPayment.refundedAmount` رزرو می‌شود (شامل بازگشت‌های در جریان)، برای هر سهم یک `GatewayRefund`
  (`SUBMITTING`) و یک تراکنش `WITHDRAWAL` ساخته و `cap` کیف پول شخصی کم می‌شود. هر دو به‌روزرسانی خوش‌بینانه‌اند،
  پس درخواست‌های هم‌زمان نمی‌توانند بیش از مانده یا مبلغ یک پرداخت برگردانند.
- بعد از commit، `POST /payments/:uuid/refund` با `tracker_id` خودمان. نگاشت: ساخته شد → `PENDING`؛ `-1` تومان →
  `UNKNOWN` (مثل در جریان پیگیری می‌شود)؛ ۲ → `SUCCEEDED`؛ ۳ → `FAILED`؛ ۴ یا `not_enough_balance` → `DENIED`.
  پاسخ نرسید → `SUBMITTING` می‌ماند؛ cron با `GET /refunds/tracking/:tracker_id` پیدایش می‌کند یا اگر وجود ندارد
  با همان tracker دوباره ثبت می‌کند (tracker تکراری را تومان رد می‌کند، پس دوبار پرداخت نمی‌شود).
- `FAILED`/`DENIED`: رزرو `refundedAmount` آزاد، مبلغ با تراکنش `TOPUP` (با `gatewayRefundId`) به مانده برمی‌گردد.
  پرداختی که بازگشتش `FAILED` شد (مثلاً کارت باطل) از تقسیم‌های بعدی کنار می‌رود تا تلاش بعدی گیر نکند؛
  `DENIED` (خالی بودن کیف پول refund ما) گذراست و کنار نمی‌گذارد.
- cron `pollRefunds` هر دقیقه بازگشت‌های باز بزرگ‌تر از ۶۰ ثانیه را، هر ۲ دقیقه (`GatewayRefund.checkedAt`)، می‌پرسد.
- نکته: «قدیمی‌ترین اول» ممکن است پول را به کارتی برگرداند که با آن خرید دیگری (تکمیل‌شده) پرداخت شده بود — هر
  دو کارت کارمند است، ولی اگر مهم شد می‌توان پرداخت‌های intentهای برگشت‌خورده را مقدم کرد.
- برای آزمودن: `UPG_MOCK_REFUND_RESULT=success|failed|denied|unknown` نتیجهٔ بازگشت در mock و شبیه‌ساز تومان.

### پروفایل

`libs/applets/profile/src/lib/ui/card-refund.*` — کارت «بازگشت پول به کارت» فقط وقتی مانده > ۰ یا بازگشتی در جریان
است دیده می‌شود؛ مانده هرگز «کیف پول» نامیده نمی‌شود. تأیید در باتم‌شیت با ورودی `sanpayAmount` (ریال).

### مدل داده و مهاجرت

`20261021180000_upg_card_refunds`: مدل `GatewayRefund` و enum `GatewayRefundStatus`
(`SUBMITTING|PENDING|UNKNOWN|SUCCEEDED|FAILED|DENIED`)، `GatewayPayment.checkedAt`، `Transaction.gatewayRefundId`.

### آزموده‌شده (روی API محلی با `UPG_GATEWAYS=toman`، `TOMAN_IPG_MODE=mock`)

کارت ناموفق و تلاش دوباره، کارت موفق با رسید، callback تکراری و جعلی، callback گم‌شده که cron استعلام نهایی‌اش
کرد، هتل پرداخت‌شده با کارت و ردشده با webhook (پول به کیف پول شخصی)، بازگشت تقسیم‌شده بین چند پرداخت تا
`SUCCEEDED`، `DENIED` و `FAILED` با برگشت مبلغ و کنارگذاشتن پرداخت، ردّ فوری درگاه، و «قابل بازگشت نیست».

## پیاده‌سازی فاز ۳ — یادداشت‌ها

کد: `apps/api/src/app/upg/admin/` (`UpgAdminController` زیر `/api/admin/upg`، `UpgAdminService`)، صفحه‌های داشبورد
`pages/gateway-payments` (فهرست)، `pages/gateway-payment` (جزئیات)، `pages/upg-review` (صف بررسی)، `pages/gateways`
(کیف پول بازگشت + پیکربندی)، و `core/upg-review.ts` (تأیید با یادداشت). مهاجرت `20261023061039_upg_manual_review`.

### مسیرها

| مسیر | نقش | کار |
| --- | --- | --- |
| `GET payments` | همه | فهرست `GatewayPayment` با فیلتر `status`، `gateway`، `from`/`to`، `employeeId`، `q` (نام، کد ملی/پرسنلی، tracker، شناسهٔ درگاه، پیگیری) |
| `GET payments/:id` | همه | جزئیات + `raw` و `error`، intent و همهٔ تلاش‌های کارتش، بازگشت‌ها، گردش کیف پول (TOPUP/PURCHASE/REFUND/WITHDRAWAL) و یادداشت‌های بررسی |
| `POST payments/:id/inquire`، `refunds/:id/inquire` | همه | استعلام زنده از درگاه برای کمک به تصمیم — **هیچ وضعیتی را تغییر نمی‌دهد** |
| `POST payments/:id/review` `{outcome: verified\|failed, note}` | `WRITE_ROLES` | فقط برای `UNKNOWN` |
| `POST refunds/:id/review` `{outcome: succeeded\|failed, note}` | `WRITE_ROLES` | برای `SUBMITTING`/`PENDING`/`UNKNOWN` |
| `GET review-queue` | همه | پرداخت‌های `UNKNOWN`؛ بازگشت‌های `UNKNOWN`، `SUBMITTING` بیش از ۱۵ دقیقه و `PENDING` بیش از ۳ روز |
| `GET review-queue/count` | همه | فقط تعدادها، برای شمارندهٔ قرمز کنار «بررسی دستی درگاه» در منو (با هر جابه‌جایی صفحه و بعد از هر تصمیم تازه می‌شود) |
| `GET refund-wallets` | همه | موجودی کیف پول بازگشت هر درگاهی که `refundWallet()` دارد |
| `GET settings` | همه | `UPG_GATEWAYS` (و کلیدهای ردشده با دلیل)، راهبرد، وزن‌ها، آدرس callback هر درگاه، حالت/نشانی‌های تومان — هرگز رمز |

VIEWER همه را می‌خواند ولی هیچ تصمیمی نمی‌گیرد؛ سمت سرور با `@Roles(...WRITE_ROLES)` (`api:test-upg-admin` متادیتا را
بررسی می‌کند). یادداشت دست‌کم ۵ نویسه است.

### تصمیم دستی — بدون کد پولی تازه

- **پرداخت `verified`:** `UpgService.resolveUnknownPayment` همان `topUpVerified` را صدا می‌زند که callback و cron
  استعلام از آن می‌گذرند (ادعای شرطی وضعیت + `cap += amount` + تراکنش `TOPUP`) — حالا تنها جای این پول است. اگر
  intent هنوز منتظر همین پرداخت بود، `settle` خرید را نهایی می‌کند؛ وگرنه مبلغ در کیف پول شخصی می‌ماند و کارمند از
  پروفایل به کارت برمی‌گرداند. مبلغ واریزی همیشه `GatewayPayment.amount` ماست؛ اگر درگاه مبلغ دیگری گرفته بود
  (یکی از دلایل UNKNOWN)، اختلاف با اصلاح دستی کیف پول حل می‌شود.
- **پرداخت `failed`:** فقط `UNKNOWN → FAILED`؛ پولی جابه‌جا نمی‌شود و اگر intent منتظرش بود به PENDING برمی‌گردد.
  اگر بعداً معلوم شود پول کسر شده بود، باید از پنل درگاه برگردانده شود (reverse از داشبورد ساخته نشده).
- **بازگشت `succeeded`:** فقط بسته می‌شود — مانده هنگام درخواست کسر شده بود.
- **بازگشت `failed`:** `CardRefundService.creditBack` (همان مسیر cron) — مبلغ به مانده برمی‌گردد و پرداختش از تقسیم‌های
  بعدی کنار می‌رود. اگر بازگشت واقعاً در درگاه ثبت شده بود پول دوبار برمی‌گردد؛ دیالوگ این را می‌گوید.
- **حسابرسی:** هر تصمیم یک `GatewayReview` (action، وضعیت پیشین، یادداشت، مدیر و نام کاربری‌اش در آن لحظه) در **همان
  تراکنش DB** تغییر وضعیت می‌سازد؛ اگر وضعیت هم‌زمان عوض شده باشد هیچ‌کدام ثبت نمی‌شود (409). یادداشت‌ها ویرایش یا
  حذف نمی‌شوند. یادداشت بازگشت هم `gatewayPaymentId` دارد تا تاریخچهٔ یک پرداخت یک‌جا دیده شود.
- هر اقدام پشت `hlm-alert-dialog` با فیلد یادداشت اجباری است (`ConfirmService.askNote`).

### کیف پول بازگشت تومان

- `GET /wallet/refund` (scope `ipg.wallet.read`) → `{ balance (ریال), address }`. scope تازه در `TOMAN_IPG_SCOPES.refundWallet`
  و `api:check-toman-ipg` آن را هم (فقط خواندن) می‌خواند. شارژ کیف پول (`POST /wallet/refund/deposit-requests`) عمداً ساخته
  نشده — از پنل تومان انجام می‌شود.
- شبیه‌ساز ماندهٔ ثابت ۱۰۰٬۰۰۰٬۰۰۰ ریال برمی‌گرداند (`UPG_MOCK_REFUND_WALLET_RIAL` برای دیدن هشدار).
- هشدار «موجودی کم» وقتی مانده < `UPG_REFUND_WALLET_MIN` (تومان، پیش‌فرض ۵٬۰۰۰٬۰۰۰) — روی صفحهٔ درگاه‌ها و بالای صف
  بررسی. کنارش جمع بازگشت‌های در جریان و تعداد `DENIED` هفت روز اخیر. خطای خواندن (نبود scope، شبکه) به‌صورت خطا نشان
  داده می‌شود، نه ماندهٔ صفر.

### آزموده‌شده (API محلی با `UPG_GATEWAYS=toman`، `TOMAN_IPG_MODE=mock` — پیکربندی `api-upg-toman-mock` در `.claude/launch.json`)

پرداخت کارتیِ رهاشده که دستی `UNKNOWN` شد → «پول گرفته شده» در صف → intent نهایی و رسید فروشگاه ساخته شد (TOPUP بعد
PURCHASE)؛ پرداخت دوم → «ناموفق» از صفحهٔ جزئیات بعد از استعلام زنده → intent به «منتظر پرداخت» برگشت؛ دو بازگشت
`UNKNOWN` (`UPG_MOCK_REFUND_RESULT=unknown`) → «نرسید» مانده را برگرداند، «رسید» فقط بست؛ VIEWER برای review → 403،
توکن کارمند → 401، یادداشت کوتاه → 400؛ هشدار کیف پول کم با `UPG_MOCK_REFUND_WALLET_RIAL=20000000`. تست واحد:
`api:test-upg-admin` (نقش‌ها، اتمی بودن واریز + یادداشت، رد وضعیت غیرنامعلوم و رقابت هم‌زمان) و `api:test-toman-ipg`.
