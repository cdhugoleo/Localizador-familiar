import type { LatLngLiteral } from '../types/family';

export interface NativeSafeZoneConfigItem {
  zoneId: string;
  name: string;
  lat: number;
  lng: number;
  radiusMeters: number;
}

export interface NativeBackgroundTrackingConfig {
  circleId: string;
  deviceId: string;
  uid: string;
  memberName: string;
  deviceName: string;
  roleLabel?: string;
  projectId: string;
  databaseId: string;
  apiKey: string;
  idToken: string;
  refreshToken?: string;
  intervalMs: number;
  sharingEnabled?: boolean;
  safeZones?: NativeSafeZoneConfigItem[];
  circlePhones?: string[];
  memberUids?: string[];
}

export interface NativeSafeZoneState {
  inSafeZone: boolean;
  zoneIds: string[];
  zoneNames: string[];
}

export interface NativeDistressPayload {
  checkInId?: string;
  memberName: string;
  deviceName: string;
  message: string;
  lat?: number;
  lng?: number;
}

export interface NativeUpdateStatus {
  state: 'checking' | 'downloading' | 'applied' | 'up_to_date' | 'apk_ready' | 'error';
  message: string;
  version?: string;
}

export interface NativeAppVersionInfo {
  nativeVersion: number;
  bundledVersion?: string;
  otaVersion: string;
  otaActive: boolean;
  githubRepo?: string;
}

export interface SegurancaFamiliarAndroidInterface {
  startBackgroundLocation?: (configJson: string) => void;
  stopBackgroundLocation?: () => void;
  refreshAuthToken?: (idToken: string) => void;
  startDistressAlarm?: (payloadJson: string) => void;
  stopDistressAlarm?: () => void;
  startGoogleLogin?: () => void;
  hasNotificationPermission?: () => boolean;
  requestNativeNotificationPermission?: () => void;
  isIgnoringBatteryOptimizations?: () => boolean;
  requestIgnoreBatteryOptimizations?: () => void;
  canScheduleExactAlarms?: () => boolean;
  requestExactAlarmPermission?: () => void;
  hasBackgroundLocationPermission?: () => boolean;
  requestBackgroundLocationPermission?: () => void;
  hasSmsPermission?: () => boolean;
  requestSmsPermission?: () => void;
  sendCircleSms?: (payloadJson: string) => string;
  showTestNativeNotification?: () => void;
  showFamilyNotification?: (payloadJson: string) => void;
  getAppVersionInfo?: () => string;
  checkAndInstallUpdate?: (githubRepo: string, currentBundleVersion: string) => void;
  getNativeSafeZoneState?: () => string;
  reportLocationFix?: (payloadJson: string) => void;
  isNativeApk?: () => boolean;
}

declare global {
  interface Window {
    SegurancaFamiliarAndroid?: SegurancaFamiliarAndroidInterface;
    __sfOnNativeLocation?: (payloadJson: string) => void;
    __sfOnNativeZoneState?: (payloadJson: string) => void;
    __sfOnNativeGoogleAuth?: (payloadJson: string) => void;
    __sfOnNativeUpdateStatus?: (payloadJson: string) => void;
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

export function startNativeApkGoogleLogin(): Promise<{
  idToken?: string;
  accessToken?: string;
}> {
  return new Promise((resolve, reject) => {
    const bridge = getBridge();
    if (!bridge?.startGoogleLogin) {
      reject(new Error('Login nativo indisponível nesta versão do APK.'));
      return;
    }

    let settled = false;
    let cancelTimer: number | null = null;
    let timeoutTimer: number | null = null;

    const cleanup = () => {
      if (cancelTimer !== null) window.clearTimeout(cancelTimer);
      if (timeoutTimer !== null) window.clearTimeout(timeoutTimer);
      window.removeEventListener('focus', handleFocusBack);
      delete window.__sfOnNativeGoogleAuth;
    };

    const handleFocusBack = () => {
      if (settled) return;
      if (cancelTimer !== null) window.clearTimeout(cancelTimer);
      cancelTimer = window.setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new Error('Login cancelado antes de concluir.'));
      }, 2000);
    };

    window.__sfOnNativeGoogleAuth = (payloadJson: string) => {
      if (settled) return;
      settled = true;
      cleanup();
      try {
        const parsed = JSON.parse(payloadJson) as {
          idToken?: string;
          accessToken?: string;
          error?: string;
        };
        if (parsed.error) {
          reject(new Error(parsed.error));
          return;
        }
        if (!parsed.idToken && !parsed.accessToken) {
          reject(new Error('Credencial Google não recebida.'));
          return;
        }
        resolve({
          idToken: parsed.idToken || undefined,
          accessToken: parsed.accessToken || undefined,
        });
      } catch {
        reject(new Error('Resposta inválida do login Google.'));
      }
    };

    timeoutTimer = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error('Tempo esgotado aguardando o login Google.'));
    }, 180_000);

    window.addEventListener('focus', handleFocusBack);

    try {
      bridge.startGoogleLogin();
    } catch {
      if (!settled) {
        settled = true;
        cleanup();
        reject(new Error('Não foi possível abrir o login Google.'));
      }
    }
  });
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

export function refreshNativeAndroidAuthToken(
  idToken: string,
  refreshToken?: string
): void {
  const bridge = getBridge();
  if (!bridge || !idToken) return;
  try {
    const info = getNativeAppVersionInfo();
    if (refreshToken && info && info.nativeVersion >= 5) {
      bridge.refreshAuthToken?.(JSON.stringify({ idToken, refreshToken }));
    } else {
      bridge.refreshAuthToken?.(idToken);
    }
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

export function getNativeSafeZoneState(): NativeSafeZoneState | null {
  const bridge = getBridge();
  if (!bridge?.getNativeSafeZoneState) return null;
  try {
    const raw = bridge.getNativeSafeZoneState();
    const parsed = JSON.parse(raw) as Partial<NativeSafeZoneState>;
    return {
      inSafeZone: Boolean(parsed.inSafeZone),
      zoneIds: Array.isArray(parsed.zoneIds)
        ? parsed.zoneIds.filter((x): x is string => typeof x === 'string')
        : [],
      zoneNames: Array.isArray(parsed.zoneNames)
        ? parsed.zoneNames.filter((x): x is string => typeof x === 'string')
        : [],
    };
  } catch {
    return null;
  }
}

export function subscribeNativeZoneState(
  onZoneState: (state: NativeSafeZoneState) => void
): () => void {
  if (typeof window === 'undefined') return () => {};
  window.__sfOnNativeZoneState = (payloadJson: string) => {
    try {
      const parsed = JSON.parse(payloadJson) as Partial<NativeSafeZoneState>;
      onZoneState({
        inSafeZone: Boolean(parsed.inSafeZone),
        zoneIds: Array.isArray(parsed.zoneIds)
          ? parsed.zoneIds.filter((x): x is string => typeof x === 'string')
          : [],
        zoneNames: Array.isArray(parsed.zoneNames)
          ? parsed.zoneNames.filter((x): x is string => typeof x === 'string')
          : [],
      });
    } catch {
      // Ignore malformed native zone payloads
    }
  };
  return () => {
    delete window.__sfOnNativeZoneState;
  };
}

export function reportNativeLocationFix(
  lat: number,
  lng: number,
  accuracy: number
): void {
  const bridge = getBridge();
  if (!bridge?.reportLocationFix) return;
  try {
    bridge.reportLocationFix(JSON.stringify({ lat, lng, accuracy }));
  } catch {
    // Ignore bridge call errors
  }
}

export function hasNativeNotificationPermission(): boolean {
  const bridge = getBridge();
  if (!bridge) return false;
  try {
    return bridge.hasNotificationPermission
      ? Boolean(bridge.hasNotificationPermission())
      : true;
  } catch {
    return true;
  }
}

export function requestNativeNotificationPermission(): void {
  const bridge = getBridge();
  if (!bridge) return;
  try {
    bridge.requestNativeNotificationPermission?.();
  } catch {
    // Ignore bridge errors
  }
}

export function isNativeBatteryOptimizationIgnored(): boolean {
  const bridge = getBridge();
  if (!bridge) return true;
  try {
    return bridge.isIgnoringBatteryOptimizations
      ? Boolean(bridge.isIgnoringBatteryOptimizations())
      : true;
  } catch {
    return true;
  }
}

export function requestNativeIgnoreBatteryOptimizations(): void {
  const bridge = getBridge();
  if (!bridge) return;
  try {
    bridge.requestIgnoreBatteryOptimizations?.();
  } catch {
    // Ignore bridge errors
  }
}

export function canNativeScheduleExactAlarms(): boolean {
  const bridge = getBridge();
  if (!bridge) return true;
  try {
    return bridge.canScheduleExactAlarms
      ? Boolean(bridge.canScheduleExactAlarms())
      : true;
  } catch {
    return true;
  }
}

export function requestNativeExactAlarmPermission(): void {
  const bridge = getBridge();
  if (!bridge) return;
  try {
    bridge.requestExactAlarmPermission?.();
  } catch {
    // Ignore bridge errors
  }
}

export function hasNativeBackgroundLocationPermission(): boolean {
  const bridge = getBridge();
  if (!bridge) return true;
  try {
    return bridge.hasBackgroundLocationPermission
      ? Boolean(bridge.hasBackgroundLocationPermission())
      : true;
  } catch {
    return true;
  }
}

export function requestNativeBackgroundLocationPermission(): void {
  const bridge = getBridge();
  if (!bridge) return;
  try {
    bridge.requestBackgroundLocationPermission?.();
  } catch {
    // Ignore bridge errors
  }
}

export function hasNativeSmsPermission(): boolean {
  const bridge = getBridge();
  if (!bridge) return false;
  try {
    return bridge.hasSmsPermission ? Boolean(bridge.hasSmsPermission()) : false;
  } catch {
    return false;
  }
}

export function requestNativeSmsPermission(): void {
  const bridge = getBridge();
  if (!bridge) return;
  try {
    bridge.requestSmsPermission?.();
  } catch {
    // Ignore bridge errors
  }
}

export interface NativeSmsSendResult {
  ok: boolean;
  sentCount: number;
  failedCount: number;
  error?: string;
}

export function sendNativeCircleSms(payload: {
  phones: string[];
  message: string;
}): NativeSmsSendResult {
  const bridge = getBridge();
  if (!bridge?.sendCircleSms) {
    return {
      ok: false,
      sentCount: 0,
      failedCount: payload.phones.length,
      error: 'Esta versão do APK ainda não suporta SMS automático.',
    };
  }
  try {
    const raw = bridge.sendCircleSms(JSON.stringify(payload));
    const parsed = JSON.parse(raw) as Partial<NativeSmsSendResult>;
    return {
      ok: Boolean(parsed.ok),
      sentCount: typeof parsed.sentCount === 'number' ? parsed.sentCount : 0,
      failedCount: typeof parsed.failedCount === 'number' ? parsed.failedCount : 0,
      error: parsed.error,
    };
  } catch {
    return {
      ok: false,
      sentCount: 0,
      failedCount: payload.phones.length,
      error: 'Erro ao acionar o envio de SMS no aparelho.',
    };
  }
}

export function showNativeTestNotification(): boolean {
  const bridge = getBridge();
  if (!bridge?.showTestNativeNotification) return false;
  try {
    bridge.showTestNativeNotification();
    return true;
  } catch {
    return false;
  }
}

export function showNativeFamilyNotification(payload: {
  id: string;
  kind: string;
  title: string;
  body: string;
}): boolean {
  const bridge = getBridge();
  if (!bridge?.showFamilyNotification) return false;
  try {
    bridge.showFamilyNotification(JSON.stringify(payload));
    return true;
  } catch {
    return false;
  }
}

export function getNativeAppVersionInfo(): NativeAppVersionInfo | null {
  const bridge = getBridge();
  if (!bridge?.getAppVersionInfo) return null;
  try {
    const raw = bridge.getAppVersionInfo();
    return JSON.parse(raw) as NativeAppVersionInfo;
  } catch {
    return null;
  }
}

export function subscribeNativeUpdateStatus(
  onStatus: (status: NativeUpdateStatus) => void
): () => void {
  if (typeof window === 'undefined') return () => {};
  window.__sfOnNativeUpdateStatus = (payloadJson: string) => {
    try {
      const parsed = JSON.parse(payloadJson) as NativeUpdateStatus;
      if (parsed && parsed.state && parsed.message) {
        onStatus(parsed);
      }
    } catch {
      // Ignore malformed update status
    }
  };
  return () => {
    delete window.__sfOnNativeUpdateStatus;
  };
}

export function triggerNativeAppUpdate(
  githubRepo: string,
  currentBundleVersion: string
): boolean {
  const bridge = getBridge();
  if (!bridge?.checkAndInstallUpdate) return false;
  try {
    bridge.checkAndInstallUpdate(githubRepo, currentBundleVersion);
    return true;
  } catch {
    return false;
  }
}
