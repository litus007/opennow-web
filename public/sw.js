/*
 * Minimal service worker for the installed app.
 *
 * It only intercepts top-level navigations on this origin. API calls, WebSocket
 * upgrades and every other request keep their normal path untouched; nothing is
 * cached from /api. The only cached asset is the waiting page shown while the
 * server boots, so a cold Render instance never looks like a blank tab.
 */
const CACHE = "litsnow-shell-v6";
const WAITING_PAGE = "/offline.html";
const PRECACHE = [WAITING_PAGE, "/offline.js", "/litsnow-mark-192.png", "/manifest.webmanifest"];
const NAVIGATION_TIMEOUT_MS = 5000;

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      // "reload" skips the HTTP cache: static assets are served with max-age, so a
      // plain addAll() would keep an outdated waiting page forever.
      await Promise.all(
        PRECACHE.map(async (url) => {
          try {
            const response = await fetch(new Request(url, { cache: "reload" }));
            if (response.ok) await cache.put(url, response);
          } catch {
            // A missing asset must not break the install.
          }
        }),
      );
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await Promise.all(names.filter((name) => name !== CACHE).map((name) => caches.delete(name)));
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  // Documents only: assets, API responses and sockets use the default handling.
  if (request.mode !== "navigate") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/api/")) return;

  event.respondWith(loadDocument(request));
});

async function loadDocument(request) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), NAVIGATION_TIMEOUT_MS);
  try {
    const response = await fetch(request, { signal: controller.signal });
    clearTimeout(timer);
    // A starting Render instance answers 502/503 before the app exists.
    if (response.status >= 500) return waitingPage();
    return response;
  } catch {
    clearTimeout(timer);
    return waitingPage();
  }
}

async function waitingPage() {
  const cache = await caches.open(CACHE);
  const cached = await cache.match(WAITING_PAGE);
  if (cached) return cached;
  return new Response("Litsnow is starting", {
    status: 503,
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
  });
}
