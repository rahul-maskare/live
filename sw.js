/* Service worker: caches the app shell + CDN libraries so repeat visits load instantly.
   Bump V whenever you upload new versions of the files. */
const V = "p2p-v5", SHELL = ["./", "index.html", "style.css", "app.js", "links.js", "config.js", "net.js", "admin.js", "manifest.webmanifest", "icon-192.png", "icon-512.png"];
self.addEventListener("install", (e) => e.waitUntil(caches.open(V).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())));
self.addEventListener("activate", (e) => e.waitUntil(caches.keys().then((k) => Promise.all(k.filter((x) => x !== V).map((x) => caches.delete(x)))).then(() => self.clients.claim())));
self.addEventListener("fetch", (e) => {
  const r = e.request, u = new URL(r.url);
  if (r.method !== "GET" || !(u.origin === location.origin || /cdn\.jsdelivr\.net|cdnjs\.cloudflare\.com/.test(u.host))) return;
  e.respondWith(caches.match(r).then((hit) => { // stale-while-revalidate
    const net = fetch(r).then((res) => { if (res && (res.ok || res.type === "opaque")) { const cp = res.clone(); caches.open(V).then((c) => c.put(r, cp)); } return res; }).catch(() => hit);
    return hit || net;
  }));
});
