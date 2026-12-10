import type { FamilyCheckIn } from '../types/family';
import { formatCoords } from './geo';
import {
  hasNativeNotificationPermission,
  isRunningInsideNativeAndroidApk,
  requestNativeNotificationPermission,
  showNativeFamilyNotification,
  showNativeTestNotification,
} from './nativeAndroidBridge';

export const SOS_NOTIFICATION_TAG = 'seguranca-familiar-socorro';

export type NotifPermissionState = NotificationPermission | 'unsupported';

interface ExtendedNotificationOptions extends NotificationOptions {
  vibrate?: number[];
  renotify?: boolean;
  actions?: Array<{
    action: string;
    title: string;
  }>;
}

export function getNotificationPermission(): NotifPermissionState {
  if (isRunningInsideNativeAndroidApk()) {
    return hasNativeNotificationPermission() ? 'granted' : 'denied';
  }
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return 'unsupported';
  }
  return Notification.permission;
}

export async function requestNotificationPermission(): Promise<NotifPermissionState> {
  if (isRunningInsideNativeAndroidApk()) {
    requestNativeNotificationPermission();
    return hasNativeNotificationPermission() ? 'granted' : 'denied';
  }
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return 'unsupported';
  }
  try {
    return await Notification.requestPermission();
  } catch {
    return Notification.permission;
  }
}

async function dispatchSystemNotification(
  title: string,
  options: ExtendedNotificationOptions,
  onFallbackClick?: () => void
): Promise<void> {
  if (isRunningInsideNativeAndroidApk()) {
    const data = (options.data ?? {}) as { checkInId?: string; kind?: string };
    const notifId = data.checkInId || options.tag || `sf-${Date.now()}`;
    showNativeFamilyNotification({
      id: String(notifId),
      kind: String(data.kind || 'checkin'),
      title,
      body: options.body || '',
    });
    return;
  }
  if (getNotificationPermission() !== 'granted') return;

  try {
    if ('serviceWorker' in navigator) {
      const reg = await navigator.serviceWorker.ready;
      if (reg && 'showNotification' in reg) {
        try {
          await reg.showNotification(title, options);
          return;
        } catch {
          // Some browsers disallow 'actions' on certain contexts; retry without actions
          const { actions: _actions, ...withoutActions } = options;
          await reg.showNotification(title, withoutActions);
          return;
        }
      }
    }
  } catch {
    // Fallback to standard Notification constructor
  }

  try {
    const n = new Notification(title, {
      body: options.body,
      icon: options.icon,
      tag: options.tag,
      requireInteraction: options.requireInteraction,
      data: options.data,
    });
    n.onclick = () => {
      window.focus();
      onFallbackClick?.();
      n.close();
    };
  } catch {
    // Ignore unsupported Notification API contexts
  }
}

export async function showUrgentDistressNotification(
  alert: FamilyCheckIn,
  onFallbackClick?: () => void
): Promise<void> {
  const title = `URGENTE · Pedido de Socorro — ${alert.memberName}`;
  const body = `${alert.deviceName}: precisa de ajuda agora (${formatCoords(
    alert.lat,
    alert.lng
  )}). Toque para abrir no mapa.`;

  await dispatchSystemNotification(
    title,
    {
      body,
      icon: '/pwa-192x192.png',
      badge: '/pwa-192x192.png',
      tag: SOS_NOTIFICATION_TAG,
      requireInteraction: true,
      renotify: true,
      vibrate: [500, 150, 500, 150, 500, 150, 500],
      data: {
        kind: 'attention',
        checkInId: alert.checkInId,
        deviceId: alert.deviceId,
        lat: alert.lat,
        lng: alert.lng,
      },
      actions: [
        { action: 'open-map', title: 'Ver no mapa' },
        { action: 'acknowledge', title: 'Ciente' },
      ],
    },
    onFallbackClick
  );
}

export async function showCheckInNotification(
  item: FamilyCheckIn,
  onFallbackClick?: () => void
): Promise<void> {
  const isZone = item.type === 'zone_entry' || item.type === 'zone_exit';
  const title = isZone
    ? `Zona Segura · ${item.memberName}`
    : `Check-in · ${item.memberName}`;
  const body = `${item.message} (${item.deviceName})`;

  await dispatchSystemNotification(
    title,
    {
      body,
      icon: '/pwa-192x192.png',
      badge: '/pwa-192x192.png',
      tag: `seguranca-familiar-checkin-${item.checkInId}`,
      requireInteraction: false,
      renotify: true,
      vibrate: [140, 70, 140],
      data: {
        kind: item.type,
        checkInId: item.checkInId,
        deviceId: item.deviceId,
        lat: item.lat,
        lng: item.lng,
      },
      actions: [{ action: 'open-map', title: 'Ver no mapa' }],
    },
    onFallbackClick
  );
}

export async function showLocationRequestNotification(
  item: FamilyCheckIn,
  onFallbackClick?: () => void
): Promise<void> {
  const title = `Solicitação de Posição — ${item.memberName}`;
  const body = `${item.memberName} (${item.deviceName}) pediu sua localização agora. Toque para enviar no mapa.`;

  await dispatchSystemNotification(
    title,
    {
      body,
      icon: '/pwa-192x192.png',
      badge: '/pwa-192x192.png',
      tag: `seguranca-familiar-locreq-${item.checkInId}`,
      requireInteraction: true,
      renotify: true,
      vibrate: [240, 100, 240, 100, 240],
      data: {
        kind: 'location_request',
        checkInId: item.checkInId,
        deviceId: item.deviceId,
        lat: item.lat,
        lng: item.lng,
      },
      actions: [{ action: 'share-location', title: 'Enviar posição agora' }],
    },
    onFallbackClick
  );
}

export async function clearDistressNotification(): Promise<void> {
  try {
    if ('serviceWorker' in navigator) {
      const reg = await navigator.serviceWorker.ready;
      const openList = await reg.getNotifications({ tag: SOS_NOTIFICATION_TAG });
      openList.forEach((n) => n.close());
    }
  } catch {
    // Ignore notification cleanup errors
  }
}

export async function showTestNotification(): Promise<boolean> {
  if (isRunningInsideNativeAndroidApk()) {
    return showNativeTestNotification();
  }
  if (getNotificationPermission() !== 'granted') return false;
  await dispatchSystemNotification('Segurança Familiar · Teste de Notificação', {
    body: 'Notificações ativas! Avisos de Pedido de Socorro e Check-in aparecerão assim no celular.',
    icon: '/pwa-192x192.png',
    badge: '/pwa-192x192.png',
    tag: 'seguranca-familiar-teste',
    requireInteraction: false,
    renotify: true,
    vibrate: [160, 80, 160],
  });
  return true;
}

