/* Service Worker do Painel TPS: cache apenas do shell estático e fontes.
   Chamadas /api/*, JSONs dinâmicos (changelog, tábuas de maré) e xlsx.full.min.js vão direto à rede. */
const CACHE_VERSION = "v2.6.0";
const CACHE_NAME = `painel-tps-shell-${CACHE_VERSION}`;

const SHELL_ASSETS = [
  "/",
  "/index.html",
  "/manifest.webmanifest",
  "/favicon.svg",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/icons/apple-touch-icon.png",
  "/logo-triunfo-branco.svg",
  "/logo-triunfo-horizontal-cor.svg",
  "/brand.css",
  "/styles.css",
  "/discharge.css",
  "/sof.css",
  "/navigation.css",
  "/insights.css",
  "/team.css",
  "/auth.css",
  "/alerts.css",
  "/purchases.css",
  "/road.css",
  "/auth.js",
  "/metrics.js",
  "/sof-core.js",
  "/url-state.js",
  "/shifts.js",
  "/team-schedule.js",
  "/team.js",
  "/production.js",
  "/discharge.js",
  "/sof.js",
  "/purchases-core.js",
  "/purchases.js",
  "/access-admin.js",
  "/alerts.js",
  "/road-core.js",
  "/road.js",
  "/app.js",
  "/export.js",
  "/fonts/din-bold.woff2",
  "/fonts/din-medium.woff2",
  "/fonts/din-regular.woff2",
  "/fonts/poppins-medium.woff2",
  "/fonts/poppins-regular.woff2",
  "/fonts/poppins-semibold.woff2"
];

self.addEventListener("install", event => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => cache.addAll(SHELL_ASSETS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(key => key !== CACHE_NAME).map(key => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", event => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // Dados dinâmicos, Service Worker, JSONs (changelog/marés) e biblioteca sob demanda vão direto à rede.
  if (
    url.pathname.startsWith("/api/") ||
    url.pathname === "/sw.js" ||
    url.pathname === "/xlsx.full.min.js" ||
    url.pathname.endsWith(".json")
  ) {
    return;
  }

  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request).catch(() => caches.match("/index.html"))
    );
    return;
  }

  if (url.pathname.startsWith("/fonts/") && url.pathname.endsWith(".woff2")) {
    event.respondWith(
      caches.match(request).then(cached => cached || fetch(request).then(response => {
        if (response.ok && response.type === "basic") {
          const copy = response.clone();
          caches.open(CACHE_NAME).then(cache => cache.put(request, copy));
        }
        return response;
      }))
    );
    return;
  }

  event.respondWith(
    caches.match(request).then(cached => {
      const refresh = fetch(request).then(response => {
        if (response.ok && response.type === "basic") {
          const copy = response.clone();
          caches.open(CACHE_NAME).then(cache => cache.put(request, copy));
        }
        return response;
      }).catch(() => cached);
      return cached || refresh;
    })
  );
});
