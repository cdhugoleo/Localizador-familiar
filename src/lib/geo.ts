import type { LatLngLiteral, SafeZone } from '../types/family';

const EARTH_RADIUS_METERS = 6371000;

export function calculateDistanceMeters(
  a: LatLngLiteral,
  b: LatLngLiteral
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);

  const sinDLat = Math.sin(dLat / 2);
  const sinDLng = Math.sin(dLng / 2);
  const h =
    sinDLat * sinDLat + Math.cos(lat1) * Math.cos(lat2) * sinDLng * sinDLng;
  return 2 * EARTH_RADIUS_METERS * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function formatDistance(meters: number): string {
  if (!Number.isFinite(meters) || meters < 0) return '—';
  if (meters < 1000) {
    return `${Math.round(meters)} m`;
  }
  return `${(meters / 1000).toFixed(1)} km`;
}

export function formatCoords(lat: number, lng: number): string {
  return `${lat.toFixed(5)}, ${lng.toFixed(5)}`;
}

export function buildGoogleMapsLocationUrl(lat: number, lng: number): string {
  return `https://maps.google.com/?q=${lat.toFixed(5)},${lng.toFixed(5)}`;
}

export function sanitizePhoneNumber(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const hasPlus = trimmed.startsWith('+');
  const digits = trimmed.replace(/[^0-9]/g, '');
  if (digits.length < 8) return '';
  return `${hasPlus ? '+' : ''}${digits}`.slice(0, 20);
}

export function formatPhoneDisplay(raw?: string | null): string {
  if (!raw) return '';
  const digits = raw.replace(/[^0-9]/g, '');
  if (raw.startsWith('+55') && digits.length === 13) {
    return `+55 (${digits.slice(2, 4)}) ${digits.slice(4, 9)}-${digits.slice(9)}`;
  }
  if (digits.length === 11) {
    return `(${digits.slice(0, 2)}) ${digits.slice(2, 7)}-${digits.slice(7)}`;
  }
  if (digits.length === 10) {
    return `(${digits.slice(0, 2)}) ${digits.slice(2, 6)}-${digits.slice(6)}`;
  }
  return raw;
}

export function formatRelativeTime(date: Date | null | undefined): string {
  if (!date) return 'agora';
  const diffSeconds = Math.max(0, Math.floor((Date.now() - date.getTime()) / 1000));
  if (diffSeconds < 10) return 'agora mesmo';
  if (diffSeconds < 60) return `há ${diffSeconds}s`;
  const diffMinutes = Math.floor(diffSeconds / 60);
  if (diffMinutes < 60) return `há ${diffMinutes} min`;
  const diffHours = Math.floor(diffMinutes / 60);
  if (diffHours < 24) return `há ${diffHours} h`;
  const diffDays = Math.floor(diffHours / 24);
  return `há ${diffDays} d`;
}

export function getMatchingSafeZones(
  position: LatLngLiteral,
  zones: SafeZone[]
): SafeZone[] {
  return zones.filter(
    (zone) =>
      calculateDistanceMeters(position, { lat: zone.lat, lng: zone.lng }) <=
      zone.radiusMeters
  );
}

export function isResponsavelRole(roleLabel?: string | null): boolean {
  if (!roleLabel) return false;
  const normalized = roleLabel
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
    .replace(/\s+/g, ' ');
  return normalized === 'responsavel' || /^responsavel(\b|$)/.test(normalized);
}

export function getSafeZoneExitRadiusMeters(radiusMeters: number): number {
  const margin = Math.max(35, Math.min(80, Math.round(radiusMeters * 0.15)));
  return radiusMeters + margin;
}

export function computeNextSafeZoneState(params: {
  position: LatLngLiteral;
  accuracy?: number;
  zones: SafeZone[];
  previousZoneIds: string[];
}): {
  nextZoneIds: string[];
  activeZones: SafeZone[];
  enteredZones: SafeZone[];
  exitedZones: SafeZone[];
} {
  const { position, accuracy, zones, previousZoneIds } = params;
  const safeAccuracy =
    typeof accuracy === 'number' && Number.isFinite(accuracy) && accuracy >= 0
      ? accuracy
      : 20;

  const validZoneIds = new Set(zones.map((z) => z.zoneId));
  const prevSet = new Set(previousZoneIds.filter((id) => validZoneIds.has(id)));

  const activeZones: SafeZone[] = [];
  const enteredZones: SafeZone[] = [];
  const exitedZones: SafeZone[] = [];

  for (const zone of zones) {
    const dist = calculateDistanceMeters(position, {
      lat: zone.lat,
      lng: zone.lng,
    });
    const wasInside = prevSet.has(zone.zoneId);

    if (!wasInside) {
      const entryAccuracyLimit = Math.max(200, zone.radiusMeters * 1.2);
      if (dist <= zone.radiusMeters && safeAccuracy <= entryAccuracyLimit) {
        activeZones.push(zone);
        enteredZones.push(zone);
      }
    } else {
      const exitRadius = getSafeZoneExitRadiusMeters(zone.radiusMeters);
      const exitAccuracyLimit = Math.max(150, zone.radiusMeters * 0.85);
      if (dist > exitRadius && safeAccuracy <= exitAccuracyLimit) {
        exitedZones.push(zone);
      } else {
        activeZones.push(zone);
      }
    }
  }

  return {
    nextZoneIds: activeZones.map((z) => z.zoneId),
    activeZones,
    enteredZones,
    exitedZones,
  };
}

export function generateInviteCode(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let result = '';
  for (let i = 0; i < 6; i += 1) {
    result += alphabet.charAt(Math.floor(Math.random() * alphabet.length));
  }
  return result;
}

export function generateSafeId(prefix: string): string {
  const cleanPrefix = prefix.replace(/[^a-zA-Z0-9_-]/g, '');
  const randomPart = Math.random().toString(36).slice(2, 10);
  const timePart = Date.now().toString(36);
  return `${cleanPrefix}_${timePart}_${randomPart}`.slice(0, 120);
}

const MAX_REVERSE_TIME_MS = 9999999999999;

export function generateReverseTimeId(prefix: string): string {
  const cleanPrefix = prefix.replace(/[^a-zA-Z0-9_-]/g, '');
  const inverted = Math.max(0, MAX_REVERSE_TIME_MS - Date.now())
    .toString()
    .padStart(13, '0');
  const randomPart = Math.random().toString(36).slice(2, 10);
  return `${cleanPrefix}_${inverted}_${randomPart}`.slice(0, 120);
}

export const DEFAULT_BRAZIL_CENTER: LatLngLiteral = {
  lat: -23.55052,
  lng: -46.633308,
};

export const AVATAR_PALETTE = [
  '#1D4ED8',
  '#0F766E',
  '#B45309',
  '#7C3AED',
  '#BE123C',
  '#0369A1',
] as const;

export const SAFE_ZONE_CATEGORY_LABELS: Record<SafeZone['category'], string> = {
  home: 'Casa',
  school: 'Escola',
  work: 'Trabalho',
  other: 'Outro local',
};

export interface GeoFixResult {
  coords: LatLngLiteral;
  accuracy: number;
  speedKmh: number;
  source: 'gps' | 'network';
}

export function getBestCurrentPosition(options?: {
  fresh?: boolean;
}): Promise<GeoFixResult | null> {
  if (typeof navigator === 'undefined' || !('geolocation' in navigator)) {
    return Promise.resolve(null);
  }

  const fresh = Boolean(options?.fresh);

  const readPosition = (
    highAccuracy: boolean,
    timeoutMs: number,
    maxAgeMs: number,
    source: 'gps' | 'network'
  ): Promise<GeoFixResult | null> =>
    new Promise((resolve) => {
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          const speedKmh =
            pos.coords.speed && pos.coords.speed > 0
              ? Math.round(pos.coords.speed * 3.6)
              : 0;
          resolve({
            coords: {
              lat: pos.coords.latitude,
              lng: pos.coords.longitude,
            },
            accuracy: pos.coords.accuracy ?? (highAccuracy ? 20 : 120),
            speedKmh,
            source,
          });
        },
        () => resolve(null),
        {
          enableHighAccuracy: highAccuracy,
          timeout: timeoutMs,
          maximumAge: maxAgeMs,
        }
      );
    });

  // Race fused GPS (high accuracy) with Wi-Fi / mobile towers (fast indoor fix)
  const primaryTimeout = fresh ? 8000 : 6000;
  const primaryMaxAge = fresh ? 0 : 8000;
  const fallbackTimeout = 5000;
  const fallbackMaxAge = fresh ? 10000 : 25000;

  return new Promise((resolve) => {
    let settled = false;
    let highDone = false;
    let netDone = false;
    let highResult: GeoFixResult | null = null;
    let netResult: GeoFixResult | null = null;
    let graceTimer: number | null = null;
    let hardTimer: number | null = null;

    const finish = (result: GeoFixResult | null) => {
      if (settled) return;
      settled = true;
      if (graceTimer !== null) {
        window.clearTimeout(graceTimer);
        graceTimer = null;
      }
      if (hardTimer !== null) {
        window.clearTimeout(hardTimer);
        hardTimer = null;
      }
      resolve(result);
    };

    hardTimer = window.setTimeout(() => {
      finish(highResult ?? netResult);
    }, Math.max(primaryTimeout, fallbackTimeout) + 600);

    const tryPickBest = () => {
      if (settled) return;
      if (highDone && highResult) {
        if (netDone && netResult && netResult.accuracy < highResult.accuracy) {
          finish(netResult);
        } else {
          finish(highResult);
        }
        return;
      }
      if (highDone && !highResult && netDone) {
        finish(netResult);
        return;
      }
      if (netDone && netResult && !highDone && graceTimer === null) {
        graceTimer = window.setTimeout(() => {
          finish(highResult ?? netResult);
        }, 2200);
      }
    };

    void readPosition(true, primaryTimeout, primaryMaxAge, 'gps').then((res) => {
      highDone = true;
      highResult = res;
      tryPickBest();
    });

    void readPosition(false, fallbackTimeout, fallbackMaxAge, 'network').then(
      (res) => {
        netDone = true;
        netResult = res;
        tryPickBest();
      }
    );
  });
}
