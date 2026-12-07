// Runs in the browser apart from any page, so that a notification can be
// shown while Clank is closed. The server sends one for each alert that
// would raise a banner on a display, and for an alarm or timer that rings
// (desk_display/push.py). It shows what it is sent and nothing else.

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
  let told = {};
  try {
    told = event.data.json();
  } catch {
    // Something that is not ours: shown as a bare notice, since a push that
    // shows nothing is counted against the page.
  }
  event.waitUntil(
    self.registration.showNotification(String(told.title || "Clank"), {
      body: String(told.body || ""),
      tag: told.tag ? String(told.tag) : undefined,
      icon: "/client/icon-180.png",
      data: { dashboard: String(told.dashboard || "") },
    }),
  );
});

// A tap opens Clank at the dashboard the notification came from.
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const name = event.notification.data?.dashboard;
  event.waitUntil(
    (async () => {
      const pages = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const page = pages.find((one) => new URL(one.url).pathname === "/");
      if (page) {
        await page.focus();
        if (name) page.postMessage({ type: "show", name });
        return;
      }
      await self.clients.openWindow(name ? `/?show=${encodeURIComponent(name)}` : "/");
    })(),
  );
});
