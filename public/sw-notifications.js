self.addEventListener('push', (event) => {
  if (!event.data) return;

  let payload = {};
  try {
    payload = event.data.json();
  } catch {
    payload = { title: 'Segurança Familiar', body: event.data.text() };
  }

  const kind = payload.kind || 'checkin';
  const isUrgent = kind === 'attention';
  const isLocationRequest = kind === 'location_request';
  const title = payload.title || 'Segurança Familiar';
  const body = payload.body || 'Nova atualização no seu círculo familiar.';
  const tag = isUrgent
    ? 'seguranca-familiar-socorro'
    : isLocationRequest
      ? `seguranca-familiar-locreq-${payload.checkInId || Date.now()}`
      : `seguranca-familiar-checkin-${payload.checkInId || Date.now()}`;

  const options = {
    body,
    icon: '/pwa-192x192.png',
    badge: '/pwa-192x192.png',
    tag,
    renotify: true,
    silent: false,
    requireInteraction: isUrgent || isLocationRequest,
    vibrate: isUrgent
      ? [500, 150, 500, 150, 500, 150, 500]
      : isLocationRequest
        ? [240, 100, 240, 100, 240]
        : [140, 70, 140],
    data: {
      kind,
      checkInId: payload.checkInId || '',
      deviceId: payload.deviceId || '',
      lat: typeof payload.lat === 'number' ? payload.lat : undefined,
      lng: typeof payload.lng === 'number' ? payload.lng : undefined,
    },
    actions: isUrgent
      ? [
          { action: 'open-map', title: 'Ver no mapa' },
          { action: 'acknowledge', title: 'Ciente' },
        ]
      : isLocationRequest
        ? [{ action: 'share-location', title: 'Enviar posição agora' }]
        : [{ action: 'open-map', title: 'Ver no mapa' }],
  };

  event.waitUntil(
    self.clients
      .matchAll({ type: 'window', includeUncontrolled: true })
      .then((clients) => {
        if (isLocationRequest || isUrgent) {
          for (const client of clients) {
            try {
              client.postMessage({
                type: 'SEGURANCA_PUSH_WAKE',
                kind,
                data: options.data,
              });
            } catch {
              // Ignore closed client postMessage errors
            }
          }
        }
        const hasVisibleClient = clients.some(
          (client) => client.visibilityState === 'visible'
        );
        if (hasVisibleClient && !isUrgent) {
          return undefined;
        }
        return self.registration.showNotification(title, options);
      })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data = event.notification.data || {};
  const action =
    event.action ||
    (data.kind === 'location_request' ? 'share-location' : 'open-map');

  event.waitUntil(
    self.clients
      .matchAll({ type: 'window', includeUncontrolled: true })
      .then(async (clientList) => {
        for (const client of clientList) {
          if ('focus' in client) {
            await client.focus();
            client.postMessage({
              type: 'SEGURANCA_NOTIFICATION_ACTION',
              action,
              data,
            });
            return;
          }
        }
        if (self.clients.openWindow) {
          const params = new URLSearchParams();
          params.set('notifAction', action);
          if (data.checkInId) params.set('checkInId', String(data.checkInId));
          if (data.deviceId) params.set('deviceId', String(data.deviceId));
          if (typeof data.lat === 'number') params.set('lat', String(data.lat));
          if (typeof data.lng === 'number') params.set('lng', String(data.lng));
          return self.clients.openWindow(`/?${params.toString()}`);
        }
        return undefined;
      })
  );
});
