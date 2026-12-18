/* Offline support for the website copy (GitHub Pages). Only registered on https (see index.html), never in
   BipaDipa.exe or the iPad shell. Network first, so updates show at once when online; the saved copy is used
   when there is no connection. Drawings are not here: they live in IndexedDB on the device. */
const CACHE = 'bipadipa-app';
// Save the whole app on the very first visit (the page loads before this worker runs, so nothing else would be
// kept until the second visit): read index.html and keep every local script, stylesheet and icon it names.
self.addEventListener('install', (e) => e.waitUntil((async () => {
  const c = await caches.open(CACHE);
  const page = await fetch('./index.html', { cache: 'no-cache' });
  const html = await page.clone().text();
  await c.put('./index.html', page.clone());
  await c.put('./', page);
  const urls = [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map((m) => m[1]).filter((u) => !/^[a-z]+:|^\/\//i.test(u));
  await Promise.all([...new Set(urls)].map((u) => fetch(u, { cache: 'no-cache' }).then((r) => r.ok && c.put(u, r)).catch(() => {})));
  await self.skipWaiting();
})()));
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
/* Network first, but a slow or stuck connection waits at most WAIT ms before the saved copy is used (Luke, 2026-12-18:
   the iPad opened all black or white forever: with no time limit a stuck download kept the app from starting).
   Only a page visit falls back to index.html: a missing script given the page instead broke the start. */
const WAIT = 3000;
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  const saved = () => caches.match(req, { ignoreSearch: true }).then((hit) => hit || (req.mode === 'navigate' ? caches.match('./index.html') : undefined));
  e.respondWith(new Promise((resolve, reject) => {
    let done = false;
    const give = (res) => { if (!done && res) { done = true; resolve(res); } };
    const net = fetch(req, { cache: 'no-cache' }).then((res) => {
      if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); }
      return res;
    });
    const timer = setTimeout(() => saved().then(give), WAIT);
    net.then((res) => { clearTimeout(timer); give(res); }, () => {
      clearTimeout(timer);
      saved().then((hit) => { if (hit) give(hit); else if (!done) { done = true; reject(new Error('offline')); } });
    });
  }));
});
