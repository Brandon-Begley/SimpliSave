self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()))
self.addEventListener('fetch', event => {
  if (event.request.mode === 'navigate') {
    event.respondWith(fetch(event.request).catch(() => new Response(
      '<html lang="en"><meta name="viewport" content="width=device-width"><title>SimpliSave</title><h1>SimpliSave is offline</h1><p>Connect to your tailnet to open the household budget.</p><a href="/">Try again</a></html>',
      {headers:{'Content-Type':'text/html; charset=utf-8'}}
    )))
  }
})

self.addEventListener('notificationclick', event => {
  event.notification.close()
  event.waitUntil(self.clients.openWindow('/#alerts'))
})
