(() => {
  if (location.protocol === 'https:' && 'serviceWorker' in navigator) {
    navigator.serviceWorker
      .register('/sw.js', { updateViaCache: 'none' })
      .catch(() => console.warn('Offline support unavailable'));
  }

  const ua = navigator.userAgent;
  if (/Android/i.test(ua)) {
    const script = document.currentScript;
    const standalone = matchMedia('(display-mode: standalone)');
    if (
      standalone.matches ||
      navigator.standalone ||
      /^android-app:\/\//i.test(document.referrer) ||
      !['/', '/home', '/payments', '/login'].includes(location.pathname)
    )
      return;

    const key = 'sanpay.android.install.dismissed';
    try {
      if (localStorage.getItem(key)) return;
    } catch {
      /* Storage is optional. */
    }

    const banner = document.createElement('aside');
    banner.dir = 'rtl';
    banner.className = 'sp-android-install';
    banner.setAttribute('aria-label', 'نصب اپ اندروید');
    banner.innerHTML = `
      <div class="sp-install-row">
        <img src="/icon-192.png" width="40" height="40" alt="">
        <strong></strong>
        <button type="button" class="sp-install-close" aria-label="بستن راهنمای نصب">×</button>
      </div>
      <div class="sp-install-actions">
        <button type="button" class="sp-install-open">نصب اپ</button>
        <a rel="noreferrer">دانلود فایل <bdi>APK</bdi></a>
      </div>
      <p role="status" hidden>از منوی سه‌نقطهٔ مرورگر، «نصب برنامه» یا «افزودن به صفحهٔ اصلی» را انتخاب کنید.</p>`;
    banner.querySelector('strong').textContent = document.querySelector(
      'meta[name="apple-mobile-web-app-title"]',
    ).content;
    const link = banner.querySelector('a');
    if (script?.dataset.apk) link.href = script.dataset.apk;
    else link.remove();

    const help = banner.querySelector('p');
    const install = banner.querySelector('.sp-install-open');
    let pending;
    function rememberPrompt(event) {
      event.preventDefault();
      pending = event;
      help.hidden = true;
    }
    function removeBanner() {
      pending = null;
      banner.remove();
      window.removeEventListener('beforeinstallprompt', rememberPrompt);
      window.removeEventListener('appinstalled', removeBanner);
      standalone.removeEventListener?.('change', removeBanner);
    }
    window.addEventListener('beforeinstallprompt', rememberPrompt);
    window.addEventListener('appinstalled', removeBanner);
    standalone.addEventListener?.('change', removeBanner);
    banner.querySelector('.sp-install-close').addEventListener('click', () => {
      removeBanner();
      try {
        localStorage.setItem(key, '1');
      } catch {
        /* Closed for this page. */
      }
    });
    install.addEventListener('click', async () => {
      if (!pending) {
        help.hidden = false;
        return;
      }
      const prompt = pending;
      pending = null;
      install.disabled = true;
      try {
        await prompt.prompt();
        if ((await prompt.userChoice)?.outcome === 'accepted') removeBanner();
      } catch {
        help.hidden = false;
      } finally {
        install.disabled = false;
      }
    });
    document.body.prepend(banner);
    return;
  }

  const ios =
    /iPhone|iPad|iPod/.test(ua) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (
    !ios ||
    !/Version\/.*Safari\//.test(ua) ||
    /CriOS|FxiOS|EdgiOS|OPiOS|GSA\/|DuckDuckGo|FBAV|Instagram/.test(ua) ||
    navigator.standalone ||
    matchMedia('(display-mode: standalone)').matches ||
    !['/', '/login', '/home', '/payments'].includes(location.pathname)
  )
    return;

  const key = 'sanpay.install.dismissed';
  try {
    if (localStorage.getItem(key)) return;
  } catch {
    /* Storage may be disabled in Safari. */
  }

  const guide = document.createElement('aside');
  guide.setAttribute('aria-label', 'راهنمای نصب روی آیفون');
  guide.style.cssText =
    'background:#e8f2ff;color:#103e74;font:14px/1.9 system-ui;text-align:center;padding:max(12px,env(safe-area-inset-top)) max(16px,env(safe-area-inset-right)) 12px max(16px,env(safe-area-inset-left))';
  guide.innerHTML = `
    <strong>نصب روی آیفون</strong>
    <p>در Safari دکمهٔ اشتراک‌گذاری (Share) و سپس <bdi>Add to Home Screen</bdi> را بزنید.
    اگر گزینهٔ <bdi>Open as Web App</bdi> را می‌بینید، آن را روشن کنید و <bdi>Add</bdi> را بزنید.</p>
    <button type="button" style="min-height:44px;padding:0 20px;text-decoration:underline">بستن راهنما</button>`;
  guide.querySelector('button').addEventListener('click', () => {
    guide.remove();
    try {
      localStorage.setItem(key, '1');
    } catch {
      /* Closed for this page. */
    }
  });
  document.body.prepend(guide);
})();
