// Offline app shell. __VERSION__ is replaced at build time so each build gets a fresh cache.
//
// Strategy: network first, cache as the offline fallback. GitHub Pages tells browsers to cache
// every file for 10 minutes, so all requests here bypass the browser's HTTP cache ("no-cache"
// revalidates with the server, which is cheap when nothing changed). That way, opening the app
// online always shows the newest deploy, and opening it offline still works from the cache.
const VERSION = "__VERSION__";
const CACHE = `tasks-${VERSION}`;
const SHELL = [
  "./",
  "./index.html",
  "./app.js",
  "./styles.css",
  "./manifest.webmanifest",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
];
// If the network has not answered after this long, show the cached copy instead of waiting.
const NETWORK_TIMEOUT_MS = 3000;

self.addEventListener("install", (e) => {
  e.waitUntil(
    caches
      .open(CACHE)
      // cache: "reload" skips the HTTP cache so a new build never stores an old file.
      .then((c) => Promise.all(SHELL.map((u) => c.add(new Request(u, { cache: "reload" })))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

function networkFirst(req) {
  return new Promise((resolve) => {
    const fromCache = () => caches.match(req, { ignoreSearch: true });
    const timer = setTimeout(() => {
      fromCache().then((hit) => hit && resolve(hit));
    }, NETWORK_TIMEOUT_MS);
    fetch(req.url, { cache: "no-cache" })
      .then((res) => {
        clearTimeout(timer);
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copy));
        }
        resolve(res);
      })
      .catch(() => {
        clearTimeout(timer);
        fromCache().then((hit) => resolve(hit || Response.error()));
      });
  });
}

// Same-origin GETs only. GitHub API calls are never intercepted.
self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  if (new URL(req.url).origin !== self.location.origin) return;
  e.respondWith(networkFirst(req));
});
