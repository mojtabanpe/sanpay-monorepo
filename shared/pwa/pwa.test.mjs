import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { JSDOM } from 'jsdom';

const read = (file) => readFileSync(new URL(file, import.meta.url), 'utf8');
const publicFile = (file) => read('public/' + file);
const safari =
  'Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1';

for (const [app, title, origin, start] of [
  ['app', 'صنعت‌پی', 'https://sanpai.ir', '/home'],
  ['store', 'صنعت‌پی فروشگاه', 'https://store.sanpai.ir', '/'],
]) {
  const root = process.env.PWA_DIST
    ? '../../dist/apps/' + app + '/browser/'
    : '../../apps/' + app + '/public/';
  test(app + ' installation metadata and PNG headers', () => {
    const index = read(
      root + (process.env.PWA_DIST ? 'index.html' : '../src/index.html'),
    );
    const doc = JSDOM.fragment(index);
    const manifest = JSON.parse(read(root + 'manifest.webmanifest'));
    assert.equal(manifest.name, title);
    assert.equal(manifest.short_name, title);
    assert.equal(manifest.start_url, start);
    assert.equal(manifest.id, '/' + app);
    assert.equal(new URL(manifest.scope, origin).href, origin + '/');
    assert.equal(manifest.dir, 'rtl');
    assert.equal(manifest.lang, 'fa');
    assert.equal(manifest.display, 'standalone');
    for (const color of [manifest.background_color, manifest.theme_color])
      assert.match(color, /^#[a-f0-9]{6}$/i);
    const meta = (name) =>
      doc.querySelector('meta[name="' + name + '"]').content;
    assert.equal(meta('apple-mobile-web-app-title'), title);
    assert.equal(meta('apple-mobile-web-app-capable'), 'yes');
    assert.equal(meta('mobile-web-app-capable'), 'yes');
    assert.ok(meta('apple-mobile-web-app-status-bar-style'));
    assert.match(meta('viewport'), /viewport-fit=cover/);
    assert.equal(
      doc.querySelector('link[rel=manifest]').href,
      '/manifest.webmanifest',
    );
    assert.ok(doc.querySelector('script[src="/install.js"]'));
    assert.deepEqual(
      manifest.icons.map((icon) => icon.sizes),
      ['192x192', '512x512', '512x512'],
    );
    assert.equal(manifest.icons[2].purpose, 'maskable');
    for (const { src, sizes } of [
      ...manifest.icons,
      {
        src: doc.querySelector('link[rel=apple-touch-icon]').href,
        sizes: '180x180',
      },
    ]) {
      const png = readFileSync(new URL(root + src.slice(1), import.meta.url));
      assert.equal(png.toString('hex', 0, 8), '89504e470d0a1a0a');
      assert.equal(png.readUInt32BE(16) + 'x' + png.readUInt32BE(20), sizes);
    }
    if (process.env.PWA_DIST)
      for (const file of ['sw.js', 'install.js', 'install.css', 'offline.html'])
        assert.equal(read(root + file), publicFile(file));
  });
  test(app + ' Safari install help closes persistently', () => {
    const { window } = new JSDOM('', {
      url: origin + start,
      runScripts: 'outside-only',
    });
    window.matchMedia = () => ({ matches: false });
    Object.defineProperty(window.navigator, 'userAgent', { value: safari });
    window.eval(publicFile('install.js'));
    assert.match(window.document.body.textContent, /Open as Web App/);
    window.document.querySelector('button').click();
    window.eval(publicFile('install.js'));
    assert.equal(window.document.querySelector('aside'), null);
    window.close();
  });
}

test('do not prompt in installed apps, other browsers or return flows', () => {
  for (const [ua, standalone, path] of [
    [safari, true, '/'],
    [safari + ' CriOS/133', false, '/'],
    ['Android', true, '/'],
    [safari, false, '/upg/1/result'],
  ]) {
    const { window } = new JSDOM('', {
      url: 'https://sanpai.ir' + path,
      runScripts: 'outside-only',
    });
    window.matchMedia = () => ({ matches: standalone });
    Object.defineProperty(window.navigator, 'userAgent', { value: ua });
    window.eval(publicFile('install.js'));
    assert.equal(window.document.querySelector('aside'), null);
    window.close();
  }
});

test('only anonymous offline document is cached; sensitive traffic bypasses worker', async () => {
  const origin = 'https://sanpai.ir';
  const events = {};
  const saved = new Map();
  let html = '<html>SPA</html>';
  const context = {
    self: {
      location: { origin },
      addEventListener: (name, fn) => (events[name] = fn),
    },
    caches: {
      open: async () => ({
        put: (key, value) => saved.set(key, value),
        match: (key) => saved.get(key),
      }),
    },
    URL,
    Response,
    fetch: async (path, options) => {
      assert.equal(path, '/offline.html');
      assert.equal(options.credentials, 'omit');
      assert.equal(options.redirect, 'error');
      return new Response(html, { headers: { 'content-type': 'text/html' } });
    },
  };
  runInNewContext(publicFile('sw.js'), context);
  const install = () => {
    let pending;
    events.install({
      waitUntil: (promise) => {
        pending = promise;
      },
    });
    return pending;
  };
  await assert.rejects(install(), /Missing offline/);
  assert.equal(saved.size, 0);
  html = publicFile('offline.html');
  await install();
  const visit = (path, method = 'GET', mode = 'navigate') => {
    let result;
    events.fetch({
      request: { url: new URL(path, origin).href, method, mode },
      respondWith: (p) => (result = p),
    });
    return result;
  };
  for (const path of [
    '/api/otp',
    '/api/upg/callback/x',
    '/login',
    '/otp',
    '/payments',
    '/merchant-payment',
    '/upg/2/result',
    '/qr',
    '/account',
    '/profile',
    '/?code=1',
    'https://other.invalid/',
  ])
    assert.equal(visit(path), undefined);
  assert.equal(visit('/', 'POST'), undefined);
  assert.equal(visit('/', 'GET', 'cors'), undefined);
  context.fetch = async () => new Response('online');
  assert.equal(await (await visit('/')).text(), 'online');
  context.fetch = async () => {
    throw new Error('offline');
  };
  assert.equal(await (await visit('/home')).text(), html);
  assert.deepEqual([...saved.keys()], ['/offline.html']);
});

test('registers the worker over HTTPS even when already installed', () => {
  const calls = [];
  runInNewContext(publicFile('install.js'), {
    location: { protocol: 'https:' },
    navigator: {
      userAgent: safari,
      standalone: true,
      serviceWorker: {
        register: async (url, options) =>
          calls.push([url, options.updateViaCache]),
      },
    },
  });
  assert.deepEqual(calls, [['/sw.js', 'none']]);
});

function android(app, { standalone = false, referrer, path = '/' } = {}) {
  const root = process.env.PWA_DIST
    ? '../../dist/apps/' + app + '/browser/'
    : '../../apps/' + app + '/public/';
  const index = read(
    root + (process.env.PWA_DIST ? 'index.html' : '../src/index.html'),
  );
  const host = app === 'app' ? 'sanpai.ir' : 'store.sanpai.ir';
  const { window } = new JSDOM(
    index.replace(/<style\b[^>]*>[\s\S]*?<\/style>/g, ''),
    {
      url: 'https://' + host + path,
      referrer,
      runScripts: 'outside-only',
    },
  );
  const doc = window.document;
  window.matchMedia = () => ({ matches: standalone });
  Object.defineProperty(window.navigator, 'userAgent', {
    value: 'Mozilla/5.0 (Linux; Android 14) Chrome/130 Mobile Safari/537.36',
  });
  Object.defineProperty(doc, 'currentScript', {
    value: doc.querySelector('script[src="/install.js"]'),
  });
  const run = () => window.eval(publicFile('install.js'));
  run();
  return {
    window,
    doc,
    run,
    banner: () => doc.querySelector('.sp-android-install'),
  };
}

for (const [app, title, file] of [
  ['app', 'صنعت‌پی', 'employee'],
  ['store', 'صنعت‌پی فروشگاه', 'store'],
]) {
  test(
    app + ' Android banner uses correct APK, fallback and persistent close',
    () => {
      const { window, doc, banner, run } = android(app);
      assert.ok(doc.querySelector('link[href="/install.css"]'));
      assert.equal(banner().dir, 'rtl');
      assert.equal(banner().querySelector('strong').textContent, title);
      assert.equal(
        banner().querySelector('a').href,
        'https://github.com/mojtabanpe/sanpay-monorepo/releases/download/android-v1.0.26/sanpay-' +
          file +
          '.apk',
      );
      assert.ok(banner().querySelector('p').hidden);
      banner().querySelector('.sp-install-open').click();
      assert.equal(banner().querySelector('p').hidden, false);
      banner().querySelector('.sp-install-close').click();
      run();
      assert.equal(banner(), null);
      const event = new window.Event('beforeinstallprompt', {
        cancelable: true,
      });
      assert.ok(window.dispatchEvent(event));
      window.close();
    },
  );
  test(
    app + ' Android standalone, TWA and payment return hide the banner',
    () => {
      for (const options of [
        { standalone: true },
        { referrer: 'android-app://ir.sanpai.' + app + '/' },
        { path: '/upg/token/result' },
      ]) {
        const { window, banner } = android(app, options);
        assert.equal(banner(), null);
        window.close();
      }
    },
  );
}

test('Android install prompts once per event and hides on installation', async () => {
  const { window, banner } = android('app', { path: '/login' });
  let calls = 0;
  const event = new window.Event('beforeinstallprompt', { cancelable: true });
  event.prompt = async () => {
    calls++;
  };
  event.userChoice = Promise.resolve({ outcome: 'dismissed' });
  window.dispatchEvent(event);
  assert.ok(event.defaultPrevented);
  assert.equal(calls, 0);
  const button = banner().querySelector('.sp-install-open');
  button.click();
  await new Promise((resolve) => setImmediate(resolve));
  button.click();
  assert.equal(calls, 1);
  assert.equal(banner().querySelector('p').hidden, false);
  window.dispatchEvent(new window.Event('appinstalled'));
  assert.equal(banner(), null);
  window.close();
});
