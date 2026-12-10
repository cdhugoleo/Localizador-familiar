import React, { useMemo, useState } from 'react';
import { User } from 'firebase/auth';
import {
  Battery,
  BatteryCharging,
  LocateFixed,
  Navigation,
  Plus,
  Route as RouteIcon,
  Search,
  Smartphone,
  Trash2,
} from 'lucide-react';
import { useRelativeTimeTick } from '../hooks/useRelativeTimeTick';
import {
  AVATAR_PALETTE,
  calculateDistanceMeters,
  DEFAULT_BRAZIL_CENTER,
  formatDistance,
  formatPhoneDisplay,
  formatRelativeTime,
  getMatchingSafeZones,
} from '../lib/geo';
import {
  addSimulatedDevice,
  removeDeviceFromCircle,
  updateDeviceTelemetry,
} from '../services/familyService';
import type {
  FamilyCircle,
  FamilyDevice,
  SafeZone,
} from '../types/family';

interface DeviceListPanelProps {
  user: User;
  circle: FamilyCircle;
  devices: FamilyDevice[];
  safeZones: SafeZone[];
  myDevice: FamilyDevice | null;
  selectedDeviceId: string | null;
  alertDeviceIds: Set<string>;
  onSelectDevice: (device: FamilyDevice) => void;
  onRequestRoute: (device: FamilyDevice) => void;
  onRequestLocationNow?: (device: FamilyDevice) => void;
  requestingLocationDeviceId?: string | null;
}

export const DeviceListPanel: React.FC<DeviceListPanelProps> = ({
  user,
  circle,
  devices,
  safeZones,
  myDevice,
  selectedDeviceId,
  alertDeviceIds,
  onSelectDevice,
  onRequestRoute,
  onRequestLocationNow,
  requestingLocationDeviceId,
}) => {
  useRelativeTimeTick(15_000);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<'all' | 'active' | 'paused'>('all');
  const [showAddSim, setShowAddSim] = useState(false);
  const [simName, setSimName] = useState('');
  const [simRole, setSimRole] = useState('Familiar');
  const [simDeviceName, setSimDeviceName] = useState('');
  const [simColor, setSimColor] = useState<string>(AVATAR_PALETTE[1]);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const filteredDevices = useMemo(() => {
    const q = search.trim().toLowerCase();
    return devices.filter((dev) => {
      if (filter === 'active' && !dev.sharingEnabled) return false;
      if (filter === 'paused' && dev.sharingEnabled) return false;
      if (!q) return true;
      return (
        dev.displayName.toLowerCase().includes(q) ||
        dev.deviceName.toLowerCase().includes(q) ||
        dev.roleLabel.toLowerCase().includes(q)
      );
    });
  }, [devices, filter, search]);

  const handleAddSimulated = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSubmitting(true);
    try {
      const base = myDevice
        ? { lat: myDevice.lat, lng: myDevice.lng }
        : DEFAULT_BRAZIL_CENTER;
      const offsetLat = (Math.random() - 0.5) * 0.012;
      const offsetLng = (Math.random() - 0.5) * 0.012;
      await addSimulatedDevice({
        user,
        circle,
        displayName: simName,
        roleLabel: simRole,
        deviceName: simDeviceName,
        avatarColor: simColor,
        coords: {
          lat: base.lat + offsetLat,
          lng: base.lng + offsetLng,
        },
      });
      setSimName('');
      setSimDeviceName('');
      setShowAddSim(false);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Erro ao adicionar aparelho.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleSimulateStep = async (dev: FamilyDevice) => {
    const stepLat = (Math.random() - 0.45) * 0.0022;
    const stepLng = (Math.random() - 0.45) * 0.0022;
    const nextBattery = Math.max(8, dev.batteryLevel - 1);
    const speed = Math.round(18 + Math.random() * 26);

    await updateDeviceTelemetry({
      circleId: circle.circleId,
      deviceId: dev.deviceId,
      lat: dev.lat + stepLat,
      lng: dev.lng + stepLng,
      accuracy: 10,
      batteryLevel: nextBattery,
      isCharging: false,
      speedKmh: speed,
      movementState: 'moving',
      addressLabel: 'Deslocamento simulado para teste',
      sharingEnabled: true,
    });
    onSelectDevice({
      ...dev,
      lat: dev.lat + stepLat,
      lng: dev.lng + stepLng,
    });
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            {circle.name}
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
            {devices.length}{' '}
            {devices.length === 1 ? 'aparelho conectado' : 'aparelhos conectados'}
          </p>
        </div>
        <button
          type="button"
          onClick={() => setShowAddSim((v) => !v)}
          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-lg transition-colors whitespace-nowrap shrink-0"
        >
          <Plus className="w-3.5 h-3.5" />
          Simular aparelho
        </button>
      </div>

      {showAddSim && (
        <form
          onSubmit={(e) => void handleAddSimulated(e)}
          className="p-3.5 bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 rounded-xl space-y-2.5"
        >
          <p className="text-xs font-medium text-slate-800 dark:text-slate-200">
            Adicionar celular de teste no círculo
          </p>
          <input
            type="text"
            required
            maxLength={50}
            value={simName}
            onChange={(e) => setSimName(e.target.value)}
            placeholder="Nome do familiar (ex.: Lucas)"
            className="w-full px-3 py-2 text-xs bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
          />
          <div className="grid grid-cols-2 gap-2">
            <input
              type="text"
              required
              maxLength={30}
              value={simRole}
              onChange={(e) => setSimRole(e.target.value)}
              placeholder="Vínculo (ex.: Filho)"
              className="w-full px-3 py-2 text-xs bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
            <input
              type="text"
              required
              maxLength={50}
              value={simDeviceName}
              onChange={(e) => setSimDeviceName(e.target.value)}
              placeholder="Aparelho (ex.: Moto G)"
              className="w-full px-3 py-2 text-xs bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
          </div>
          <div className="flex items-center justify-between pt-1">
            <div className="flex items-center gap-1.5">
              {AVATAR_PALETTE.map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => setSimColor(c)}
                  className={`w-5 h-5 rounded-full border-2 ${
                    simColor === c
                      ? 'border-slate-900 dark:border-white'
                      : 'border-transparent'
                  }`}
                  style={{ backgroundColor: c }}
                  aria-label={`Cor ${c}`}
                />
              ))}
            </div>
            <button
              type="submit"
              disabled={submitting}
              className="px-3 py-1.5 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 rounded-lg"
            >
              {submitting ? 'Criando...' : 'Adicionar'}
            </button>
          </div>
          {errorMsg && (
            <p className="text-xs text-red-700 dark:text-red-300">{errorMsg}</p>
          )}
        </form>
      )}

      <div className="space-y-2">
        <div className="relative">
          <Search className="w-3.5 h-3.5 text-slate-400 dark:text-slate-500 absolute left-3 top-2.5" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filtrar por nome ou aparelho..."
            className="w-full pl-8 pr-3 py-2 text-xs bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 border border-slate-200 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
          />
        </div>

        <div className="grid grid-cols-3 gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg">
          <button
            type="button"
            onClick={() => setFilter('all')}
            className={`py-1.5 text-xs font-medium rounded-md transition-colors ${
              filter === 'all'
                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            Todos
          </button>
          <button
            type="button"
            onClick={() => setFilter('active')}
            className={`py-1.5 text-xs font-medium rounded-md transition-colors ${
              filter === 'active'
                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            Ativos
          </button>
          <button
            type="button"
            onClick={() => setFilter('paused')}
            className={`py-1.5 text-xs font-medium rounded-md transition-colors ${
              filter === 'paused'
                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            Pausados
          </button>
        </div>
      </div>

      {filteredDevices.length === 0 ? (
        <div className="p-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl text-center space-y-2">
          <Smartphone className="w-5 h-5 text-slate-400 dark:text-slate-500 mx-auto" />
          <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
            Nenhum aparelho encontrado
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Ajuste o filtro acima ou compartilhe o código de convite{' '}
            <span className="font-mono font-semibold text-slate-800 dark:text-slate-200">
              {circle.inviteCode}
            </span>{' '}
            com sua família.
          </p>
        </div>
      ) : (
        <div className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-xl bg-white dark:bg-slate-900 overflow-hidden">
          {filteredDevices.map((dev) => {
            const isSelected = dev.deviceId === selectedDeviceId;
            const isMine = dev.deviceId === myDevice?.deviceId;
            const hasActiveAlert = alertDeviceIds.has(dev.deviceId);
            const matchingZones = getMatchingSafeZones(
              { lat: dev.lat, lng: dev.lng },
              safeZones
            );
            const initials = dev.displayName
              .split(' ')
              .filter(Boolean)
              .slice(0, 2)
              .map((p) => p[0]?.toUpperCase())
              .join('');

            const distLabel =
              myDevice && !isMine
                ? formatDistance(
                    calculateDistanceMeters(
                      { lat: myDevice.lat, lng: myDevice.lng },
                      { lat: dev.lat, lng: dev.lng }
                    )
                  )
                : null;

            return (
              <div
                key={dev.deviceId}
                className={`p-3.5 transition-colors ${
                  hasActiveAlert
                    ? 'bg-red-50/85 dark:bg-red-950/35'
                    : isSelected
                      ? 'bg-blue-50/70 dark:bg-blue-950/35'
                      : 'hover:bg-slate-50 dark:hover:bg-slate-800/60'
                }`}
              >
                <div className="flex items-start gap-3">
                  <button
                    type="button"
                    onClick={() => onSelectDevice(dev)}
                    className="flex items-start gap-3 flex-1 min-w-0 text-left"
                  >
                    <div
                      className={`w-10 h-10 rounded-full flex items-center justify-center text-white text-xs font-bold shrink-0 ${
                        !dev.sharingEnabled ? 'opacity-55' : ''
                      }`}
                      style={{ backgroundColor: dev.avatarColor }}
                    >
                      {initials || 'F'}
                    </div>
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                          {dev.displayName}
                          {isMine ? ' (Você)' : ''}
                        </span>
                        <span className="text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums shrink-0">
                          {formatRelativeTime(dev.updatedAt?.toDate?.())}
                        </span>
                      </div>

                      <div className="flex items-center flex-wrap gap-x-1.5 gap-y-0.5 text-xs text-slate-600 dark:text-slate-300">
                        <span className="truncate">{dev.deviceName}</span>
                        <span aria-hidden="true">·</span>
                        <span className="inline-flex items-center gap-0.5 font-mono tabular-nums">
                          {dev.isCharging ? (
                            <BatteryCharging className="w-3 h-3 text-teal-700 dark:text-teal-400" />
                          ) : (
                            <Battery
                              className={`w-3 h-3 ${
                                dev.batteryLevel <= 20
                                  ? 'text-amber-600 dark:text-amber-400'
                                  : 'text-slate-500 dark:text-slate-400'
                              }`}
                            />
                          )}
                          {Math.round(dev.batteryLevel)}%
                        </span>
                        {distLabel && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono tabular-nums">
                              {distLabel}
                            </span>
                          </>
                        )}
                      </div>

                      <div className="text-xs">
                        {hasActiveAlert ? (
                          <span className="text-red-700 dark:text-red-400 font-semibold">
                            Pedido de socorro ativo
                          </span>
                        ) : !dev.sharingEnabled ? (
                          <span className="text-amber-700 dark:text-amber-400 font-medium">
                            Compartilhamento pausado
                          </span>
                        ) : matchingZones.length > 0 ? (
                          <span className="text-teal-700 dark:text-teal-400 font-medium">
                            Na zona: {matchingZones[0].name} · GPS em economia
                          </span>
                        ) : dev.movementState === 'moving' ? (
                          <span className="text-blue-700 dark:text-blue-400 font-medium tabular-nums">
                            Em movimento · {Math.round(dev.speedKmh)} km/h
                          </span>
                        ) : (
                          <span className="text-slate-500 dark:text-slate-400">
                            {dev.isSimulated
                              ? 'Dispositivo de teste · Parado'
                              : 'Localização ativa · Parado'}
                          </span>
                        )}
                      </div>
                      {!dev.isSimulated && (
                        <div className="text-[11px] font-mono tabular-nums">
                          {dev.phoneNumber ? (
                            <span className="text-slate-500 dark:text-slate-400">
                              SMS: {formatPhoneDisplay(dev.phoneNumber)}
                            </span>
                          ) : (
                            <span className="text-amber-700 dark:text-amber-400 font-sans">
                              {isMine
                                ? 'Cadastre seu celular na aba Conta para receber SMS'
                                : 'Sem celular cadastrado para SMS'}
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                  </button>
                </div>

                <div className="mt-2.5 pt-2 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2">
                  <div className="flex items-center flex-wrap gap-x-3 gap-y-1.5">
                    {!isMine && myDevice && (
                      <button
                        type="button"
                        onClick={() => onRequestRoute(dev)}
                        className="inline-flex items-center gap-1 text-xs font-medium text-blue-700 dark:text-blue-400 hover:text-blue-900 dark:hover:text-blue-300 transition-colors"
                      >
                        <RouteIcon className="w-3.5 h-3.5" />
                        Traçar rota
                      </button>
                    )}
                    {!isMine && !dev.isSimulated && onRequestLocationNow && (
                      <button
                        type="button"
                        disabled={requestingLocationDeviceId === dev.deviceId}
                        onClick={() => onRequestLocationNow(dev)}
                        className="inline-flex items-center gap-1 text-xs font-medium text-teal-700 dark:text-teal-400 hover:text-teal-900 dark:hover:text-teal-300 disabled:opacity-60 transition-colors"
                      >
                        <LocateFixed className="w-3.5 h-3.5" />
                        {requestingLocationDeviceId === dev.deviceId
                          ? 'Solicitando...'
                          : 'Solicitar posição'}
                      </button>
                    )}
                    {dev.isSimulated && dev.ownerUid === user.uid && (
                      <button
                        type="button"
                        onClick={() => void handleSimulateStep(dev)}
                        className="inline-flex items-center gap-1 text-xs font-medium text-teal-700 dark:text-teal-400 hover:text-teal-900 dark:hover:text-teal-300 transition-colors"
                      >
                        <Navigation className="w-3.5 h-3.5" />
                        Mover no mapa
                      </button>
                    )}
                  </div>

                  {dev.isSimulated &&
                    (dev.ownerUid === user.uid ||
                      circle.ownerId === user.uid) && (
                      <button
                        type="button"
                        onClick={() =>
                          void removeDeviceFromCircle({
                            circleId: circle.circleId,
                            deviceId: dev.deviceId,
                          })
                        }
                        aria-label={`Remover ${dev.displayName}`}
                        className="p-1 text-slate-400 hover:text-red-700 dark:hover:text-red-400 transition-colors"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
