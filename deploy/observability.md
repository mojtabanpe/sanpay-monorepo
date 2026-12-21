# فعال‌سازی پایش و گزارش خطا در تولید

فقط روی میزبان تولید و با کاربر استقرار، از ریشهٔ مخزن اجرا کنید. ابتدا با
`systemctl show sanpay-deploy -p User -p EnvironmentFiles -p WorkingDirectory`
مسیر و حساب را بررسی کنید. اسکریپت فقط با `DEPLOY_BRANCH=master` و نشانگر جداگانهٔ هر سرویس فعال می‌شود.
روی staging و در نبود نام شاخه هر دو غیرفعال‌اند. هیچ‌یک به دسترسی مدیریتی Nginx از داخل Docker نیاز ندارند.

## آماده‌سازی یک بار روی سرور

- طبق [راهنمای پایش](monitoring/README.md) نقش فقط‌خواندنی، دو فایل خصوصی و مجوز خواندن کانتینرها را تنظیم کنید.
  برای نصب تازه فقط یک بار نقش را بسازید. رمز نقش و رمز Grafana باید متفاوت باشند.
- اگر قبلاً GlitchTip نصب شده، ابتدا فایل اصلی `.deploy/glitchtip/runtime.env` را از پشتیبان امن بازیابی کنید. برای نصب تازه اسکریپت آن را با مجوز ۶۰۰ می‌سازد. به Python 3، OpenSSL، Docker Compose و برای بررسی ACL به getfacl نیاز دارید.
- با کاربر تعیین‌شده در سرویس و بدون sudo در ریشهٔ مخزن اجرا کنید.

```bash
bash deploy/setup-observability.sh
```

این دستور فایل‌های موجود را بازنویسی نمی‌کند. اگر پایش آماده نباشد، علت را اعلام می‌کند و GlitchTip مستقل می‌ماند. پس از رفع موارد اعلام‌شده همان دستور را تکرار کنید. برای فایل‌های رمز با مجوز اولیهٔ ۶۰۰، دسترسی فقط خواندن UIDهای ۴۷۲ و ۶۵۵۳۴ مطابق راهنمای پایش لازم است. بررسی نقش با اتصال فقط‌خواندنی به PostgreSQL داخل کانتینر انجام می‌شود. هیچ نقشی ایجاد نمی‌شود. فعال‌سازی روی نسخهٔ فعلی به اجرای استقرار زیر نیاز دارد.

در انتشار بعدی روی master، اسکریپت ابتدا تنظیمات را اعتبارسنجی می‌کند.
پس از ساخت، پشتیبان‌گیری و بالا آمدن برنامه، GlitchTip در پروژهٔ مستقل sanpay-glitchtip اجرا می‌شود.
برای اعمال تنظیمات روی همان نسخه، پس از اطمینان از استقرار همان نسخهٔ تأییدشدهٔ master و نبود انتشار هم‌زمان، کاربر استقرار می‌تواند دستور زیر را اجرا کند.
این دستور کل فرایند استقرار را دوباره اجرا می‌کند.

```bash
DEPLOY_BRANCH=master flock -n .deploy/deploy.lock ./deploy/deploy.sh
docker compose --env-file .deploy/glitchtip/runtime.env -p sanpay-glitchtip -f deploy/glitchtip/compose.yml ps
curl -fsS http://127.0.0.1:3000/api/health
curl -fsS http://127.0.0.1:9090/-/ready
curl -fsS -o /dev/null http://127.0.0.1:8098/
```

سلامت هر سه هدف و pg_up را مطابق راهنمای پایش بررسی کنید. پس از مهاجرت موفق، مدیر اولیه را تعاملی بسازید.

```bash
docker compose --env-file .deploy/glitchtip/runtime.env -p sanpay-glitchtip -f deploy/glitchtip/compose.yml exec glitchtip ./manage.py createsuperuser
```

## پراکسی روی همان میزبان

پس از آماده شدن هر دو سرویس، مدیر سرور از ریشهٔ مخزن روی میزبان Nginx اجرا کند. ابتدا خروجی آزمایشی و فایل‌های معرفی‌شده را بررسی کنید. اسکریپت کل بخش location / را جایگزین می‌کند. اگر محدودیت دسترسی، احراز هویت یا تنظیمات سفارشی در آن دارید، از روش دستی زیر با حفظ آن‌ها استفاده کنید.

```bash
sudo bash deploy/update-nginx-observability.sh --dry-run
sudo bash deploy/update-nginx-observability.sh
```

اسکریپت فقط بلوک‌های اختصاصی هر دو دامنه با listen روی پورت ۴۴۳ و ssl را در sites-enabled و conf.d بررسی می‌کند. نسخهٔ پشتیبان در /var/backups ذخیره می‌شود. در صورت شکست بررسی یا بازخوانی Nginx فایل‌ها بازگردانده می‌شوند. اجرای آزمایشی فایل‌ها را تغییر نمی‌دهد و جای بررسی نهایی Nginx را نمی‌گیرد. این اسکریپت را خودکار در انتشار اجرا نکنید.

### روش دستی

مدیر سرور در هر بلوک HTTPS موجود، فقط بخش location مربوط به همان دامنه را جایگزین کند.
listen، server_name، گواهی و تنظیمات TLS موجود حفظ شوند. مسیر عمومی برای Prometheus و صادرکننده‌ها نسازید.

```nginx
# monitoring.sanpai.ir
location / {
    proxy_pass http://127.0.0.1:3000;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $remote_addr;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
}
```

```nginx
# glitch.sanpai.ir
location / {
    access_log off;
    client_max_body_size 2m;
    proxy_pass http://127.0.0.1:8098;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $remote_addr;
    proxy_set_header X-Forwarded-Proto $scheme;
}
```

```bash
sudo nginx -t && sudo systemctl reload nginx
curl -fsS https://monitoring.sanpai.ir/api/health
```

ورود به هر دو برنامه را بررسی کنید. در GlitchTip سازمان و پروژه را بسازید و DSN عمومی پروژه را فقط در
`.env.production` خصوصی میزبان با نام `GLITCHTIP_DSN` قرار دهید. با اجرای مجدد استقرار، تنها API آن را می‌گیرد.
برای سه پنل وب، [تنظیمات مجزای Angular](glitchtip/README.md) را اعمال کنید.
در نبود DSN گزارشی ارسال یا ثبت نمی‌شود. خروجی کامل Compose را با اسرار واقعی چاپ نکنید.
برای توقف، نشانگر مربوط را به نام دیگری منتقل کنید و استقرار را تکرار کنید.
برای GlitchTip جداگانه با همان گزینه‌های Compose از stop استفاده کنید. پراکسی مربوط را غیرفعال و Nginx را بررسی و بازخوانی کنید. داده‌ها و اسرار را نگه دارید.
