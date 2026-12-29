importScripts('/worker-policy.js');

if (self.sanpayOfflineEnabled) {
  importScripts('/offline-worker.js');
} else {
  // Replace old registrations even with open tabs. No fetch handler or reload:
  // ongoing browser flows must not be interrupted.
  self.addEventListener('install', (event) => {
    event.waitUntil(self.skipWaiting());
  });
  self.addEventListener('activate', (event) => {
    event.waitUntil(
      (async () => {
        try {
          await caches.delete('sanpay-offline-v1');
        } finally {
          await self.registration.unregister();
        }
      })(),
    );
  });
}
