import React, { useState } from 'react';
import { User } from 'firebase/auth';
import { useMapsLibrary } from '@vis.gl/react-google-maps';
import {
  Crosshair,
  LocateFixed,
  Map as MapIcon,
  MapPin,
  Plus,
  Search,
  Trash2,
} from 'lucide-react';
import { useAutocompleteSuggestions } from '../hooks/useAutocompleteSuggestions';
import {
  formatDistance,
  SAFE_ZONE_CATEGORY_LABELS,
} from '../lib/geo';
import { createSafeZone, deleteSafeZone } from '../services/familyService';
import type {
  FamilyCircle,
  FamilyDevice,
  LatLngLiteral,
  SafeZone,
  SafeZoneCategory,
} from '../types/family';

interface SafeZonePlacesFieldProps {
  onSelectPlace: (params: {
    coords: LatLngLiteral;
    address: string;
    displayName: string;
  }) => void;
  onError: (message: string) => void;
}

const SafeZonePlacesField: React.FC<SafeZonePlacesFieldProps> = ({
  onSelectPlace,
  onError,
}) => {
  const placesLib = useMapsLibrary('places');
  const [addressQuery, setAddressQuery] = useState('');

  const {
    suggestions,
    isLoading: searchingAddress,
    error: autocompleteError,
    retry: retryAutocomplete,
    resetSession,
  } = useAutocompleteSuggestions(addressQuery);

  const handleSelectSuggestion = async (
    suggestion: google.maps.places.AutocompleteSuggestion
  ) => {
    if (!placesLib || !suggestion.placePrediction) return;
    const place = suggestion.placePrediction.toPlace();
    try {
      await place.fetchFields({
        fields: ['displayName', 'formattedAddress', 'location'],
      });
      if (place.location) {
        onSelectPlace({
          coords: {
            lat: place.location.lat(),
            lng: place.location.lng(),
          },
          address: place.formattedAddress || suggestion.placePrediction.text.text,
          displayName: place.displayName || 'Zona Segura',
        });
      }
      setAddressQuery('');
      resetSession();
    } catch (err) {
      console.error('Erro ao obter coordenadas do endereço:', err);
      onError('Não foi possível obter as coordenadas deste endereço.');
    }
  };

  return (
    <>
      <div className="relative">
        <Search className="w-3.5 h-3.5 text-slate-400 dark:text-slate-500 absolute left-3 top-2.5" />
        <input
          id="zone-address"
          type="text"
          value={addressQuery}
          onChange={(e) => setAddressQuery(e.target.value)}
          placeholder="Digite rua, bairro ou local..."
          className="w-full pl-8 pr-3 py-2 text-xs bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
        />
      </div>

      {searchingAddress && (
        <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
          Buscando endereços...
        </p>
      )}

      {autocompleteError && (
        <div className="mt-1 text-xs text-red-700 dark:text-red-300 flex items-center justify-between">
          <span>Falha na busca de endereço.</span>
          <button
            type="button"
            onClick={retryAutocomplete}
            className="underline font-medium"
          >
            Tentar novamente
          </button>
        </div>
      )}

      {suggestions.length > 0 && (
        <ul className="mt-1.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg divide-y divide-slate-100 dark:divide-slate-800 max-h-40 overflow-y-auto">
          {suggestions.map((s) => {
            const pred = s.placePrediction;
            if (!pred) return null;
            return (
              <li key={pred.placeId || pred.text.text}>
                <button
                  type="button"
                  onClick={() => void handleSelectSuggestion(s)}
                  className="w-full text-left px-3 py-2 text-xs text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
                >
                  {pred.text.text}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
};

interface SafeZoneManagerProps {
  user: User;
  circle: FamilyCircle;
  safeZones: SafeZone[];
  devices: FamilyDevice[];
  myDevice: FamilyDevice | null;
  mapsReady: boolean;
  onOpenMap: () => void;
  mapPickingMode: boolean;
  onToggleMapPicking: (enabled: boolean) => void;
  draftCoords: LatLngLiteral | null;
  onDraftCoordsChange: (coords: LatLngLiteral | null) => void;
  draftRadius: number;
  onDraftRadiusChange: (radius: number) => void;
  onFocusZone: (zone: SafeZone) => void;
}

const ZONE_COLORS = ['#0F766E', '#1D4ED8', '#B45309', '#7C3AED'] as const;

export const SafeZoneManager: React.FC<SafeZoneManagerProps> = ({
  user,
  circle,
  safeZones,
  devices,
  myDevice,
  mapsReady,
  onOpenMap,
  mapPickingMode,
  onToggleMapPicking,
  draftCoords,
  onDraftCoordsChange,
  draftRadius,
  onDraftRadiusChange,
  onFocusZone,
}) => {
  const [showForm, setShowForm] = useState(false);
  const [name, setName] = useState('');
  const [category, setCategory] = useState<SafeZoneCategory>('home');
  const [color, setColor] = useState<string>(ZONE_COLORS[0]);
  const [selectedAddress, setSelectedAddress] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleCreateZone = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draftCoords) {
      setErrorMsg('Use sua posição atual, busque um endereço ou marque no mapa.');
      return;
    }
    setErrorMsg(null);
    setSubmitting(true);
    try {
      await createSafeZone({
        user,
        circle,
        name,
        category,
        lat: draftCoords.lat,
        lng: draftCoords.lng,
        radiusMeters: draftRadius,
        color,
      });
      setName('');
      setSelectedAddress('');
      onDraftCoordsChange(null);
      onToggleMapPicking(false);
      setShowForm(false);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Erro ao criar zona segura.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = async (zone: SafeZone) => {
    try {
      await deleteSafeZone({ circleId: circle.circleId, zoneId: zone.zoneId });
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Erro ao remover zona segura.'
      );
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Zonas Seguras
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Áreas monitoradas no mapa ({safeZones.length}/20)
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            const next = !showForm;
            setShowForm(next);
            if (!next) {
              onToggleMapPicking(false);
              onDraftCoordsChange(null);
            }
          }}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-lg transition-colors whitespace-nowrap shrink-0"
        >
          <Plus className="w-3.5 h-3.5" />
          {showForm ? 'Fechar' : 'Nova zona'}
        </button>
      </div>

      {showForm && (
        <form
          onSubmit={(e) => void handleCreateZone(e)}
          className="p-4 bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 rounded-xl space-y-3.5"
        >
          <div>
            <label
              htmlFor="zone-name"
              className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
            >
              Nome da zona
            </label>
            <input
              id="zone-name"
              type="text"
              required
              maxLength={50}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Ex.: Casa, Escola Estadual, Trabalho"
              className="w-full px-3 py-2 text-sm bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label
                htmlFor="zone-cat"
                className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
              >
                Categoria
              </label>
              <select
                id="zone-cat"
                value={category}
                onChange={(e) => setCategory(e.target.value as SafeZoneCategory)}
                className="w-full px-2.5 py-2 text-xs bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
              >
                <option value="home">Casa</option>
                <option value="school">Escola</option>
                <option value="work">Trabalho</option>
                <option value="other">Outro local</option>
              </select>
            </div>
            <div>
              <span className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Cor no mapa
              </span>
              <div className="flex items-center gap-1.5 pt-1">
                {ZONE_COLORS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => setColor(c)}
                    className={`w-6 h-6 rounded-full border-2 ${
                      color === c
                        ? 'border-slate-900 dark:border-white scale-110'
                        : 'border-transparent'
                    }`}
                    style={{ backgroundColor: c }}
                    aria-label={`Cor ${c}`}
                  />
                ))}
              </div>
            </div>
          </div>

          <div className="space-y-2">
            <label
              htmlFor="zone-address"
              className="block text-xs font-medium text-slate-700 dark:text-slate-300"
            >
              Definir local da zona segura
            </label>

            {myDevice &&
              Number.isFinite(myDevice.lat) &&
              Number.isFinite(myDevice.lng) && (
                <button
                  type="button"
                  onClick={() => {
                    onDraftCoordsChange({ lat: myDevice.lat, lng: myDevice.lng });
                    setSelectedAddress('Posição atual do seu aparelho');
                    setErrorMsg(null);
                  }}
                  className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-teal-800 dark:text-teal-200 bg-teal-50 dark:bg-teal-950/50 border border-teal-200 dark:border-teal-900 hover:bg-teal-100 dark:hover:bg-teal-900/50 rounded-lg transition-colors"
                >
                  <LocateFixed className="w-3.5 h-3.5" />
                  Usar minha posição atual (GPS)
                </button>
              )}

            {mapsReady ? (
              <SafeZonePlacesField
                onSelectPlace={({ coords, address, displayName }) => {
                  onDraftCoordsChange(coords);
                  setSelectedAddress(address);
                  if (!name.trim()) {
                    setName(displayName);
                  }
                }}
                onError={(msg) => setErrorMsg(msg)}
              />
            ) : (
              <button
                type="button"
                onClick={onOpenMap}
                className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-blue-700 dark:text-blue-300 bg-blue-50 dark:bg-blue-950/60 border border-blue-200 dark:border-blue-800 hover:bg-blue-100 dark:hover:bg-blue-900/60 rounded-lg transition-colors"
              >
                <MapIcon className="w-3.5 h-3.5" />
                Ativar mapa e busca de endereço
              </button>
            )}

            <button
              type="button"
              onClick={() => onToggleMapPicking(!mapPickingMode)}
              className={`w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border transition-colors ${
                mapPickingMode
                  ? 'bg-blue-700 text-white border-blue-700'
                  : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800'
              }`}
            >
              <Crosshair className="w-3.5 h-3.5" />
              {mapPickingMode
                ? 'Clique no mapa para posicionar...'
                : 'Marcar ponto clicando no mapa'}
            </button>

            {draftCoords && (
              <p className="text-xs text-teal-800 dark:text-teal-400 font-mono tabular-nums">
                {selectedAddress ? `${selectedAddress} · ` : ''}
                {draftCoords.lat.toFixed(4)}, {draftCoords.lng.toFixed(4)}
              </p>
            )}
          </div>

          <div>
            <div className="flex items-center justify-between text-xs text-slate-700 dark:text-slate-300 mb-1">
              <span>Raio de cobertura</span>
              <span className="font-mono tabular-nums font-medium">
                {formatDistance(draftRadius)}
              </span>
            </div>
            <input
              type="range"
              min={100}
              max={2000}
              step={50}
              value={draftRadius}
              onChange={(e) => onDraftRadiusChange(Number(e.target.value))}
              className="w-full accent-blue-700"
            />
          </div>

          {errorMsg && (
            <p className="text-xs text-red-700 dark:text-red-200 bg-red-50 dark:bg-red-950/60 border border-red-200 dark:border-red-900 rounded-lg px-3 py-2">
              {errorMsg}
            </p>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="w-full py-2 px-4 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 rounded-lg transition-colors"
          >
            {submitting ? 'Salvando zona...' : 'Salvar Zona Segura'}
          </button>
        </form>
      )}

      {safeZones.length === 0 ? (
        <div className="p-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl text-center space-y-2">
          <MapPin className="w-5 h-5 text-slate-400 dark:text-slate-500 mx-auto" />
          <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
            Nenhuma zona segura cadastrada
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Adicione endereços como Casa ou Escola para acompanhar automaticamente quando os aparelhos entram nessas áreas.
          </p>
        </div>
      ) : (
        <div className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-xl bg-white dark:bg-slate-900 overflow-hidden">
          {safeZones.map((zone) => {
            const insideCount = devices.filter((d) => {
              if (!d.sharingEnabled) return false;
              const dx = (d.lat - zone.lat) * 111320;
              const dy =
                (d.lng - zone.lng) *
                111320 *
                Math.cos((zone.lat * Math.PI) / 180);
              return Math.hypot(dx, dy) <= zone.radiusMeters;
            }).length;

            return (
              <div
                key={zone.zoneId}
                className="p-3.5 flex items-start justify-between gap-3 hover:bg-slate-50 dark:hover:bg-slate-800/60 transition-colors"
              >
                <button
                  type="button"
                  onClick={() => onFocusZone(zone)}
                  className="text-left min-w-0 flex-1 space-y-1"
                >
                  <div className="flex items-center gap-2">
                    <span
                      className="w-2.5 h-2.5 rounded-full shrink-0"
                      style={{ backgroundColor: zone.color }}
                    />
                    <span className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                      {zone.name}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                    <span>{SAFE_ZONE_CATEGORY_LABELS[zone.category]}</span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono">
                      Raio {formatDistance(zone.radiusMeters)}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>
                      {insideCount === 0
                        ? 'Nenhum aparelho no local'
                        : `${insideCount} ${insideCount === 1 ? 'aparelho aqui' : 'aparelhos aqui'}`}
                    </span>
                  </div>
                </button>
                {(zone.createdByUid === user.uid ||
                  circle.ownerId === user.uid) && (
                  <button
                    type="button"
                    onClick={() => void handleDelete(zone)}
                    aria-label={`Excluir zona ${zone.name}`}
                    className="p-2 text-slate-400 hover:text-red-700 dark:hover:text-red-400 rounded-lg transition-colors shrink-0"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
