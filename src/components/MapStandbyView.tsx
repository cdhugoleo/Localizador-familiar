import React, { useEffect, useState } from 'react';
import {
  Battery,
  BatteryCharging,
  Check,
  Copy,
  ExternalLink,
  LocateFixed,
  Map as MapIcon,
  MapPin,
  Route as RouteIcon,
  Shield,
} from 'lucide-react';
import { useRelativeTimeTick } from '../hooks/useRelativeTimeTick';
import {
  calculateDistanceMeters,
  formatCoords,
  formatDistance,
  formatRelativeTime,
  getMatchingSafeZones,
} from '../lib/geo';
import {
  DAILY_MAP_QUOTA_LIMIT,
  getLocalMapUsage,
  getMapsQuotaDateKey,
  getQuotaResetTimeLocal,
  type LocalMapUsageState,
} from '../lib/mapUsage';
import type { FamilyCircle, FamilyDevice, SafeZone } from '../types/family';

interface MapStandbyViewProps {
  circle: FamilyCircle;
  devices: FamilyDevice[];
  safeZones: SafeZone[];
  myDevice: FamilyDevice | null;
  selectedDeviceId: string | null;
  alertDeviceIds: Set<string>;
  quotaExceeded: boolean;
  mapsConfigured: boolean;
  onSelectDeviceId: (id: string) => void;
  onOpenMap: () => void;
  onRequestRouteToDevice: (device: FamilyDevice) => void;
  onRequestLocationToDevice?: (device: FamilyDevice) => void;
  requestingLocationDeviceId?: string | null;
}

export const MapStandbyView: React.FC<MapStandbyViewProps> = ({
  circle,
  devices,
  safeZones,
  myDevice,
  selectedDeviceId,
  alertDeviceIds,
  quotaExceeded,
  mapsConfigured,
  onSelectDeviceId,
  onOpenMap,
  onRequestRouteToDevice,
  onRequestLocationToDevice,
  requestingLocationDeviceId,
}) => {
  useRelativeTimeTick(15_000);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [localUsage, setLocalUsage] = useState<LocalMapUsageState>(() =>
    getLocalMapUsage()
  );

  useEffect(() => {
    const refresh = () => setLocalUsage(getLocalMapUsage());
    window.addEventListener('sf-map-usage-updated', refresh);
    return () => window.removeEventListener('sf-map-usage-updated', refresh);
  }, []);

  const todayQuotaKey = getMapsQuotaDateKey();
  const circleMapCount =
    circle.mapUsageDate === todayQuotaKey &&
    typeof circle.mapUsageCount === 'number'
      ? circle.mapUsageCount
      : 0;
  const effectiveMapCount = Math.max(circleMapCount, localUsage.localCount);
  const quotaReachedToday =
    quotaExceeded ||
    localUsage.quotaReached ||
    circle.mapQuotaHitDate === todayQuotaKey;
  const resetTimeLocal = getQuotaResetTimeLocal();

  const selectedDevice = devices.find((d) => d.deviceId === selectedDeviceId) ?? null;

  const handleCopyCoords = async (device: FamilyDevice) => {
    const text = `${device.lat.toFixed(6)}, ${device.lng.toFixed(6)}`;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(device.deviceId);
      window.setTimeout(() => setCopiedId(null), 2000);
    } catch {
      // Ignore clipboard failures in restricted contexts
    }
  };

  return (
    <div className="w-full h-full overflow-y-auto bg-slate-50 dark:bg-slate-950 p-4 sm:p-6">
      <div className="max-w-4xl mx-auto space-y-5">
        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 sm:p-6 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
            <div className="space-y-1.5 min-w-0">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                <span>Mapa em espera</span>
                {mapsConfigured ? (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>
                      Uso hoje: {effectiveMapCount} / {DAILY_MAP_QUOTA_LIMIT}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>Reinicia às {resetTimeLocal}</span>
                  </>
                ) : (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>Mapa interativo integrado pronto</span>
                  </>
                )}
              </div>
              <h2 className="text-lg sm:text-xl font-semibold text-slate-900 dark:text-slate-100 text-balance">
                Posições da família sem abrir o mapa automaticamente
              </h2>
              <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-300 leading-relaxed max-w-2xl">
                {quotaReachedToday
                  ? 'A cota diária do Google Maps foi atingida hoje. Você pode abrir o mapa interativo alternativo no botão abaixo ou usar "Abrir no Maps" em cada aparelho.'
                  : mapsConfigured
                    ? 'Para economizar aberturas diárias do Google Maps, o mapa interativo só é carregado quando você tocar no botão ao lado.'
                    : 'Toque no botão para abrir o mapa interativo com toda a família aqui no aplicativo, ou use "Abrir no Maps" em cada aparelho.'}
              </p>
            </div>

            <button
              type="button"
              onClick={onOpenMap}
              className="w-full sm:w-auto min-h-[44px] inline-flex items-center justify-center gap-2 px-5 py-2.5 text-sm font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-xl transition-colors whitespace-nowrap shrink-0"
            >
              <MapIcon className="w-4 h-4 shrink-0" />
              {selectedDevice
                ? `Abrir mapa em ${selectedDevice.displayName.split(' ')[0]}`
                : 'Abrir mapa ao vivo'}
            </button>
          </div>
        </section>

        <section className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-semibold text-slate-600 dark:text-slate-400">
              Aparelhos no círculo ({devices.length})
            </h3>
            <span className="text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
              {safeZones.length} {safeZones.length === 1 ? 'zona segura' : 'zonas seguras'}
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
            {devices.map((device) => {
              const hasAlert = alertDeviceIds.has(device.deviceId);
              const isSelected = device.deviceId === selectedDeviceId;
              const isMine = device.deviceId === myDevice?.deviceId;
              const validCoords =
                Number.isFinite(device.lat) && Number.isFinite(device.lng);
              const matchingZones = validCoords
                ? getMatchingSafeZones(
                    { lat: device.lat, lng: device.lng },
                    safeZones
                  )
                : [];
              const distance =
                myDevice &&
                !isMine &&
                validCoords &&
                Number.isFinite(myDevice.lat) &&
                Number.isFinite(myDevice.lng)
                  ? calculateDistanceMeters(
                      { lat: myDevice.lat, lng: myDevice.lng },
                      { lat: device.lat, lng: device.lng }
                    )
                  : null;

              return (
                <div
                  key={device.deviceId}
                  onClick={() => onSelectDeviceId(device.deviceId)}
                  className={`bg-white dark:bg-slate-900 border rounded-2xl p-4 space-y-3 cursor-pointer transition-colors ${
                    hasAlert
                      ? 'border-red-500 ring-2 ring-red-500/20'
                      : isSelected
                        ? 'border-blue-600 dark:border-blue-500'
                        : 'border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div
                        className={`w-10 h-10 rounded-full flex items-center justify-center text-white text-xs font-bold shrink-0 ${
                          !device.sharingEnabled ? 'opacity-55' : ''
                        }`}
                        style={{
                          backgroundColor: hasAlert
                            ? '#B91C1C'
                            : device.avatarColor,
                        }}
                      >
                        {device.displayName
                          .split(' ')
                          .filter(Boolean)
                          .slice(0, 2)
                          .map((p) => p[0]?.toUpperCase())
                          .join('') || 'F'}
                      </div>
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                          {device.displayName}
                          {isMine ? ' (Você)' : ''}
                        </p>
                        <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                          {device.roleLabel} · {device.deviceName}
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-1 text-xs font-mono tabular-nums text-slate-700 dark:text-slate-300 shrink-0">
                      {device.isCharging ? (
                        <BatteryCharging className="w-3.5 h-3.5 text-teal-700 dark:text-teal-400" />
                      ) : (
                        <Battery className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400" />
                      )}
                      <span>{Math.round(device.batteryLevel)}%</span>
                    </div>
                  </div>

                  <div className="text-xs text-slate-600 dark:text-slate-300 space-y-1">
                    <div className="flex items-center gap-1.5">
                      <Shield className="w-3.5 h-3.5 text-teal-700 dark:text-teal-400 shrink-0" />
                      <span className="truncate">
                        {!device.sharingEnabled
                          ? 'Compartilhamento pausado'
                          : matchingZones.length > 0
                            ? `Na zona: ${matchingZones.map((z) => z.name).join(', ')}`
                            : device.movementState === 'moving'
                              ? `Em movimento · ${Math.round(device.speedKmh)} km/h`
                              : 'Fora das zonas seguras'}
                      </span>
                    </div>

                    {validCoords && (
                      <div className="flex items-center gap-1.5 font-mono text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                        <MapPin className="w-3.5 h-3.5 shrink-0" />
                        <span>
                          {formatCoords(device.lat, device.lng)} · ±
                          {Math.round(device.accuracy)} m
                        </span>
                      </div>
                    )}

                    <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                      Atualizado {formatRelativeTime(device.updatedAt?.toDate?.())}
                      {distance !== null && ` · ${formatDistance(distance)} de você`}
                    </div>
                  </div>

                  {validCoords && (
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <a
                        href={`https://maps.google.com/?q=${device.lat},${device.lng}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={(e) => e.stopPropagation()}
                        className="min-h-[40px] flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-lg transition-colors whitespace-nowrap"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                        Abrir no Maps
                      </a>
                      {!isMine && myDevice && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onRequestRouteToDevice(device);
                          }}
                          className="min-h-[40px] inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-lg transition-colors whitespace-nowrap"
                        >
                          <RouteIcon className="w-3.5 h-3.5" />
                          Traçar rota
                        </button>
                      )}
                      {myDevice &&
                        !isMine &&
                        !device.isSimulated &&
                        onRequestLocationToDevice && (
                          <button
                            type="button"
                            disabled={requestingLocationDeviceId === device.deviceId}
                            onClick={(e) => {
                              e.stopPropagation();
                              onRequestLocationToDevice(device);
                            }}
                            className="min-h-[40px] inline-flex items-center justify-center gap-1 px-3 py-2 text-xs font-medium text-teal-800 dark:text-teal-200 bg-teal-50 dark:bg-teal-950/50 border border-teal-200 dark:border-teal-900 hover:bg-teal-100 dark:hover:bg-teal-900/50 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap"
                          >
                            <LocateFixed className="w-3.5 h-3.5" />
                            {requestingLocationDeviceId === device.deviceId
                              ? 'Solicitando...'
                              : 'Solicitar posição'}
                          </button>
                        )}
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleCopyCoords(device);
                        }}
                        className="min-h-[40px] inline-flex items-center justify-center gap-1 px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-lg transition-colors whitespace-nowrap"
                      >
                        {copiedId === device.deviceId ? (
                          <>
                            <Check className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" />
                            Copiado
                          </>
                        ) : (
                          <>
                            <Copy className="w-3.5 h-3.5" />
                            Copiar GPS
                          </>
                        )}
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      </div>
    </div>
  );
};
