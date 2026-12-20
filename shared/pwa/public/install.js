(() => {
  if (location.protocol === 'https:' && 'serviceWorker' in navigator) {
    navigator.serviceWorker
      .register('/sw.js', { updateViaCache: 'none' })
      .catch(() => console.warn('Offline support unavailable'));
  }

  const ua = navigator.userAgent;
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
