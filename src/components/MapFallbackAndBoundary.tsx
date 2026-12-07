import React, { Component, ReactNode, useState } from 'react';
import {
  AlertTriangle,
  Battery,
  BatteryCharging,
  Check,
  Copy,
  ExternalLink,
  LocateFixed,
  MapPin,
  RotateCcw,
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
import type { FamilyDevice, SafeZone } from '../types/family';

interface MapFallbackViewProps {
  quotaExceeded: boolean;
  devices: FamilyDevice[];
  safeZones: SafeZone[];
  myDevice: FamilyDevice | null;
  alertDeviceIds: Set<string>;
  onSelectDeviceId: (id: string) => void;
  onRequestLocationToDevice?: (device: FamilyDevice) => void;
  requestingLocationDeviceId?: string | null;
  onRetryMap?: () => void;
  onExternalMapOpen?: () => void;
}

export const MapFallbackView: React.FC<MapFallbackViewProps> = ({
  quotaExceeded,
  devices,
  safeZones,
  myDevice,
  alertDeviceIds,
  onSelectDeviceId,
  onRequestLocationToDevice,
  requestingLocationDeviceId,
  onRetryMap,
  onExternalMapOpen,
}) => {
  useRelativeTimeTick(15_000);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const handleCopyCoords = async (device: FamilyDevice) => {
    const text = `${device.lat.toFixed(6)}, ${device.lng.toFixed(6)}`;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(device.deviceId);
      window.setTimeout(() => setCopiedId(null), 2000);
    } catch {
      // Ignore clipboard failures on restricted contexts
    }
  };

  return (
    <div className="w-full h-full overflow-y-auto bg-slate-100 dark:bg-slate-950 p-4 sm:p-6">
      <div className="max-w-3xl mx-auto space-y-4">
        <div className="bg-amber-50 dark:bg-amber-950/60 border border-amber-200 dark:border-amber-900 rounded-xl p-4 sm:p-5 space-y-2.5">
          <div className="flex items-start gap-3">
            <AlertTriangle className="w-5 h-5 text-amber-700 dark:text-amber-400 shrink-0 mt-0.5" />
            <div className="space-y-1 flex-1 min-w-0">
              <h2 className="text-sm sm:text-base font-semibold text-amber-950 dark:text-amber-100">
                {quotaExceeded
                  ? 'Limite diário de visualização do mapa atingido'
                  : 'Mapa interativo temporariamente indisponível'}
              </h2>
              <p className="text-xs sm:text-sm text-amber-900 dark:text-amber-200 leading-relaxed">
                {quotaExceeded
                  ? 'A chave gratuita de demonstração do Google Maps atingiu a cota diária hoje. O rastreamento GPS a cada 1 minuto, zonas seguras, check-ins e pedidos de socorro continuam funcionando normalmente abaixo.'
                  : 'Não foi possível inicializar o mapa interativo neste momento, mas as posições GPS e os alertas da família continuam ativos.'}
              </p>
              {quotaExceeded ? (
                <p className="text-xs text-amber-800 dark:text-amber-300">
                  Para uso contínuo sem limite diário, o dono do aplicativo pode vincular um projeto Google Cloud próprio nas configurações do mapa.
                </p>
              ) : (
                onRetryMap && (
                  <button
                    type="button"
                    onClick={onRetryMap}
                    className="mt-1 inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-lg transition-colors"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    Tentar carregar mapa
                  </button>
                )
              )}
            </div>
          </div>
        </div>

        <div className="space-y-2.5">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-400">
              Posições atuais da família ({devices.length})
            </h3>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {devices.map((device) => {
              const hasAlert = alertDeviceIds.has(device.deviceId);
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
                myDevice.deviceId !== device.deviceId &&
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
                  className={`bg-white dark:bg-slate-900 border rounded-xl p-4 space-y-3 cursor-pointer transition-colors ${
                    hasAlert
                      ? 'border-red-500 ring-2 ring-red-500/20'
                      : 'border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div
                        className="w-9 h-9 rounded-full flex items-center justify-center text-white text-xs font-bold shrink-0"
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
                          {device.deviceId === myDevice?.deviceId
                            ? ' (Você)'
                            : ''}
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
                        {matchingZones.length > 0
                          ? `Na zona: ${matchingZones.map((z) => z.name).join(', ')}`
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
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">
                      Atualizado{' '}
                      {formatRelativeTime(device.updatedAt?.toDate?.())}
                      {distance !== null && ` · ${formatDistance(distance)} de você`}
                    </div>
                  </div>

                  {validCoords && (
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <a
                        href={`https://maps.google.com/?q=${device.lat},${device.lng}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={(e) => {
                          e.stopPropagation();
                          onExternalMapOpen?.();
                        }}
                        className="flex-1 inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-lg transition-colors whitespace-nowrap"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                        Abrir no Maps
                      </a>
                      {myDevice &&
                        device.deviceId !== myDevice.deviceId &&
                        !device.isSimulated &&
                        onRequestLocationToDevice && (
                          <button
                            type="button"
                            disabled={
                              requestingLocationDeviceId === device.deviceId
                            }
                            onClick={(e) => {
                              e.stopPropagation();
                              onRequestLocationToDevice(device);
                            }}
                            className="inline-flex items-center justify-center gap-1 px-2.5 py-1.5 text-xs font-medium text-teal-800 dark:text-teal-200 bg-teal-50 dark:bg-teal-950/50 border border-teal-200 dark:border-teal-900 hover:bg-teal-100 dark:hover:bg-teal-900/50 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap"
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
                        className="inline-flex items-center justify-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-lg transition-colors whitespace-nowrap"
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
        </div>
      </div>
    </div>
  );
};

interface MapErrorBoundaryProps {
  children: ReactNode;
  fallback: ReactNode;
  resetKey?: string | number;
  onMapError?: (error: Error) => void;
}

interface MapErrorBoundaryState {
  hasError: boolean;
}

export class MapErrorBoundary extends Component<
  MapErrorBoundaryProps,
  MapErrorBoundaryState
> {
  public state: MapErrorBoundaryState = {
    hasError: false,
  };

  public static getDerivedStateFromError(): MapErrorBoundaryState {
    return { hasError: true };
  }

  public componentDidUpdate(prevProps: MapErrorBoundaryProps) {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false });
    }
  }

  public componentDidCatch(error: Error) {
    console.warn('Mapa entrou em modo de contingência:', error.message);
    this.props.onMapError?.(error);
  }

  public render() {
    if (this.state.hasError) {
      return this.props.fallback;
    }
    return this.props.children;
  }
}
