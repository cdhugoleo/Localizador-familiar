import { User } from 'firebase/auth';
import { upsertPushSubscription } from '../services/familyService';

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const buffer = new ArrayBuffer(rawData.length);
  const outputArray = new Uint8Array(buffer);
  for (let i = 0; i < rawData.length; i += 1) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

export async function registerDeviceWebPush(params: {
  user: User;
  circleId: string;
  deviceId: string;
}): Promise<boolean> {
  const { user, circleId, deviceId } = params;
  if (
    typeof window === 'undefined' ||
    !('serviceWorker' in navigator) ||
    !('PushManager' in window) ||
    !('Notification' in window) ||
    Notification.permission !== 'granted'
  ) {
    return false;
  }

  try {
    const cfgRes = await fetch('/api/push/config');
    if (!cfgRes.ok) return false;
    const cfg = (await cfgRes.json()) as {
      enabled?: boolean;
      publicKey?: string | null;
    };
    if (!cfg.enabled || !cfg.publicKey) {
      return false;
    }

    const registration = await navigator.serviceWorker.ready;
    let subscription = await registration.pushManager.getSubscription();

    if (!subscription) {
      subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(cfg.publicKey),
      });
    }

    const json = subscription.toJSON();
    const endpoint = subscription.endpoint;
    const p256dh = json.keys?.p256dh || '';
    const auth = json.keys?.auth || '';

    if (!endpoint || !p256dh || !auth) {
      return false;
    }

    await upsertPushSubscription({
      user,
      circleId,
      deviceId,
      endpoint,
      p256dh,
      auth,
    });
    return true;
  } catch {
    return false;
  }
}
