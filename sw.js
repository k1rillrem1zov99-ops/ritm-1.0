/* Ритм — офлайн-кэш файлов прототипа.
   Личные данные остаются в localStorage. Наружу они не уходят: при включённом
   AI короткий контекст отправляется только локальной Ollama на 127.0.0.1. */
const CACHE_NAME = 'ritm-assistant-v18';
const APP_FILES = [
  './',
  './index.html',
  './styles.css?v=18',
  './app.js?v=18',
  './manifest.webmanifest',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './fonts/manrope-variable.ttf',
  './fonts/lora-variable.ttf'
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => cache.addAll(APP_FILES))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(
        keys.filter(key => key !== CACHE_NAME).map(key => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // Сначала сеть, при недоступности — сохранённая копия приложения.
  event.respondWith(
    fetch(request)
      .then(response => {
        if (response && response.ok) {
          const copy = response.clone();
          caches.open(CACHE_NAME).then(cache => cache.put(request, copy));
        }
        return response;
      })
      .catch(async () => {
        const cached = await caches.match(request);
        if (cached) return cached;
        if (request.mode === 'navigate') return caches.match('./index.html');
        return new Response('Ресурс недоступен офлайн', { status: 503 });
      })
  );
});

self.addEventListener('message', event => {
  const data = event.data || {};
  if (data.type === 'sync-url' && typeof data.url === 'string') {
    event.waitUntil(
      caches.open('ritm-sync-url').then(cache =>
        cache.put('/__sync-url', new Response(data.url, { headers: { 'Content-Type': 'text/plain' } }))
      )
    );
  }
});

async function syncBaseFromCache() {
  try {
    const cache = await caches.open('ritm-sync-url');
    const response = await cache.match('/__sync-url');
    if (response) return (await response.text()).replace(/\/+$/, '');
  } catch (error) {
    // Кэш недоступен — используем адрес приложения.
  }
  return '';
}

self.addEventListener('push', event => {
  event.waitUntil((async () => {
    let items = [];
    try {
      const base = await syncBaseFromCache();
      const response = await fetch(base ? base + '/api/reminders' : './api/reminders', { cache: 'no-store' });
      if (response.ok) items = await response.json();
    } catch (error) {
      // Сервер недоступен — покажем общее напоминание.
    }
    if (!Array.isArray(items) || !items.length) {
      items = [{ title: 'Ритм', body: 'Откройте приложение, чтобы посмотреть план.', tag: 'ritm-generic' }];
    }
    await Promise.all(items.map(item => self.registration.showNotification(item.title, {
      body: item.body,
      tag: item.tag,
      icon: 'icons/icon-192.png',
      badge: 'icons/icon-192.png',
      data: { url: './#today' }
    })));
  })());
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(clients => {
      const existing = clients.find(client => 'focus' in client);
      if (existing) {
        existing.navigate('./#today');
        return existing.focus();
      }
      return self.clients.openWindow('./#today');
    })
  );
});
