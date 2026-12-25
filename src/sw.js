// Offline cache. FILES and VERSION are filled in by vite.config.ts.
// Networks (models/) live in their own cache, so an app update does not download them again.
const VERSION = '__VERSION__';
const FILES = __FILES__;
const MODELS = 'skat-models-__MODELS__';
const APP = `skat-app-${VERSION}`;

self.addEventListener('install', (event) => {
  self.skipWaiting(); // the page switches over between two deals
  event.waitUntil(
    (async () => {
      const app = await caches.open(APP);
      await app.addAll(FILES.filter((f) => !f.startsWith('models/')).map((f) => new Request(f, { cache: 'no-cache' })));
      const models = await caches.open(MODELS);
      for (const f of FILES.filter((x) => x.startsWith('models/'))) if (!(await models.match(f))) await models.add(f);
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) if (key.startsWith('skat-') && key !== APP && key !== MODELS) await caches.delete(key);
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET' || new URL(event.request.url).origin !== location.origin) return;
  event.respondWith(
    (async () => {
      const key = event.request.mode === 'navigate' ? './' : event.request;
      const hit = (await (await caches.open(APP)).match(key)) ?? (await (await caches.open(MODELS)).match(key));
      return hit ?? fetch(event.request);
    })(),
  );
});
