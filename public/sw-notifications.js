/* NR CHATS — Service Worker notification click handler (imported by Workbox SW) */
self.addEventListener('notificationclick', (event) => {
  try {
    event.notification.close();
    const data = event.notification && event.notification.data ? event.notification.data : {};
    const chatId = typeof data.chatId === 'string' ? data.chatId : '';
    const targetUrl = chatId ? `/?chatId=${encodeURIComponent(chatId)}` : '/';

    event.waitUntil(
      self.clients
        .matchAll({ type: 'window', includeUncontrolled: true })
        .then((clientList) => {
          for (const client of clientList) {
            if ('focus' in client) {
              try {
                client.postMessage({ type: 'NR_CHATS_OPEN_CHAT', chatId });
              } catch {
                // Ignore postMessage issues
              }
              return client.focus();
            }
          }
          if (self.clients.openWindow) {
            return self.clients.openWindow(targetUrl);
          }
          return undefined;
        })
        .catch(() => undefined)
    );
  } catch {
    // Never allow notification click handling to throw inside SW
  }
});
