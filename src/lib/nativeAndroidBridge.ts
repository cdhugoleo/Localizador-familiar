import type { LatLngLiteral } from '../types/family';

export interface NativeBackgroundTrackingConfig {
  circleId: string;
  deviceId: string;
  uid: string;
  memberName: string;
  deviceName: string;
  projectId: string;
  databaseId: string;
  apiKey: string;
  idToken: string;
  refreshToken?: string;
  intervalMs: number;
}

export interface NativeDistressPayload {
  checkInId?: string;
  memberName: string;
  deviceName: string;
  message: string;
  lat?: number;
  lng?: number;
}

export interface SegurancaFamiliarAndroidInterface {
  startBackgroundLocation?: (configJson: string) => void;
  stopBackgroundLocation?: () => void;
  refreshAuthToken?: (idToken: string) => void;
  startDistressAlarm?: (payloadJson: string) => void;
  stopDistressAlarm?: () => void;
  isNativeApk?: () => boolean;
}

declare global {
  interface Window {
    SegurancaFamiliarAndroid?: SegurancaFamiliarAndroidInterface;
    __sfOnNativeLocation?: (payloadJson: string) => void;
  }
}

function getBridge(): SegurancaFamiliarAndroidInterface | null {
  if (typeof window === 'undefined') return null;
  return window.SegurancaFamiliarAndroid ?? null;
}

export function isRunningInsideNativeAndroidApk(): boolean {
  const bridge = getBridge();
  if (!bridge) return false;
  try {
    return bridge.isNativeApk ? Boolean(bridge.isNativeApk()) : true;
  } catch {
    return true;
  }
}

export function syncNativeBackgroundLocation(
  enabled: boolean,
  config: NativeBackgroundTrackingConfig | null
): void {
  const bridge = getBridge();
  if (!bridge) return;
  try {
    if (enabled && config && config.idToken) {
      bridge.startBackgroundLocation?.(JSON.stringify(config));
    } else {
      bridge.stopBackgroundLocation?.();
    }
  } catch {
    // Ignore bridge call errors in unsupported WebViews
  }
}

export function refreshNativeAndroidAuthToken(idToken: string): void {
  const bridge = getBridge();
  if (!bridge || !idToken) return;
  try {
    bridge.refreshAuthToken?.(idToken);
  } catch {
    // Ignore bridge errors
  }
}

export function startNativeDistressAlarm(payload: NativeDistressPayload): void {
  const bridge = getBridge();
  if (!bridge) return;
  try {
    bridge.startDistressAlarm?.(JSON.stringify(payload));
  } catch {
    // Ignore bridge errors
  }
}

export function stopNativeDistressAlarm(): void {
  const bridge = getBridge();
  if (!bridge) return;
  try {
    bridge.stopDistressAlarm?.();
  } catch {
    // Ignore bridge errors
  }
}

export function subscribeNativeLocationUpdates(
  onFix: (fix: {
    coords: LatLngLiteral;
    accuracy: number;
    speedKmh: number;
  }) => void
): () => void {
  if (typeof window === 'undefined') return () => {};
  window.__sfOnNativeLocation = (payloadJson: string) => {
    try {
      const parsed = JSON.parse(payloadJson) as {
        lat?: number;
        lng?: number;
        accuracy?: number;
        speedKmh?: number;
      };
      if (
        typeof parsed.lat === 'number' &&
        Number.isFinite(parsed.lat) &&
        typeof parsed.lng === 'number' &&
        Number.isFinite(parsed.lng)
      ) {
        onFix({
          coords: { lat: parsed.lat, lng: parsed.lng },
          accuracy:
            typeof parsed.accuracy === 'number' && Number.isFinite(parsed.accuracy)
              ? parsed.accuracy
              : 15,
          speedKmh:
            typeof parsed.speedKmh === 'number' && Number.isFinite(parsed.speedKmh)
              ? parsed.speedKmh
              : 0,
        });
      }
    } catch {
      // Ignore malformed native bridge payloads
    }
  };
  return () => {
    delete window.__sfOnNativeLocation;
  };
}
