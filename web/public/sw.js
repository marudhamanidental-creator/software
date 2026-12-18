/*
 * Service worker: makes the clinic app installable and quick to open.
 * It stores ONLY the app's own program files (HTML shell, scripts, styles, icons).
 * Patient data and every /api/ request always go straight to the server and are never stored here.
 */
const VERSION = "mdc-v1-logo";
const SHELL = `${VERSION}-shell`;
const ASSETS = `${VERSION}-assets`;
const PRECACHE = ["/", "/manifest.webmanifest", "/favicon.png", "/brand/emblem.png", "/icons/icon-192.png", "/icons/apple-touch-icon.png", "/clinic-logo.png"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(SHELL).then((c) => c.addAll(PRECACHE)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (!k.startsWith(VERSION)) await caches.delete(k);
    await self.clients.claim();
  })());
});

async function trim(cacheName, max) {
  const c = await caches.open(cacheName);
  const keys = await c.keys();
  for (let i = 0; i < keys.length - max; i++) await c.delete(keys[i]);
}

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;            // fonts etc.: browser default
  if (url.pathname.startsWith("/api/")) return;                // never touch clinic data
  if (url.pathname === "/sw.js") return;

  // Page loads: always try the network first (so updates show at once); offline, open the saved app shell.
  if (req.mode === "navigate") {
    e.respondWith((async () => {
      try {
        const res = await fetch(req);
        if (res.ok && (res.headers.get("content-type") || "").includes("text/html")) {
          const copy = res.clone();
          caches.open(SHELL).then((c) => c.put("/", copy));
        }
        return res;
      } catch {
        return (await caches.match("/")) || new Response("Offline", { status: 503, headers: { "Content-Type": "text/plain" } });
      }
    })());
    return;
  }

  // Build files have unique names per version: serve from the cache, fetch once.
  if (url.pathname.startsWith("/assets/") || url.pathname.startsWith("/icons/")) {
    e.respondWith((async () => {
      const hit = await caches.match(req);
      if (hit) return hit;
      const res = await fetch(req);
      if (res.ok && !(res.headers.get("content-type") || "").includes("text/html")) {
        const copy = res.clone();
        caches.open(ASSETS).then((c) => c.put(req, copy)).then(() => trim(ASSETS, 120));
      }
      return res;
    })());
  }
});
