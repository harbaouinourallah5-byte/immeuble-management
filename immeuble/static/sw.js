"use strict";

const CACHE_NAME = "immeuble-v1";

const PUBLIC_SHELL = [
  "/login",
  "/login.js",
  "/common.js",
  "/style.css",
  "/manifest.webmanifest",
  "/icon-180.png",
  "/icon-192.png",
  "/icon-512.png",
];

const APP_SHELL = [
  "/",
  "/monthly",
  "/payments",
  "/kridi",
  "/masarif",
  "/reports",
  "/overview",
  "/settings",
  "/report.html",
  "/month.js",
  "/app.js",
  "/monthly.js",
  "/payments.js",
  "/kridi.js",
  "/masarif.js",
  "/reports.js",
  "/report.js",
  "/overview.js",
  "/settings.js",
  "/print.js",
];

async function cacheUrl(cache, url) {
  try {
    const res = await fetch(url, { credentials: "same-origin", cache: "reload" });
    if (res.ok && !res.redirected) {
      await cache.put(url, res);
    }
  } catch {
    // Ignore individual fetch errors during background warming.
  }
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => Promise.allSettled(PUBLIC_SHELL.map((u) => cacheUrl(cache, u))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "WARM_CACHE") {
    event.waitUntil(
      caches.open(CACHE_NAME).then((cache) =>
        Promise.allSettled([...PUBLIC_SHELL, ...APP_SHELL].map((u) => cacheUrl(cache, u)))
      )
    );
  }
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/api/") || url.pathname === "/sw.js") return;

  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);
    try {
      const res = await fetch(req);
      if (res && res.ok && !res.redirected) {
        cache.put(req, res.clone());
      }
      return res;
    } catch {
      const cached = (await cache.match(req)) || (await cache.match(url.pathname));
      if (cached) return cached;
      if (/^\/reports\/\d{4}-\d{2}$/.test(url.pathname)) {
        const reportShell = await cache.match("/report.html");
        if (reportShell) return reportShell;
      }
      return new Response("غير متصل بالإنترنت.", {
        status: 503,
        headers: { "Content-Type": "text/plain; charset=utf-8" },
      });
    }
  })());
});
