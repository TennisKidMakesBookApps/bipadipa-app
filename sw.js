/* Offline support for the website copy (GitHub Pages). Only registered on https (see index.html), never in
   BipaDipa.exe or the iPad shell. Network first, so updates show at once when online; the saved copy is used
   when there is no connection. Drawings are not here: they live in IndexedDB on the device. */
const CACHE = 'bipadipa-app';
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  e.respondWith(
    fetch(req, { cache: 'no-cache' }).then((res) => {
      if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); }
      return res;
    }).catch(() => caches.match(req, { ignoreSearch: true }).then((hit) => hit || caches.match('./index.html')))
  );
});
