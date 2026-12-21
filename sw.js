/* 도립 물구나무 훈련소 — 서비스 워커
   홈 화면에 앱처럼 설치되게 하고, 관리자에게 예약·취소 알림을 띄웁니다.
   캐시를 두지 않고 그때그때 받아오므로, 사이트를 고치면 바로 반영됩니다. */

const SW_VERSION = 'dorip-sw-v80';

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

/* ------------------------------------------------------------ 앱 아이콘 배지 */
/* 홈 화면 앱 아이콘에 안 읽은 알림 수를 표시합니다(Badging API).
   서비스 워커는 살아 있는 동안만 값을 들고 있을 수 없으므로,
   IndexedDB('dorip-badge-db' > 'meta' > 'count')에 누적 수를 저장합니다.
   배지를 못 쓰는 브라우저(구형 iOS 등)에서는 조용히 넘어갑니다. */
const BADGE_DB = 'dorip-badge-db';
const BADGE_STORE = 'meta';
const BADGE_KEY = 'count';

function badgeDbOpen() {
  return new Promise((resolve, reject) => {
    if (!self.indexedDB) return reject(new Error('no indexedDB'));
    const req = self.indexedDB.open(BADGE_DB, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(BADGE_STORE)) db.createObjectStore(BADGE_STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('badge db open failed'));
    req.onblocked = () => reject(new Error('badge db blocked'));
  });
}

function badgeCountGet() {
  return badgeDbOpen().then((db) => new Promise((resolve, reject) => {
    const tx = db.transaction(BADGE_STORE, 'readonly');
    const req = tx.objectStore(BADGE_STORE).get(BADGE_KEY);
    req.onsuccess = () => resolve(Number(req.result) || 0);
    req.onerror = () => reject(req.error || new Error('badge get failed'));
  }));
}

function badgeCountSet(value) {
  return badgeDbOpen().then((db) => new Promise((resolve, reject) => {
    const tx = db.transaction(BADGE_STORE, 'readwrite');
    tx.objectStore(BADGE_STORE).put(Number(value) || 0, BADGE_KEY);
    tx.oncomplete = () => resolve(Number(value) || 0);
    tx.onerror = () => reject(tx.error || new Error('badge set failed'));
    tx.onabort = () => reject(tx.error || new Error('badge set aborted'));
  }));
}

/* 브라우저에 배지 숫자를 반영합니다. 실패해도 알림 표시는 막지 않습니다. */
function applyAppBadge(count) {
  const n = Number(count) || 0;
  try {
    if (self.navigator && typeof self.navigator.setAppBadge === 'function') {
      return Promise.resolve(self.navigator.setAppBadge(n)).catch(() => {});
    }
    if (self.registration && typeof self.registration.setAppBadge === 'function') {
      return Promise.resolve(self.registration.setAppBadge(n)).catch(() => {});
    }
  } catch (err) { /* 배지 미지원 */ }
  return Promise.resolve();
}

function clearAppBadge() {
  try {
    if (self.navigator && typeof self.navigator.clearAppBadge === 'function') {
      return Promise.resolve(self.navigator.clearAppBadge()).catch(() => {});
    }
    if (self.registration && typeof self.registration.clearAppBadge === 'function') {
      return Promise.resolve(self.registration.clearAppBadge()).catch(() => {});
    }
  } catch (err) { /* 배지 미지원 */ }
  return Promise.resolve();
}

/* 새 알림 → 저장된 수 +1, 아이콘 배지 갱신 */
function badgeIncrement() {
  return badgeCountGet()
    .then((count) => badgeCountSet(count + 1))
    .catch(() => badgeCountSet(1).catch(() => 1))
    .then((count) => applyAppBadge(count).then(() => count))
    .catch(() => applyAppBadge(1));
}

/* 알림을 읽음 → 수를 0으로, 아이콘 배지 지우기 */
function badgeReset() {
  return badgeCountSet(0)
    .catch(() => 0)
    .then(() => clearAppBadge())
    .catch(() => {});
}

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

  event.waitUntil(
    (async () => {
      try {
        await self.registration.showNotification(title, options);
      } finally {
        /* 알림이 떠 있는지와 무관하게 배지 수는 올려 둡니다(실패해도 무시). */
        await badgeIncrement();
      }
    })()
  );
});

/* 알림을 누르면 알림에 담긴 목적지로 갑니다.
     예약 알림  : ./#/admin?tab=schedule&date=2026-12-22&hour=10&minute=0&name=장혜경&event=booked
     회원가입   : ./#/admin?tab=members&filter=pending&name=김신청&email=new@example.com
   앱이 닫혀 있으면 그 주소로 창을 열고(openWindow),
   이미 열려 있으면 화면 쪽에 주소를 알려 주고(postMessage) 그 주소로 옮긴 뒤(navigate) 앞으로 가져옵니다. */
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
      await badgeReset();
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const client of windows) {
        if (!client.url || client.url.indexOf(scope) !== 0) continue;
        /* 1) 먼저 열린 창을 앞으로 가져옵니다. iOS 홈 화면 앱은 focus() 가 없거나 실패할 수 있어
              결과를 기다리지 않고 try/catch 로 감쌉니다(실패해도 아래 이동은 계속합니다). */
        let focusDone = null;
        try {
          if (typeof client.focus === 'function') {
            focusDone = Promise.resolve(client.focus()).catch(() => {});
          }
        } catch (err) { focusDone = null; }
        /* 2) 열려 있는 앱 화면에 목적지 주소를 알려 줍니다(이미 그 주소여도 화면이 탭·날짜를 바꿉니다). */
        try { client.postMessage({ type: 'dorip:notification-route', url: target }); } catch (err) { /* 무시 */ }
        /* 3) 주소가 다를 때만 이동합니다. 같은 주소면 새로고침 없이 화면만 바뀝니다. */
        if (client.url !== target) {
          try {
            if (typeof client.navigate === 'function') await client.navigate(target);
          } catch (err) { /* 이동이 막히면 포커스만 */ }
        }
        if (focusDone) { try { await focusDone; } catch (err) { /* 무시 */ } }
        return undefined;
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
  if (!event.data) return;
  if (event.data.type === 'SKIP_WAITING') self.skipWaiting();
  /* 앱을 열었을 때 화면 쪽에서 보내는 '배지 지우기' */
  if (event.data.type === 'CLEAR_BADGE') event.waitUntil(badgeReset());
});

/* 버전 확인용 (콘솔에서 self.SW_VERSION 으로 확인) */
self.SW_VERSION = SW_VERSION;
