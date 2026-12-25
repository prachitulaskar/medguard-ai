/* MedGuard AI — Phase 1 Static Reminder Service Worker ($0, same-origin HTTPS)
 *
 * Security & privacy contract:
 * - Never stores credentials, tokens, or medicine data in Cache Storage / IndexedDB.
 * - Never writes directly to Cloud Firestore. Action clicks relay to an open authenticated
 *   MedGuard AI tab via postMessage(), or focus/open /?tab=reminders&action=... so the app's
 *   authenticated session and Firestore security rules handle every state change.
 * - Only displays the exact privacy-filtered title/body prepared by the authenticated client.
 */

const SW_VERSION = 'medguard-reminder-sw-v1';

self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('message', (event) => {
  const payload = event.data;
  if (!payload || typeof payload !== 'object') return;

  if (payload.type === 'SHOW_NOTIFICATION') {
    const title = typeof payload.title === 'string' ? payload.title.slice(0, 120) : 'MedGuard AI Reminder';
    const body = typeof payload.body === 'string' ? payload.body.slice(0, 240) : 'You have a scheduled medication check-in.';
    const tag = typeof payload.tag === 'string' ? payload.tag.slice(0, 128) : 'medguard-reminder';
    const data = payload.data && typeof payload.data === 'object' ? payload.data : {};

    const options = {
      body,
      tag,
      renotify: true,
      requireInteraction: true,
      silent: Boolean(payload.silent),
      data: {
        logId: typeof data.logId === 'string' ? data.logId : '',
        reminderId: typeof data.reminderId === 'string' ? data.reminderId : '',
        scheduledDate: typeof data.scheduledDate === 'string' ? data.scheduledDate : '',
        scheduledTime: typeof data.scheduledTime === 'string' ? data.scheduledTime : '',
        version: SW_VERSION,
      },
      actions: [
        { action: 'taken', title: 'Mark as Taken' },
        { action: 'snooze', title: 'Snooze' },
      ],
    };

    event.waitUntil(self.registration.showNotification(title, options));
    return;
  }

  if (payload.type === 'CLEAR_NOTIFICATIONS') {
    event.waitUntil(
      self.registration.getNotifications().then((list) => {
        list.forEach((notification) => notification.close());
      }),
    );
  }
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();

  const rawAction = event.action || 'open';
  const action = rawAction === 'taken' || rawAction === 'snooze' ? rawAction : 'open';
  const data = event.notification.data || {};
  const reminderId = typeof data.reminderId === 'string' ? data.reminderId : '';
  const scheduledDate = typeof data.scheduledDate === 'string' ? data.scheduledDate : '';
  const scheduledTime = typeof data.scheduledTime === 'string' ? data.scheduledTime : '';
  const logId = typeof data.logId === 'string' ? data.logId : '';

  const targetParams = new URLSearchParams({ tab: 'reminders' });
  if (action !== 'open' && reminderId && scheduledDate && scheduledTime) {
    targetParams.set('action', action);
    targetParams.set('reminderId', reminderId);
    targetParams.set('date', scheduledDate);
    targetParams.set('time', scheduledTime);
  }
  const targetUrl = `/?${targetParams.toString()}`;

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windowClients) => {
      for (const client of windowClients) {
        try {
          const clientUrl = new URL(client.url);
          if (clientUrl.origin === self.location.origin) {
            client.postMessage({
              type: 'REMINDER_NOTIFICATION_ACTION',
              action,
              logId,
              reminderId,
              scheduledDate,
              scheduledTime,
            });
            if ('focus' in client) {
              return client.focus();
            }
            return undefined;
          }
        } catch {
          // Ignore malformed client URLs
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
      return undefined;
    }),
  );
});
