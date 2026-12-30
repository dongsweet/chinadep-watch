'use strict';

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const url = event.notification.data && event.notification.data.url;
  if (!url) return;
  event.waitUntil((async () => {
    const target = new URL(url, self.location.origin).href;
    try {
      const opened = await self.clients.openWindow(target);
      if (opened) return;
    } catch (error) {
      /* Fall back to focusing and navigating an existing window below. */
    }
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const existing = windows.find(client => client.url.startsWith(self.location.origin));
    if (existing) {
      await existing.focus();
      if ('navigate' in existing) await existing.navigate(target);
    }
  })());
});
