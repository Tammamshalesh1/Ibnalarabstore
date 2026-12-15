/* Firebase Cloud Messaging + lightweight offline app-shell support.
   The Firebase config is passed as public query parameters at registration. */
importScripts("https://www.gstatic.com/firebasejs/13.5.0/firebase-app-compat.js");
importScripts("https://www.gstatic.com/firebasejs/13.5.0/firebase-messaging-compat.js");

const APP_CACHE = "ibnalarabstore-shell-v1";
const params = new URL(self.location.href).searchParams;
const firebaseConfig = {
  apiKey: params.get("apiKey"),
  authDomain: params.get("authDomain"),
  projectId: params.get("projectId"),
  storageBucket: params.get("storageBucket"),
  messagingSenderId: params.get("messagingSenderId"),
  appId: params.get("appId")
};

firebase.initializeApp(firebaseConfig);
const messaging = firebase.messaging();

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(APP_CACHE);
    await cache.addAll(["/", "/manifest.webmanifest", "/favicon.svg", "/icons/icon-192.png", "/icons/icon-512.png"]).catch(() => undefined);
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((key) => key.startsWith("ibnalarabstore-shell-") && key !== APP_CACHE)
      .map((key) => caches.delete(key)));
    await self.clients.claim();
  })());
});

// Cache only same-origin document navigations. Firestore, Auth, API and other
// network requests are deliberately left untouched to avoid stale data.
self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET" || request.mode !== "navigate") return;
  const requestUrl = new URL(request.url);
  if (requestUrl.origin !== self.location.origin) return;
  event.respondWith((async () => {
    try {
      const response = await fetch(request);
      if (response.ok) {
        const cache = await caches.open(APP_CACHE);
        await cache.put("/", response.clone());
      }
      return response;
    } catch {
      return (await caches.match("/")) || Response.error();
    }
  })());
});

messaging.onBackgroundMessage((payload) => {
  const title = payload.data?.title || payload.notification?.title || "ابن العرب ستور";
  const options = {
    body: payload.data?.body || payload.notification?.body || "لديك إشعار جديد",
    icon: "/favicon.svg",
    badge: "/favicon.svg",
    data: payload.data || {}
  };
  self.registration.showNotification(title, options);
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const requestedUrl = event.notification.data?.url || "/";
  let targetUrl = "/";
  try {
    const parsed = new URL(requestedUrl, self.location.origin);
    if (parsed.origin === self.location.origin) targetUrl = parsed.href;
  } catch {
    targetUrl = "/";
  }
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const client of windows) {
      if ("focus" in client) {
        await client.focus();
        if ("navigate" in client) await client.navigate(targetUrl);
        return;
      }
    }
    if (self.clients.openWindow) await self.clients.openWindow(targetUrl);
  })());
});
