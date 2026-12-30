// The board's service worker: it shows the morning brief when one is pushed, and opens the Inbox when it is tapped.
// It caches nothing and answers no request, so the board loads exactly as it does without it.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

self.addEventListener("push", (e) => {
  let m = {};
  try { m = e.data ? e.data.json() : {}; } catch { /* shown as a plain note below */ }
  const text = (v, max) => (typeof v === "string" ? v.slice(0, max) : "");
  const url = text(m.url, 200);
  e.waitUntil(self.registration.showNotification(text(m.title, 80) || "gh-board", {
    body: text(m.body, 400), tag: text(m.tag, 40) || undefined, icon: "/icon-192.png", badge: "/icon-192.png",
    data: { url: url.startsWith("/") && !url.startsWith("//") ? url : "/" },
  }));
});

// A tap opens the board, on the Inbox. Nothing is approved or merged from a notification.
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const url = new URL((e.notification.data && e.notification.data.url) || "/", self.location.origin).href;
  e.waitUntil((async () => {
    const open = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const c of open) { try { const page = (await c.navigate(url)) || c; return page.focus(); } catch { /* try the next, or a new one */ } }
    return self.clients.openWindow(url);
  })());
});
