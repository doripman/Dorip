/* 도립 물구나무 훈련소 — 서비스 워커
   홈 화면에 앱처럼 설치되게 하고, 관리자에게 예약·취소 알림을 띄웁니다.
   캐시를 두지 않고 그때그때 받아오므로, 사이트를 고치면 바로 반영됩니다. */

const SW_VERSION = 'dorip-sw-v44';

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

/* ---------------------------------------------------------------- 푸시 알림 */
/* 서버(Supabase Edge Function)가 보낸 JSON 을 그대로 알림으로 띄웁니다.
   { title, body, url, tag } */
self.addEventListener('push', (event) => {
  let data = {};
  if (event.data) {
    try {
      data = event.data.json();
    } catch (err) {
      data = { body: event.data.text() };
    }
  }
  if (!data || typeof data !== 'object') data = {};

  const title = data.title || '도립 물구나무 훈련소';
  const options = {
    body: data.body || '',
    icon: 'icons/icon-192.png',
    badge: 'icons/icon-192.png',
    tag: data.tag || 'dorip-reservation',
    renotify: true,
    data: { url: data.url || './#/admin' }
  };

  event.waitUntil(self.registration.showNotification(title, options));
});

/* 알림을 누르면 관리자 화면(#/admin)을 엽니다. 이미 열려 있으면 그 창으로 갑니다. */
self.addEventListener('notificationclick', (event) => {
  event.notification.close();

  const scope = self.registration.scope || self.location.href;
  let target = scope;
  try {
    target = new URL((event.notification.data && event.notification.data.url) || './#/admin', scope).href;
  } catch (err) {
    target = scope;
  }

  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const client of windows) {
        if (client.url && client.url.indexOf(scope) === 0) {
          try {
            if ('navigate' in client) await client.navigate(target);
          } catch (err) { /* 이동이 막히면 포커스만 */ }
          if ('focus' in client) return client.focus();
        }
      }
      if (self.clients.openWindow) return self.clients.openWindow(target);
      return undefined;
    })()
  );
});

/* 브라우저가 구독을 갱신하면 알려 줍니다(아이폰에서 가끔 발생). */
self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const client of windows) {
        if (client.url && client.url.indexOf(self.registration.scope) === 0) {
          try { client.postMessage({ type: 'dorip:push-resubscribe' }); } catch (err) { /* 무시 */ }
        }
      }
    })()
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});

/* 버전 확인용 (콘솔에서 self.SW_VERSION 으로 확인) */
self.SW_VERSION = SW_VERSION;
