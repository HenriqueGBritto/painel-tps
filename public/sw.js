/* Service Worker do Painel TPS: cache apenas do shell estático e fontes.
   Chamadas /api/*, JSONs dinâmicos (changelog, tábuas de maré) e xlsx.full.min.js vão direto à rede. */
const CACHE_VERSION = "v2.6.1";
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

const isCodeAsset = pathname =>
  pathname === "/" ||
  pathname.endsWith(".html") ||
  pathname.endsWith(".js") ||
  pathname.endsWith(".css");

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

  // HTML, JS e CSS sempre vão à rede primeiro para nunca misturar HTML novo com script antigo em cache.
  if (request.mode === "navigate" || isCodeAsset(url.pathname)) {
    event.respondWith(
      fetch(request, { cache: "no-cache" }).then(response => {
        if (response.ok && response.type === "basic") {
          const copy = response.clone();
          caches.open(CACHE_NAME).then(cache => cache.put(url.pathname, copy));
        }
        return response;
      }).catch(() =>
        request.mode === "navigate"
          ? caches.match("/index.html")
          : caches.match(request, { ignoreSearch: true })
      )
    );
    return;
  }

  // Assets estáticos (fontes, ícones e logos SVG): cache-first com preenchimento sob demanda.
  event.respondWith(
    caches.match(request).then(cached => cached || fetch(request).then(response => {
      if (response.ok && response.type === "basic") {
        const copy = response.clone();
        caches.open(CACHE_NAME).then(cache => cache.put(request, copy));
      }
      return response;
    }))
  );
});
