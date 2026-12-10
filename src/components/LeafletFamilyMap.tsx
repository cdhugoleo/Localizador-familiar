import React, { useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import {
  Battery,
  BatteryCharging,
  ExternalLink,
  EyeOff,
  LocateFixed,
  Navigation,
  Route as RouteIcon,
  Shield,
  Users,
  X,
} from 'lucide-react';
import type { AppTheme } from '../hooks/useTheme';
import { useRelativeTimeTick } from '../hooks/useRelativeTimeTick';
import {
  DEFAULT_BRAZIL_CENTER,
  calculateDistanceMeters,
  formatCoords,
  formatDistance,
  formatRelativeTime,
  getMatchingSafeZones,
} from '../lib/geo';
import type { FamilyDevice, LatLngLiteral, SafeZone } from '../types/family';

interface LeafletFamilyMapProps {
  theme: AppTheme;
  devices: FamilyDevice[];
  safeZones: SafeZone[];
  myDevice: FamilyDevice | null;
  selectedDeviceId: string | null;
  alertDeviceIds: Set<string>;
  onSelectDeviceId: (id: string | null) => void;
  focusTarget: LatLngLiteral | null;
  mapPickingMode: boolean;
  onMapPickCoords: (coords: LatLngLiteral) => void;
  draftZoneCoords: LatLngLiteral | null;
  draftZoneRadius: number;
  routeTargetDevice: FamilyDevice | null;
  onRequestRouteToDevice: (device: FamilyDevice | null) => void;
  onRequestLocationToDevice?: (device: FamilyDevice) => void;
  requestingLocationDeviceId?: string | null;
  onMapLoaded?: () => void;
  onExternalMapOpen?: () => void;
  onCloseMap?: () => void;
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getInitials(name: string): string {
  const initials = name
    .split(' ')
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() || '')
    .join('');
  return escapeHtml(initials || 'F');
}

export const LeafletFamilyMap: React.FC<LeafletFamilyMapProps> = ({
  theme,
  devices,
  safeZones,
  myDevice,
  selectedDeviceId,
  alertDeviceIds,
  onSelectDeviceId,
  focusTarget,
  mapPickingMode,
  onMapPickCoords,
  draftZoneCoords,
  draftZoneRadius,
  routeTargetDevice,
  onRequestRouteToDevice,
  onRequestLocationToDevice,
  requestingLocationDeviceId,
  onMapLoaded,
  onExternalMapOpen,
  onCloseMap,
}) => {
  useRelativeTimeTick(15_000);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const tileLayerRef = useRef<L.TileLayer | null>(null);
  const markersLayerRef = useRef<L.LayerGroup | null>(null);
  const zonesLayerRef = useRef<L.LayerGroup | null>(null);
  const routeLayerRef = useRef<L.LayerGroup | null>(null);
  const hasInitialFitRef = useRef(false);

  const onSelectRef = useRef(onSelectDeviceId);
  onSelectRef.current = onSelectDeviceId;
  const onPickRef = useRef(onMapPickCoords);
  onPickRef.current = onMapPickCoords;
  const mapPickingRef = useRef(mapPickingMode);
  mapPickingRef.current = mapPickingMode;
  const onMapLoadedRef = useRef(onMapLoaded);
  onMapLoadedRef.current = onMapLoaded;

  const [mapStyle, setMapStyle] = useState<'street' | 'satellite'>('street');
  const [fitTrigger, setFitTrigger] = useState(0);

  const validDevices = useMemo(
    () =>
      devices.filter(
        (d) =>
          Number.isFinite(d.lat) &&
          Number.isFinite(d.lng) &&
          Math.abs(d.lat) <= 90 &&
          Math.abs(d.lng) <= 180
      ),
    [devices]
  );

  const selectedDevice = useMemo(
    () => validDevices.find((d) => d.deviceId === selectedDeviceId) ?? null,
    [validDevices, selectedDeviceId]
  );

  // Initialize Leaflet map instance once
  useEffect(() => {
    const el = containerRef.current;
    if (!el || mapRef.current) return;

    const initialCenter: [number, number] =
      focusTarget && Number.isFinite(focusTarget.lat) && Number.isFinite(focusTarget.lng)
        ? [focusTarget.lat, focusTarget.lng]
        : myDevice && Number.isFinite(myDevice.lat) && Number.isFinite(myDevice.lng)
          ? [myDevice.lat, myDevice.lng]
          : [DEFAULT_BRAZIL_CENTER.lat, DEFAULT_BRAZIL_CENTER.lng];

    const map = L.map(el, {
      center: initialCenter,
      zoom: focusTarget || myDevice ? 15 : 5,
      zoomControl: false,
      attributionControl: true,
    });

    L.control.zoom({ position: 'bottomright' }).addTo(map);

    const zonesLayer = L.layerGroup().addTo(map);
    const routeLayer = L.layerGroup().addTo(map);
    const markersLayer = L.layerGroup().addTo(map);

    map.on('click', (evt: L.LeafletMouseEvent) => {
      if (mapPickingRef.current) {
        onPickRef.current({ lat: evt.latlng.lat, lng: evt.latlng.lng });
      }
    });

    mapRef.current = map;
    zonesLayerRef.current = zonesLayer;
    routeLayerRef.current = routeLayer;
    markersLayerRef.current = markersLayer;

    const resizeObserver = new ResizeObserver(() => {
      map.invalidateSize();
    });
    resizeObserver.observe(el);

    onMapLoadedRef.current?.();

    return () => {
      resizeObserver.disconnect();
      map.remove();
      mapRef.current = null;
      tileLayerRef.current = null;
      markersLayerRef.current = null;
      zonesLayerRef.current = null;
      routeLayerRef.current = null;
      hasInitialFitRef.current = false;
    };
  }, []);

  const [osmBlocked, setOsmBlocked] = useState(false);

  // Update tile layer for light/dark theme or satellite toggle
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    if (tileLayerRef.current) {
      map.removeLayer(tileLayerRef.current);
      tileLayerRef.current = null;
    }

    let url = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
    let attribution = '&copy; OpenStreetMap';
    let className = theme === 'dark' ? 'sf-osm-dark-tiles' : '';

    if (mapStyle === 'satellite') {
      url =
        'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}';
      attribution = 'Tiles &copy; Esri';
      className = '';
    } else if (osmBlocked) {
      url =
        'https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}';
      attribution = 'Tiles &copy; Esri';
    }

    let errorCount = 0;
    const layer = L.tileLayer(url, {
      maxZoom: 19,
      attribution,
      className,
    });

    if (mapStyle === 'street' && !osmBlocked) {
      layer.on('tileerror', () => {
        errorCount += 1;
        if (errorCount >= 3) {
          setOsmBlocked(true);
        }
      });
    }

    layer.addTo(map);
    layer.bringToBack();
    tileLayerRef.current = layer;
  }, [mapStyle, theme, osmBlocked]);

  // Update safe zones and draft zone
  useEffect(() => {
    const zonesLayer = zonesLayerRef.current;
    if (!zonesLayer) return;
    zonesLayer.clearLayers();

    safeZones.forEach((zone) => {
      if (!Number.isFinite(zone.lat) || !Number.isFinite(zone.lng)) return;
      L.circle([zone.lat, zone.lng], {
        radius: zone.radiusMeters,
        color: '#0D9488',
        weight: 2,
        opacity: 0.7,
        fillColor: '#0D9488',
        fillOpacity: 0.14,
      })
        .bindTooltip(zone.name, { direction: 'center' })
        .addTo(zonesLayer);
    });

    if (draftZoneCoords && Number.isFinite(draftZoneCoords.lat) && Number.isFinite(draftZoneCoords.lng)) {
      L.circle([draftZoneCoords.lat, draftZoneCoords.lng], {
        radius: draftZoneRadius,
        color: '#1D4ED8',
        weight: 2,
        dashArray: '6 4',
        fillColor: '#1D4ED8',
        fillOpacity: 0.16,
      }).addTo(zonesLayer);
    }
  }, [safeZones, draftZoneCoords, draftZoneRadius]);

  // Update markers
  useEffect(() => {
    const map = mapRef.current;
    const markersLayer = markersLayerRef.current;
    if (!map || !markersLayer) return;

    markersLayer.clearLayers();

    validDevices.forEach((device) => {
      const hasAlert = alertDeviceIds.has(device.deviceId);
      const isSelected = device.deviceId === selectedDeviceId;
      const isMine = device.deviceId === myDevice?.deviceId;
      const bg = hasAlert ? '#B91C1C' : device.avatarColor || '#1D4ED8';
      const borderColor = hasAlert
        ? '#FCA5A5'
        : isSelected
          ? '#0F172A'
          : '#FFFFFF';
      const ringShadow = hasAlert
        ? '0 0 0 6px rgba(220,38,38,0.28)'
        : isSelected
          ? '0 0 0 4px rgba(29,78,216,0.35)'
          : '0 2px 8px rgba(15,23,42,0.35)';
      const firstName = escapeHtml(
        (device.displayName || 'Familiar').split(' ')[0] + (isMine ? ' (Você)' : '')
      );

      const icon = L.divIcon({
        className: '',
        iconSize: [42, 54],
        iconAnchor: [21, 21],
        html: `<div style="display:flex;flex-direction:column;align-items:center;pointer-events:auto;">
          <div style="width:38px;height:38px;border-radius:9999px;background:${escapeHtml(bg)};border:3px solid ${borderColor};box-shadow:${ringShadow};color:#fff;font-weight:700;font-size:12px;display:flex;align-items:center;justify-content:center;${!device.sharingEnabled ? 'opacity:0.6;' : ''}">${getInitials(device.displayName)}</div>
          <div style="margin-top:3px;padding:1px 6px;border-radius:6px;background:rgba(15,23,42,0.86);color:#fff;font-size:10px;font-weight:600;white-space:nowrap;max-width:110px;overflow:hidden;text-overflow:ellipsis;">${firstName}</div>
        </div>`,
      });

      const marker = L.marker([device.lat, device.lng], {
        icon,
        zIndexOffset: hasAlert ? 500 : isSelected ? 300 : 100,
      });

      marker.on('click', () => {
        if (!mapPickingRef.current) {
          onSelectRef.current(device.deviceId);
        }
      });

      marker.addTo(markersLayer);
    });

    if (!hasInitialFitRef.current && validDevices.length > 0 && !focusTarget) {
      hasInitialFitRef.current = true;
      if (validDevices.length === 1) {
        map.setView([validDevices[0].lat, validDevices[0].lng], 15);
      } else {
        const bounds = L.latLngBounds(validDevices.map((d) => [d.lat, d.lng] as [number, number]));
        map.fitBounds(bounds, { padding: [56, 56], maxZoom: 15 });
      }
    }
  }, [validDevices, alertDeviceIds, selectedDeviceId, myDevice?.deviceId, focusTarget]);

  // Fit all devices when requested
  useEffect(() => {
    if (fitTrigger === 0) return;
    const map = mapRef.current;
    if (!map || validDevices.length === 0) return;
    if (validDevices.length === 1) {
      map.flyTo([validDevices[0].lat, validDevices[0].lng], 16, { duration: 0.45 });
    } else {
      const bounds = L.latLngBounds(validDevices.map((d) => [d.lat, d.lng] as [number, number]));
      map.fitBounds(bounds, { padding: [56, 56], maxZoom: 16 });
    }
  }, [fitTrigger, validDevices]);

  // Pan to focusTarget when it changes (unless showing a full route)
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !focusTarget || routeTargetDevice) return;
    if (!Number.isFinite(focusTarget.lat) || !Number.isFinite(focusTarget.lng)) return;
    map.flyTo([focusTarget.lat, focusTarget.lng], Math.max(map.getZoom(), 15), {
      duration: 0.45,
    });
  }, [focusTarget, routeTargetDevice]);

  // Draw route line between myDevice and routeTargetDevice
  useEffect(() => {
    const map = mapRef.current;
    const routeLayer = routeLayerRef.current;
    if (!map || !routeLayer) return;

    routeLayer.clearLayers();
    if (!myDevice || !routeTargetDevice) return;
    if (
      !Number.isFinite(myDevice.lat) ||
      !Number.isFinite(myDevice.lng) ||
      !Number.isFinite(routeTargetDevice.lat) ||
      !Number.isFinite(routeTargetDevice.lng)
    ) {
      return;
    }

    const pts: [number, number][] = [
      [myDevice.lat, myDevice.lng],
      [routeTargetDevice.lat, routeTargetDevice.lng],
    ];
    L.polyline(pts, {
      color: '#1D4ED8',
      weight: 4,
      opacity: 0.85,
      dashArray: '8 6',
    }).addTo(routeLayer);

    map.fitBounds(L.latLngBounds(pts), { padding: [70, 70], maxZoom: 16 });
  }, [myDevice, routeTargetDevice]);

  const routeDistanceMeters =
    myDevice && routeTargetDevice
      ? calculateDistanceMeters(
          { lat: myDevice.lat, lng: myDevice.lng },
          { lat: routeTargetDevice.lat, lng: routeTargetDevice.lng }
        )
      : null;

  return (
    <div className="relative w-full h-full bg-slate-100 dark:bg-slate-950 isolate overflow-hidden">
      <div
        ref={containerRef}
        className={`w-full h-full relative isolate z-0 ${mapPickingMode ? 'cursor-crosshair' : ''}`}
      />

      {mapPickingMode && (
        <div className="absolute top-14 sm:top-4 left-3 right-3 sm:left-1/2 sm:right-auto sm:-translate-x-1/2 z-20 px-4 py-2 bg-slate-900 text-white text-xs font-medium rounded-lg shadow-md text-center">
          Toque em qualquer ponto do mapa para posicionar a Zona Segura
        </div>
      )}

      <div className="absolute top-3 right-3 z-20 flex flex-wrap items-center justify-end gap-1.5">
        <div className="flex items-center bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg p-0.5 shadow-sm">
          <button
            type="button"
            onClick={() => setMapStyle('street')}
            className={`px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              mapStyle === 'street'
                ? 'bg-slate-900 dark:bg-blue-700 text-white'
                : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            Mapa
          </button>
          <button
            type="button"
            onClick={() => setMapStyle('satellite')}
            className={`px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              mapStyle === 'satellite'
                ? 'bg-slate-900 dark:bg-blue-700 text-white'
                : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            Satélite
          </button>
        </div>

        <button
          type="button"
          onClick={() => setFitTrigger((t) => t + 1)}
          className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-800 dark:text-slate-100 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-lg shadow-sm transition-colors whitespace-nowrap"
        >
          <Users className="w-3.5 h-3.5" />
          Ver todos
        </button>

        {myDevice && (
          <button
            type="button"
            onClick={() => onSelectDeviceId(myDevice.deviceId)}
            aria-label="Centralizar no meu aparelho"
            className="p-2 text-slate-800 dark:text-slate-100 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-lg shadow-sm transition-colors"
          >
            <LocateFixed className="w-4 h-4" />
          </button>
        )}

        {onCloseMap && (
          <button
            type="button"
            onClick={onCloseMap}
            aria-label="Voltar para a lista de posições"
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-slate-800 dark:text-slate-100 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-lg shadow-sm transition-colors whitespace-nowrap"
          >
            <EyeOff className="w-3.5 h-3.5" />
            <span>Lista</span>
          </button>
        )}
      </div>

      {routeTargetDevice && myDevice && (
        <div className="absolute bottom-3 left-3 right-3 sm:left-4 sm:right-auto sm:w-80 z-20 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl p-4 shadow-lg space-y-2.5">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="text-xs font-medium text-blue-700 dark:text-blue-400">
                Direção até familiar
              </p>
              <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100 truncate">
                {routeTargetDevice.displayName} ({routeTargetDevice.deviceName})
              </h3>
            </div>
            <button
              type="button"
              onClick={() => onRequestRouteToDevice(null)}
              aria-label="Fechar rota"
              className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 rounded-md"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {routeDistanceMeters !== null && (
            <div className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 font-mono tabular-nums">
              <Navigation className="w-3.5 h-3.5 text-blue-700 dark:text-blue-400 shrink-0" />
              <span>Distância em linha reta: {formatDistance(routeDistanceMeters)}</span>
            </div>
          )}

          <a
            href={`https://www.google.com/maps/dir/?api=1&destination=${routeTargetDevice.lat},${routeTargetDevice.lng}`}
            target="_blank"
            rel="noopener noreferrer"
            onClick={() => onExternalMapOpen?.()}
            className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-lg transition-colors"
          >
            <ExternalLink className="w-3.5 h-3.5" />
            Navegar no Google Maps
          </a>
        </div>
      )}

      {selectedDevice && !routeTargetDevice && (
        <div className="absolute bottom-3 left-3 right-3 sm:left-4 sm:right-auto sm:w-80 z-20 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl p-4 shadow-lg space-y-2.5">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="text-sm font-bold text-slate-900 dark:text-slate-100 truncate">
                {selectedDevice.displayName}
                {selectedDevice.deviceId === myDevice?.deviceId ? ' (Você)' : ''}
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                {selectedDevice.roleLabel} · {selectedDevice.deviceName}
              </p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <span className="inline-flex items-center gap-1 text-xs font-mono tabular-nums text-slate-700 dark:text-slate-300">
                {selectedDevice.isCharging ? (
                  <BatteryCharging className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" />
                ) : (
                  <Battery className="w-3.5 h-3.5 text-slate-500" />
                )}
                {Math.round(selectedDevice.batteryLevel)}%
              </span>
              <button
                type="button"
                onClick={() => onSelectDeviceId(null)}
                aria-label="Fechar detalhes"
                className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 rounded"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          <div className="text-xs text-slate-600 dark:text-slate-300 space-y-1">
            {(() => {
              const matchingZones = getMatchingSafeZones(
                { lat: selectedDevice.lat, lng: selectedDevice.lng },
                safeZones
              );
              return (
                <div className="flex items-center gap-1.5">
                  <Shield className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400 shrink-0" />
                  <span className="truncate">
                    {matchingZones.length > 0
                      ? `Na zona: ${matchingZones.map((z) => z.name).join(', ')} · GPS em economia`
                      : 'Fora das zonas seguras'}
                  </span>
                </div>
              );
            })()}
            <div className="font-mono text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
              {formatCoords(selectedDevice.lat, selectedDevice.lng)} · ±
              {Math.round(selectedDevice.accuracy)} m
            </div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400">
              Atualizado {formatRelativeTime(selectedDevice.updatedAt?.toDate?.())}
              {myDevice && myDevice.deviceId !== selectedDevice.deviceId && (
                <>
                  {' · '}
                  {formatDistance(
                    calculateDistanceMeters(
                      { lat: myDevice.lat, lng: myDevice.lng },
                      { lat: selectedDevice.lat, lng: selectedDevice.lng }
                    )
                  )}{' '}
                  de você
                </>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
            <a
              href={`https://maps.google.com/?q=${selectedDevice.lat},${selectedDevice.lng}`}
              target="_blank"
              rel="noopener noreferrer"
              onClick={() => onExternalMapOpen?.()}
              className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-lg transition-colors whitespace-nowrap"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              Abrir no Maps
            </a>

            {myDevice && myDevice.deviceId !== selectedDevice.deviceId && (
              <button
                type="button"
                onClick={() => onRequestRouteToDevice(selectedDevice)}
                className="inline-flex items-center justify-center gap-1 px-2.5 py-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-lg transition-colors whitespace-nowrap"
              >
                <RouteIcon className="w-3.5 h-3.5" />
                Traçar rota
              </button>
            )}

            {myDevice &&
              myDevice.deviceId !== selectedDevice.deviceId &&
              !selectedDevice.isSimulated &&
              onRequestLocationToDevice && (
                <button
                  type="button"
                  disabled={requestingLocationDeviceId === selectedDevice.deviceId}
                  onClick={() => onRequestLocationToDevice(selectedDevice)}
                  className="inline-flex items-center justify-center gap-1 px-2.5 py-1.5 text-xs font-semibold text-teal-800 dark:text-teal-200 bg-teal-50 dark:bg-teal-950/60 border border-teal-200 dark:border-teal-900 hover:bg-teal-100 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap"
                >
                  <LocateFixed className="w-3.5 h-3.5" />
                  {requestingLocationDeviceId === selectedDevice.deviceId
                    ? 'Solicitando...'
                    : 'Solicitar'}
                </button>
              )}
          </div>
        </div>
      )}
    </div>
  );
};
