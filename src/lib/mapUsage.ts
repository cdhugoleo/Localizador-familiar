export const DAILY_MAP_QUOTA_LIMIT = 100;

const STORAGE_KEY = 'seguranca_familiar_map_usage_v1';

export interface LocalMapUsageState {
  dateKey: string;
  localCount: number;
  quotaReached: boolean;
}

let lastLoadRecordedAt = 0;

export function getMapsQuotaDateKey(): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Los_Angeles',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

export function getQuotaResetTimeLocal(): string {
  try {
    const laHourFmt = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Los_Angeles',
      hour: '2-digit',
      hour12: false,
    });
    const startHour = Math.ceil(Date.now() / 3600000) * 3600000;
    for (let i = 0; i < 25; i++) {
      const candidate = new Date(startHour + i * 3600000);
      const h = laHourFmt.format(candidate);
      if (h === '00' || h === '24') {
        return new Intl.DateTimeFormat('pt-BR', {
          hour: '2-digit',
          minute: '2-digit',
        }).format(candidate);
      }
    }
  } catch {
    // Fallback if Intl timezone lookup is unavailable
  }
  return '05:00';
}

export function getLocalMapUsage(): LocalMapUsageState {
  const todayKey = getMapsQuotaDateKey();
  if (typeof window === 'undefined') {
    return { dateKey: todayKey, localCount: 0, quotaReached: false };
  }
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return { dateKey: todayKey, localCount: 0, quotaReached: false };
    }
    const parsed = JSON.parse(raw) as Partial<LocalMapUsageState>;
    if (parsed.dateKey !== todayKey) {
      return { dateKey: todayKey, localCount: 0, quotaReached: false };
    }
    return {
      dateKey: todayKey,
      localCount:
        typeof parsed.localCount === 'number' && Number.isFinite(parsed.localCount)
          ? Math.max(0, Math.floor(parsed.localCount))
          : 0,
      quotaReached: Boolean(parsed.quotaReached),
    };
  } catch {
    return { dateKey: todayKey, localCount: 0, quotaReached: false };
  }
}

function saveLocalMapUsage(next: LocalMapUsageState): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    window.dispatchEvent(new CustomEvent('sf-map-usage-updated'));
  } catch {
    // Ignore storage quota / private mode errors
  }
}

export function recordLocalMapLoad(): LocalMapUsageState & {
  incremented: boolean;
} {
  const current = getLocalMapUsage();
  const now = Date.now();
  if (now - lastLoadRecordedAt < 2500) {
    return { ...current, incremented: false };
  }
  lastLoadRecordedAt = now;
  const next: LocalMapUsageState = {
    dateKey: current.dateKey,
    localCount: current.localCount + 1,
    quotaReached: current.quotaReached,
  };
  saveLocalMapUsage(next);
  return { ...next, incremented: true };
}

export function markLocalMapQuotaReached(): LocalMapUsageState {
  const current = getLocalMapUsage();
  if (current.quotaReached) {
    return current;
  }
  const next: LocalMapUsageState = {
    ...current,
    quotaReached: true,
  };
  saveLocalMapUsage(next);
  return next;
}
