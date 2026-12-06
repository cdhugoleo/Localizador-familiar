import React from 'react';
import { BellOff, X } from 'lucide-react';
import type { NotifPermissionState } from '../lib/notifications';

interface NotificationGuideModalProps {
  open: boolean;
  permission: NotifPermissionState;
  feedback: string | null;
  onClose: () => void;
  onVerifyPermission: () => void;
}

export const NotificationGuideModal: React.FC<NotificationGuideModalProps> = ({
  open,
  permission,
  feedback,
  onClose,
  onVerifyPermission,
}) => {
  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="notif-settings-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/65 p-4"
    >
      <div className="w-full max-w-sm max-h-[90vh] overflow-y-auto rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 p-5 shadow-xl space-y-3.5">
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-2">
            <BellOff className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
            <h3
              id="notif-settings-title"
              className="text-sm font-bold text-slate-900 dark:text-slate-100"
            >
              Liberar notificações no celular
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar guia"
            className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 rounded"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
          {permission === 'unsupported'
            ? 'Este navegador ainda não permite notificações diretas. Para receber alertas de Socorro e Check-in mesmo com o app fechado, siga os passos do seu aparelho:'
            : 'Por segurança do Android e do iOS, aplicativos da web não conseguem abrir os ajustes do aparelho diretamente por um link. Siga um dos caminhos abaixo:'}
        </p>

        <div className="space-y-2.5 text-xs text-slate-700 dark:text-slate-300 leading-relaxed">
          <div className="p-3 bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 rounded-lg space-y-1">
            <p className="font-semibold text-slate-900 dark:text-slate-100">
              Pelo ícone instalado no Android:
            </p>
            <ol className="list-decimal pl-4 space-y-1">
              <li>
                Segure o dedo no ícone <strong>Segurança Familiar</strong> na tela inicial.
              </li>
              <li>
                Toque em <strong>Informações do app (ⓘ)</strong> →{' '}
                <strong>Notificações</strong>.
              </li>
              <li>
                Ative <strong>Permitir notificações</strong>, som e pop-up na tela de bloqueio.
              </li>
            </ol>
          </div>

          <div className="p-3 bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 rounded-lg space-y-1">
            <p className="font-semibold text-slate-900 dark:text-slate-100">
              Pelo navegador Chrome (Android):
            </p>
            <p>
              Toque no ícone de <strong>ajustes / cadeado</strong> ao lado do endereço no topo →{' '}
              <strong>Permissões</strong> → <strong>Notificações</strong> →{' '}
              <strong>Permitir</strong>.
            </p>
          </div>

          <div className="p-3 bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 rounded-lg space-y-1">
            <p className="font-semibold text-slate-900 dark:text-slate-100">
              No iPhone / iPad (iOS 16.4 ou superior):
            </p>
            <ol className="list-decimal pl-4 space-y-1">
              <li>
                Abra o link no <strong>Safari</strong> e toque em{' '}
                <strong>Compartilhar</strong> →{' '}
                <strong>Adicionar à Tela de Início</strong>.
              </li>
              <li>
                Abra o aplicativo pelo novo ícone na tela inicial e toque em{' '}
                <strong>Ativar agora</strong>.
              </li>
            </ol>
          </div>
        </div>

        {feedback && (
          <p className="text-[11px] font-medium text-amber-800 dark:text-amber-200 bg-amber-50 dark:bg-amber-950/60 border border-amber-200 dark:border-amber-900 rounded-lg px-3 py-2">
            {feedback}
          </p>
        )}

        <div className="flex items-center gap-2 pt-1">
          {permission !== 'unsupported' && (
            <button
              type="button"
              onClick={onVerifyPermission}
              className="flex-1 py-2 px-3 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-lg transition-colors"
            >
              Já liberei, verificar
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className={`${
              permission === 'unsupported' ? 'w-full' : ''
            } py-2 px-3 text-xs font-medium text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-lg transition-colors`}
          >
            Fechar
          </button>
        </div>
      </div>
    </div>
  );
};
