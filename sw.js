/* 도립 물구나무 훈련소 — 서비스 워커
   홈 화면에 앱처럼 설치되게 하기 위한 최소 설정입니다.
   캐시를 두지 않고 그때그때 받아오므로, 사이트를 고치면 바로 반영됩니다. */
self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(keys.map((key) => caches.delete(key)));
      await self.clients.claim();
    })()
  );
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  event.respondWith(fetch(event.request));
});
