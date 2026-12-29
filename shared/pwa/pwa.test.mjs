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
    assert.ok(doc.querySelector('script[src="/install.js?v=44"]'));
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
      for (const file of [
        'sw.js',
        'worker-policy.js',
        'offline-worker.js',
        'install.js',
        'install.css',
        'offline.html',
      ])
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
  loadWorker(context, true);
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

function loadWorker(context, restore = false) {
  context.importScripts = (url) => {
    const source = publicFile(url.slice(1));
    runInNewContext(
      restore && url === '/worker-policy.js'
        ? source.replace('Enabled = false', 'Enabled = true')
        : source,
      context,
    );
  };
  runInNewContext(publicFile('sw.js'), context);
}

test('retirement skips waiting, clears only the old cache and unregisters', async () => {
  const events = {};
  const actions = [];
  loadWorker({
    self: {
      addEventListener: (name, fn) => (events[name] = fn),
      skipWaiting: async () => actions.push('skip'),
      registration: { unregister: async () => actions.push('unregister') },
    },
    caches: { delete: async (name) => actions.push(name) },
  });
  assert.equal(events.fetch, undefined);
  for (const phase of ['install', 'activate']) {
    let pending;
    events[phase]({ waitUntil: (promise) => (pending = promise) });
    await pending;
  }
  assert.deepEqual(actions, ['skip', 'sanpay-offline-v1', 'unregister']);
});

test('disabled policy updates only our old registration, restored policy registers', async () => {
  const origin = 'https://store.sanpai.ir';
  for (const [script, restore, expected] of [
    [null, false, []],
    ['/other.js', false, []],
    ['/sw.js', false, ['update']],
    [null, true, ['/sw.js', 'none']],
  ]) {
    const calls = [];
    const context = {
      self: {},
      location: { protocol: 'https:', origin },
      document: { documentElement: { dataset: { installedLaunch: 'true' } } },
      navigator: {
        serviceWorker: {
          getRegistration: async () =>
            script && {
              scope: origin + '/',
              active: { scriptURL: origin + script },
              update: async () => calls.push('update'),
            },
          register: async (url, options) =>
            calls.push(url, options.updateViaCache),
        },
      },
    };
    const policy = publicFile('worker-policy.js');
    runInNewContext(
      restore ? policy.replace('Enabled = false', 'Enabled = true') : policy,
      context,
    );
    runInNewContext(publicFile('install.js'), context);
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(calls, expected);
  }
});

function android(
  app,
  { native = false, standalone = false, referrer, path = '/' } = {},
) {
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
    value:
      'Mozilla/5.0 (Linux; Android 14) Chrome/130 Mobile Safari/537.36' +
      (native ? ' SanpayNative/1.0.29' : ''),
  });
  Object.defineProperty(doc, 'currentScript', {
    value: doc.querySelector('script[src="/install.js?v=44"]'),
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
    app + ' Android banner uses only the correct APK and persistent close',
    () => {
      const { window, doc, banner, run } = android(app);
      assert.ok(doc.querySelector('link[href="/install.css"]'));
      assert.equal(banner().dir, 'rtl');
      assert.equal(banner().querySelector('strong').textContent, title);
      assert.equal(
        banner().querySelector('a').href,
        'https://github.com/mojtabanpe/sanpay-monorepo/releases/download/android-v1.0.29/sanpay-' +
          file +
          '.apk',
      );
      assert.equal(banner().querySelectorAll('button').length, 1);
      assert.equal(banner().querySelectorAll('a').length, 1);
      assert.doesNotMatch(
        banner().textContent,
        /نصب اپ|سه‌نقطه|Add to Home Screen/,
      );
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
        { native: true },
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

test('Android never requests browser installation and hides an empty banner', () => {
  const { window, doc, banner, run } = android('app', { path: '/login' });
  assert.doesNotMatch(
    publicFile('install.js'),
    /beforeinstallprompt|appinstalled/,
  );
  banner().remove();
  doc.currentScript.removeAttribute('data-apk');
  run();
  assert.equal(banner(), null);
  window.close();
});

for (const [app, start] of [
  ['app', '/home'],
  ['store', '/'],
]) {
  const index = read(
    process.env.PWA_DIST
      ? '../../dist/apps/' + app + '/browser/index.html'
      : '../../apps/' + app + '/src/index.html',
  );
  const origin =
    app === 'app' ? 'https://sanpai.ir' : 'https://store.sanpai.ir';
  test(
    app +
      ' old worker retrieves the new shell online over the old offline cache',
    async () => {
      const events = {};
      let connected = false;
      const context = {
        self: {
          location: { origin },
          addEventListener: (name, fn) => (events[name] = fn),
        },
        URL,
        Response,
        caches: {
          open: async () => ({
            match: async () => new Response(publicFile('offline.html')),
          }),
        },
        fetch: async (request, options) => {
          assert.equal(options.cache, 'no-store');
          if (!connected) throw Error('offline');
          return new Response(index);
        },
      };
      runInNewContext(publicFile('offline-worker.js'), context);
      const launch = async () => {
        let response;
        events.fetch({
          request: { mode: 'navigate', method: 'GET', url: origin + start },
          respondWith: (p) => (response = p),
        });
        return (await response).text();
      };
      assert.match(await launch(), /sanpay-offline/);
      connected = true;
      assert.match(await launch(), /installed-launch/);
    },
  );
  for (const [name, blank, mode, referrer] of [
    ['Flutter 1.0.29', true],
    ['PWA', true, 'standalone'],
    ['iOS', true],
    ['TWA', true, 'browser', 'android-app://ir.sanpai.' + app + '/'],
    [
      'unrelated',
      false,
      'browser',
      'android-app://ir.sanpai.' + app + '.other/',
    ],
    ['mobile', false, 'browser'],
    ['desktop', false, 'fullscreen'],
  ]) {
    test(app + ' ' + name, async () => {
      const { window } = new JSDOM(
        index.replace(/<style\b[^>]*>[\s\S]*?<\/style>/g, (css) =>
          css.includes('data-installed-launch') ? css : '',
        ),
        { url: origin + start, referrer, runScripts: 'outside-only' },
      );
      const doc = window.document;
      window.matchMedia = (query) => ({
        matches: query.includes('(display-mode: ' + mode + ')'),
      });
      Object.defineProperty(window.navigator, 'standalone', {
        value: name === 'iOS',
      });
      Object.defineProperty(window.navigator, 'userAgent', {
        value:
          name === 'Flutter 1.0.29'
            ? 'Android SanpayNative/1.0.29'
            : name === 'desktop'
              ? 'Chrome'
              : 'Android',
      });
      window.eval(doc.querySelector('#installed-launch').textContent);
      assert.equal(
        doc.documentElement.dataset.installedLaunch === 'true',
        blank,
      );
      assert.equal(window.getComputedStyle(doc.body).display === 'none', blank);
      if (blank) {
        assert.equal(
          window.getComputedStyle(doc.documentElement).backgroundColor,
          'rgb(255, 255, 255)',
        );
        window.eval(publicFile('worker-policy.js'));
        window.eval(publicFile('install.js'));
        await new Promise((resolve) =>
          window.addEventListener('DOMContentLoaded', resolve),
        );
        assert.equal(doc.body.innerHTML, '');
      }
      assert.equal(window.location.href, origin + start);
      window.close();
    });
  }
}
