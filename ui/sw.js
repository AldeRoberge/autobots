// @ts-nocheck: a service worker's globals are not in the DOM types the rest of ui/ is checked against.
// Service worker, so the dashboard installs as an app. It caches nothing (the dashboard is live data and must never be stale);
// it only replaces the browser's error page with a plain note when the computer running autobots cannot be reached.
const OFFLINE = '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Autobots</title><body style="font:16px system-ui;background:#0d1117;color:#e6edf3;padding:32px"><h1>Cannot reach autobots</h1><p>Check that the computer running it is on and reachable from here, then reload.</p>';

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (e) => {
  if (e.request.mode !== 'navigate') return;
  e.respondWith(fetch(e.request).catch(() => new Response(OFFLINE, { status: 503, headers: { 'content-type': 'text/html; charset=utf-8' } })));
});
