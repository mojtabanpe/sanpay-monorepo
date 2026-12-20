// Each deployment has its own origin. Never store a user's request or response.
const CACHE = 'sanpay-offline-v1';
const OFFLINE = '/offline.html';

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const response = await fetch(OFFLINE, {
        credentials: 'omit',
        redirect: 'error',
        cache: 'no-store',
      });
      // Reject SPA fallbacks, including index.html returned with HTTP 200.
      if (
        !response.ok ||
        !response.headers.get('content-type')?.includes('text/html') ||
        !(await response.clone().text()).includes('<main id="sanpay-offline">')
      ) {
        throw new Error('Missing offline page');
      }
      const cache = await caches.open(CACHE);
      await cache.put(OFFLINE, response);
    })(),
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET' || request.mode !== 'navigate') return;
  const url = new URL(request.url);
  // Only top-level app entry points. API, auth and payment flows bypass this worker.
  if (
    url.origin !== self.location.origin ||
    url.search ||
    !['/', '/home'].includes(url.pathname)
  )
    return;
  event.respondWith(
    fetch(request, { cache: 'no-store' }).catch(async () => {
      const cache = await caches.open(CACHE);
      return (await cache.match(OFFLINE)) || Response.error();
    }),
  );
});
