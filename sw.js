// Only here so the page can be installed to the home screen. The app is live data,
// so nothing is served from a cache: every request goes to the network.
self.addEventListener("install", (e) => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", () => {});
