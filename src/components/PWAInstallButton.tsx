import React, { useState } from 'react';
import { CheckCircle2, Download, RefreshCw, Smartphone, X } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';
import { isRunningInsideNativeAndroidApk } from '../lib/nativeAndroidBridge';
import { checkForPWAUpdateNow } from '../lib/pwaUpdater';

interface PWAInstallButtonProps {
  variant?: 'button' | 'card';
}

export const PWAInstallButton: React.FC<PWAInstallButtonProps> = ({
  variant = 'button',
}) => {
  const { isInstallable, isInstalled, isIOS, isAndroid, install } =
    usePWAInstall();
  const [guidePlatform, setGuidePlatform] = useState<'android' | 'ios' | null>(
    null
  );
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updateMsg, setUpdateMsg] = useState<string | null>(null);

  if (isRunningInsideNativeAndroidApk()) {
    return null;
  }

  const renderGuideModal = () => {
    if (!guidePlatform) return null;
    return (
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="pwa-guide-title"
        className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/65 p-4"
      >
        <div className="w-full max-w-sm rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 p-5 shadow-xl space-y-4">
          <div className="flex items-start justify-between gap-2">
            <h3
              id="pwa-guide-title"
              className="text-base font-bold text-slate-900 dark:text-slate-100"
            >
              {guidePlatform === 'android'
                ? 'Instalar no Android'
                : 'Instalar no iPhone / iPad'}
            </h3>
            <button
              type="button"
              onClick={() => setGuidePlatform(null)}
              aria-label="Fechar instruções"
              className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 rounded"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {guidePlatform === 'android' ? (
            <ol className="text-xs text-slate-700 dark:text-slate-300 space-y-2 list-decimal pl-4 leading-relaxed">
              <li>
                Abra o link no navegador <strong>Google Chrome</strong> (se
                abriu dentro do WhatsApp, toque nos 3 pontinhos e selecione{' '}
                <strong>Abrir no Chrome</strong>).
              </li>
              <li>
                Faça login e aguarde o mapa carregar. Se já houver um atalho antigo na tela inicial mostrando o endereço no topo, remova-o antes.
              </li>
              <li>
                Toque no menu <strong>⋮</strong> do Chrome (canto superior direito) e escolha{' '}
                <strong>Instalar aplicativo</strong> → <strong>Instalar</strong> (evite a opção{' '}
                <em>Criar atalho</em>, pois ela mantém a barra de link visível no topo).
              </li>
            </ol>
          ) : (
            <ol className="text-xs text-slate-700 dark:text-slate-300 space-y-2 list-decimal pl-4 leading-relaxed">
              <li>
                Abra o link no navegador <strong>Safari</strong>.
              </li>
              <li>
                Toque no botão <strong>Compartilhar</strong> na barra inferior.
              </li>
              <li>
                Role e toque em <strong>Adicionar à Tela de Início</strong>.
              </li>
            </ol>
          )}

          <button
            type="button"
            onClick={() => setGuidePlatform(null)}
            className="w-full py-2 px-4 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-lg transition-colors"
          >
            Entendi
          </button>
        </div>
      </div>
    );
  };

  if (isInstalled) {
    if (variant !== 'card') {
      return null;
    }

    return (
      <>
        <div className="p-4 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl space-y-2.5">
          <div className="flex items-start gap-2">
            <CheckCircle2 className="w-4 h-4 text-teal-700 dark:text-teal-400 shrink-0 mt-0.5" />
            <div className="space-y-0.5">
              <p className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                App instalado neste celular
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                As atualizações são baixadas automaticamente sempre que você abre o app.
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={checkingUpdate}
              onClick={() => {
                setCheckingUpdate(true);
                setUpdateMsg(null);
                void checkForPWAUpdateNow()
                  .then((res) => {
                    if (res === 'updated') {
                      setUpdateMsg('Nova versão aplicada!');
                    } else if (res === 'up-to-date') {
                      setUpdateMsg('Você já está na versão mais recente.');
                    } else {
                      setUpdateMsg('Reabra o app conectado à internet.');
                    }
                  })
                  .finally(() => setCheckingUpdate(false));
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-blue-700 dark:text-blue-300 bg-blue-50 dark:bg-blue-950/60 hover:bg-blue-100 dark:hover:bg-blue-900/60 border border-blue-200 dark:border-blue-800 rounded-lg transition-colors whitespace-nowrap disabled:opacity-60"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${checkingUpdate ? 'animate-spin' : ''}`}
              />
              {checkingUpdate ? 'Verificando...' : 'Verificar atualização'}
            </button>
            <button
              type="button"
              onClick={() => setGuidePlatform(isIOS ? 'ios' : 'android')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 rounded-lg transition-colors whitespace-nowrap"
            >
              <Smartphone className="w-3.5 h-3.5" />
              Instalar em outro celular
            </button>
          </div>
          {updateMsg && (
            <p className="text-[11px] font-medium text-teal-700 dark:text-teal-400">
              {updateMsg}
            </p>
          )}
        </div>
        {renderGuideModal()}
      </>
    );
  }

  if (isInstallable) {
    const installBtnLabel = isAndroid ? 'Instalar no Android' : 'Instalar App';
    if (variant === 'card') {
      return (
        <div className="p-4 bg-blue-50/70 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-900 rounded-xl flex items-center justify-between gap-3">
          <div className="space-y-0.5">
            <p className="text-xs font-semibold text-slate-900 dark:text-slate-100">
              Instalar no Android
            </p>
            <p className="text-xs text-slate-600 dark:text-slate-300">
              Instale como aplicativo sem barra de endereço e com atualizações automáticas.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void install()}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            <Download className="w-3.5 h-3.5" />
            {installBtnLabel}
          </button>
        </div>
      );
    }

    return (
      <button
        type="button"
        onClick={() => void install()}
        className="inline-flex items-center gap-2 px-4 py-2.5 text-xs sm:text-sm font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-lg transition-colors whitespace-nowrap shrink-0"
      >
        <Download className="w-4 h-4" />
        {installBtnLabel}
      </button>
    );
  }

  const label = isIOS ? 'Instalar no iPhone' : 'Instalar no Android';
  const platform: 'android' | 'ios' = isIOS ? 'ios' : 'android';

  if (variant === 'card') {
    return (
      <>
        <div className="p-4 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl flex items-center justify-between gap-3">
          <div className="space-y-0.5">
            <p className="text-xs font-semibold text-slate-900 dark:text-slate-100">
              {isIOS ? 'Instalar no celular' : 'Instalar no Android'}
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Use na tela inicial sem barra de link e com atualização automática.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setGuidePlatform(platform)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            <Smartphone className="w-3.5 h-3.5" />
            {label}
          </button>
        </div>
        {renderGuideModal()}
      </>
    );
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setGuidePlatform(platform)}
        className="inline-flex items-center gap-2 px-4 py-2.5 text-xs sm:text-sm font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg transition-colors whitespace-nowrap shrink-0"
      >
        <Smartphone className="w-4 h-4 text-blue-700 dark:text-blue-400" />
        {label}
      </button>
      {renderGuideModal()}
    </>
  );
};
