import React, { useState } from 'react';
import { BellRing, CheckCircle2, LocateFixed, MapPin } from 'lucide-react';
import { formatCoords, formatRelativeTime } from '../lib/geo';
import type {
  FamilyCheckIn,
  FamilyCircle,
  LatLngLiteral,
} from '../types/family';

export const STANDARD_CHECKIN_MESSAGE = 'check in: estou bem e em segurança';

interface CheckInFeedProps {
  circle: FamilyCircle;
  checkIns: FamilyCheckIn[];
  onFocusCoords: (coords: LatLngLiteral) => void;
  onSendStandardCheckIn: () => void | Promise<void>;
  checkInBusy?: boolean;
  onTriggerDistress: (customMessage?: string) => void | Promise<void>;
  distressSending?: boolean;
  onRequestFamilyLocationNow?: () => void;
  requestingFamilyLocation?: boolean;
}

export const CheckInFeed: React.FC<CheckInFeedProps> = ({
  circle,
  checkIns,
  onFocusCoords,
  onSendStandardCheckIn,
  checkInBusy = false,
  onTriggerDistress,
  distressSending = false,
  onRequestFamilyLocationNow,
  requestingFamilyLocation = false,
}) => {
  const [sosMessage, setSosMessage] = useState('');

  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
          Histórico e Check-ins
        </h2>
        <p className="text-xs text-slate-500 dark:text-slate-400">
          Registros recentes do círculo {circle.name}
        </p>
      </div>

      <div className="p-3.5 bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 rounded-xl space-y-2.5">
        <button
          type="button"
          disabled={checkInBusy}
          onClick={() => void onSendStandardCheckIn()}
          className="w-full inline-flex items-center justify-center gap-2 px-3 py-2.5 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 rounded-lg transition-colors"
        >
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          {checkInBusy ? 'Enviando Check-in...' : 'Fazer Check-in'}
        </button>

        <p className="text-[11px] text-slate-600 dark:text-slate-300 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg px-2.5 py-1.5">
          Mensagem padrão: <span className="font-medium text-slate-900 dark:text-slate-100">{STANDARD_CHECKIN_MESSAGE}</span>
        </p>

        {onRequestFamilyLocationNow && (
          <button
            type="button"
            disabled={checkInBusy || requestingFamilyLocation}
            onClick={onRequestFamilyLocationNow}
            className="w-full inline-flex items-center justify-center gap-2 px-3 py-2 text-xs font-semibold text-teal-800 dark:text-teal-200 bg-teal-50 dark:bg-teal-950/45 hover:bg-teal-100 dark:hover:bg-teal-900/50 border border-teal-200 dark:border-teal-900 rounded-lg transition-colors disabled:opacity-60"
          >
            <LocateFixed className="w-3.5 h-3.5" />
            {requestingFamilyLocation
              ? 'Solicitando posição...'
              : 'Solicitar posição de todos agora'}
          </button>
        )}

        <div className="pt-1 border-t border-slate-200 dark:border-slate-700 space-y-2">
          <input
            type="text"
            maxLength={140}
            value={sosMessage}
            onChange={(e) => setSosMessage(e.target.value)}
            placeholder="Detalhe opcional para Pedido de Socorro..."
            className="w-full px-3 py-2 text-xs bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-red-600"
          />

          <button
            type="button"
            disabled={distressSending}
            onClick={() => {
              const custom = sosMessage.trim() || undefined;
              void Promise.resolve(onTriggerDistress(custom)).then(() => {
                if (custom) setSosMessage('');
              });
            }}
            className="w-full inline-flex items-center justify-center gap-2 px-3 py-2 text-xs font-semibold text-red-800 dark:text-red-200 bg-red-50 dark:bg-red-950/50 hover:bg-red-100 dark:hover:bg-red-900/50 border border-red-200 dark:border-red-900 rounded-lg transition-colors disabled:opacity-60"
          >
            <BellRing className="w-3.5 h-3.5" />
            {distressSending
              ? 'Enviando Pedido de Socorro...'
              : sosMessage.trim()
                ? 'Enviar Socorro com esta mensagem'
                : 'Enviar Pedido de Socorro agora'}
          </button>
        </div>
      </div>

      {checkIns.length === 0 ? (
        <div className="p-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl text-center space-y-2">
          <CheckCircle2 className="w-5 h-5 text-slate-400 dark:text-slate-500 mx-auto" />
          <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
            Nenhum check-in registrado
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Toque em Fazer Check-in acima para avisar sua família que você está bem.
          </p>
        </div>
      ) : (
        <div className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-xl bg-white dark:bg-slate-900 overflow-hidden">
          {checkIns.map((item) => {
            const isAttention = item.type === 'attention';
            const isLocReq = item.type === 'location_request';
            const isZone =
              item.type === 'zone_entry' || item.type === 'zone_exit';
            return (
              <button
                key={item.checkInId}
                type="button"
                onClick={() =>
                  onFocusCoords({ lat: item.lat, lng: item.lng })
                }
                className="w-full text-left p-3.5 hover:bg-slate-50 dark:hover:bg-slate-800/60 transition-colors space-y-1"
              >
                <div className="flex items-center justify-between gap-2">
                  <span
                    className={`text-xs font-semibold ${
                      isAttention
                        ? 'text-red-700 dark:text-red-400'
                        : isLocReq || isZone
                          ? 'text-teal-700 dark:text-teal-400'
                          : 'text-slate-900 dark:text-slate-100'
                    }`}
                  >
                    {item.memberName}
                  </span>
                  <span className="text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                    {formatRelativeTime(item.createdAt?.toDate?.())}
                  </span>
                </div>
                <p className="text-xs text-slate-700 dark:text-slate-300 leading-relaxed">
                  {item.message}
                </p>
                {isAttention && item.acknowledgedAt && (
                  <p className="text-[11px] font-medium text-teal-700 dark:text-teal-400">
                    Ciente confirmado por {item.acknowledgedByName || 'familiar'}
                  </p>
                )}
                {isLocReq && item.acknowledgedAt && (
                  <p className="text-[11px] font-medium text-teal-700 dark:text-teal-400">
                    Posição atualizada por {item.acknowledgedByName || 'familiar'}
                  </p>
                )}
                <div className="flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
                  <MapPin className="w-3 h-3 shrink-0" />
                  <span className="truncate">{item.deviceName}</span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums">
                    {formatCoords(item.lat, item.lng)}
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};
