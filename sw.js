const CACHE_PREFIX = "atmacen-udi-lite-";
const CACHE_NAME = CACHE_PREFIX + "v4-offline-shell";
const APP_SHELL = [
  "./index.html",
  "./styles.css?v=3",
  "./app.js?v=2",
  "./udi-parser.mjs",
  "./scanner.mjs",
  "./scanner-worker.mjs",
  "./decode.mjs",
  "./vendor-zxing-library.mjs",
  "./vendor-ts-custom-error.mjs",
  "./manifest.webmanifest",
  "./branding/udi-scanner-64.png",
  "./branding/udi-scanner-192.png",
  "./branding/udi-scanner-512.png",
  "./branding/udi-scanner-maskable.png",
  "./branding/udi-scanner-180.png"
];
const shellUrls = new Set(APP_SHELL.map((path) => new URL(path, self.location).href));

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    await cache.addAll(APP_SHELL.map((path) => new Request(path, { cache: "reload" })));
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys
      .filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME)
      .map((key) => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  const isAppEntry = request.mode === "navigate" &&
    (url.href.split("?")[0] === new URL("./", self.location).href ||
     url.href.split("?")[0] === new URL("./index.html", self.location).href);
  if (!isAppEntry && !shellUrls.has(request.url)) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);
    return await cache.match(isAppEntry ? "./index.html" : request) || fetch(request);
  })());
});
