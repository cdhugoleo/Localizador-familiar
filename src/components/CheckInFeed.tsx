import React, { useState } from 'react';
import { User } from 'firebase/auth';
import { BellRing, CheckCircle2, LocateFixed, MapPin, Send } from 'lucide-react';
import { formatCoords, formatRelativeTime } from '../lib/geo';
import { createFamilyCheckIn } from '../services/familyService';
import type {
  CheckInType,
  FamilyCheckIn,
  FamilyCircle,
  FamilyDevice,
  LatLngLiteral,
} from '../types/family';

interface CheckInFeedProps {
  user: User;
  circle: FamilyCircle;
  myDevice: FamilyDevice | null;
  extraMemberUids?: string[];
  checkIns: FamilyCheckIn[];
  onFocusCoords: (coords: LatLngLiteral) => void;
  onTriggerDistress: (customMessage?: string) => void | Promise<void>;
  distressSending?: boolean;
  onRequestFamilyLocationNow?: () => void;
  requestingFamilyLocation?: boolean;
}

const QUICK_MESSAGES = [
  'Cheguei bem ao destino',
  'Saindo agora para casa',
  'Tudo tranquilo por aqui',
];

export const CheckInFeed: React.FC<CheckInFeedProps> = ({
  user,
  circle,
  myDevice,
  extraMemberUids,
  checkIns,
  onFocusCoords,
  onTriggerDistress,
  distressSending = false,
  onRequestFamilyLocationNow,
  requestingFamilyLocation = false,
}) => {
  const [message, setMessage] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [sentMsg, setSentMsg] = useState<string | null>(null);

  const sendEvent = async (type: CheckInType, text: string) => {
    if (!myDevice) {
      setErrorMsg('Seu aparelho principal ainda não está vinculado ao círculo.');
      return;
    }
    const trimmed = text.trim();
    if (!trimmed) return;
    setErrorMsg(null);
    setSentMsg(null);
    setSubmitting(true);
    try {
      await createFamilyCheckIn({
        user,
        circle,
        device: myDevice,
        type,
        message: trimmed,
        extraMemberUids,
      });
      if (type === 'checkin') {
        setMessage('');
        setSentMsg('Mensagem enviada para todos do círculo.');
        window.setTimeout(() => setSentMsg(null), 4000);
      }
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Erro ao registrar check-in.'
      );
    } finally {
      setSubmitting(false);
    }
  };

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

      <div className="p-3.5 bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 rounded-xl space-y-3">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void sendEvent('checkin', message);
          }}
          className="flex gap-2"
        >
          <input
            type="text"
            maxLength={160}
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            placeholder="Mensagem de check-in ou pedido de socorro..."
            className="flex-1 min-w-0 px-3 py-2 text-xs bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
          />
          <button
            type="submit"
            disabled={submitting || !message.trim()}
            aria-label="Enviar check-in"
            className="px-3 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            <Send className="w-3.5 h-3.5" />
          </button>
        </form>

        <div className="flex flex-wrap gap-1.5">
          {QUICK_MESSAGES.map((preset) => (
            <button
              key={preset}
              type="button"
              disabled={submitting}
              onClick={() => void sendEvent('checkin', preset)}
              className="px-2.5 py-1 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:border-blue-400 dark:hover:border-blue-500 hover:text-blue-700 dark:hover:text-blue-300 rounded-md transition-colors"
            >
              {preset}
            </button>
          ))}
        </div>

        {onRequestFamilyLocationNow && (
          <button
            type="button"
            disabled={submitting || requestingFamilyLocation}
            onClick={onRequestFamilyLocationNow}
            className="w-full inline-flex items-center justify-center gap-2 px-3 py-2 text-xs font-semibold text-teal-800 dark:text-teal-200 bg-teal-50 dark:bg-teal-950/45 hover:bg-teal-100 dark:hover:bg-teal-900/50 border border-teal-200 dark:border-teal-900 rounded-lg transition-colors disabled:opacity-60"
          >
            <LocateFixed className="w-3.5 h-3.5" />
            {requestingFamilyLocation
              ? 'Solicitando posição...'
              : 'Solicitar posição de todos agora'}
          </button>
        )}

        <button
          type="button"
          disabled={submitting || distressSending}
          onClick={() => {
            const custom = message.trim() || undefined;
            void Promise.resolve(onTriggerDistress(custom)).then(() => {
              if (custom) setMessage('');
            });
          }}
          className="w-full inline-flex items-center justify-center gap-2 px-3 py-2 text-xs font-semibold text-red-800 dark:text-red-200 bg-red-50 dark:bg-red-950/50 hover:bg-red-100 dark:hover:bg-red-900/50 border border-red-200 dark:border-red-900 rounded-lg transition-colors disabled:opacity-60"
        >
          <BellRing className="w-3.5 h-3.5" />
          {distressSending
            ? 'Enviando Pedido de Socorro...'
            : message.trim()
              ? 'Enviar Socorro com esta mensagem'
              : 'Enviar Pedido de Socorro agora'}
        </button>

        {sentMsg && (
          <p className="text-xs font-medium text-teal-700 dark:text-teal-400">
            {sentMsg}
          </p>
        )}

        {errorMsg && (
          <p className="text-xs text-red-700 dark:text-red-300">{errorMsg}</p>
        )}
      </div>

      {checkIns.length === 0 ? (
        <div className="p-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl text-center space-y-2">
          <CheckCircle2 className="w-5 h-5 text-slate-400 dark:text-slate-500 mx-auto" />
          <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
            Nenhum check-in registrado
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Envie um check-in acima para registrar sua chegada ou atualizar sua família.
          </p>
        </div>
      ) : (
        <div className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-xl bg-white dark:bg-slate-900 overflow-hidden">
          {checkIns.map((item) => {
            const isAttention = item.type === 'attention';
            const isLocReq = item.type === 'location_request';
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
                        : isLocReq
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
