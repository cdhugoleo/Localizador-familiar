import React, { useEffect, useState } from 'react';
import { User } from 'firebase/auth';
import {
  Bell,
  BellOff,
  Check,
  Copy,
  Download,
  LocateFixed,
  LogOut,
  Map as MapIcon,
  MessageSquareWarning,
  Moon,
  RefreshCw,
  Settings,
  ShieldCheck,
  Sun,
  Volume2,
} from 'lucide-react';
import type { AppTheme } from '../hooks/useTheme';
import { previewDistressSound } from '../lib/distressAudio';
import { AVATAR_PALETTE, formatPhoneDisplay, isResponsavelRole } from '../lib/geo';
import {
  DAILY_MAP_QUOTA_LIMIT,
  getLocalMapUsage,
  getMapsQuotaDateKey,
  getQuotaResetTimeLocal,
  type LocalMapUsageState,
} from '../lib/mapUsage';
import {
  canNativeScheduleExactAlarms,
  getNativeAppVersionInfo,
  hasNativeBackgroundLocationPermission,
  hasNativeSmsPermission,
  isNativeBatteryOptimizationIgnored,
  isRunningInsideNativeAndroidApk,
  requestNativeBackgroundLocationPermission,
  requestNativeExactAlarmPermission,
  requestNativeIgnoreBatteryOptimizations,
  requestNativeSmsPermission,
  subscribeNativeUpdateStatus,
  triggerNativeAppUpdate,
  type NativeAppVersionInfo,
  type NativeUpdateStatus,
} from '../lib/nativeAndroidBridge';
import {
  type NotifPermissionState,
  showTestNotification,
} from '../lib/notifications';
import { updateDeviceProfile } from '../services/familyService';
import type { FamilyCircle, FamilyDevice } from '../types/family';
import { PWAInstallButton } from './PWAInstallButton';

interface PrivacyConsentPanelProps {
  user: User;
  circle: FamilyCircle;
  myDevice: FamilyDevice | null;
  sharingEnabled: boolean;
  onToggleSharing: (enabled: boolean) => void;
  onSyncNow: () => Promise<boolean>;
  syncingLocation: boolean;
  keepScreenAwake: boolean;
  wakeLockSupported: boolean;
  onToggleKeepScreenAwake: (enabled: boolean) => void;
  theme: AppTheme;
  onChangeTheme: (theme: AppTheme) => void;
  gpsError: string | null;
  onLeaveCircle: () => Promise<void>;
  notifPermission: NotifPermissionState;
  onRequestNotifications: () => Promise<void>;
  onOpenNotifGuide: () => void;
  quotaExceeded: boolean;
  inSafeZoneEconomy?: boolean;
  activeSafeZoneNames?: string[];
}

export const PrivacyConsentPanel: React.FC<PrivacyConsentPanelProps> = ({
  user,
  circle,
  myDevice,
  sharingEnabled,
  onToggleSharing,
  onSyncNow,
  syncingLocation,
  keepScreenAwake,
  wakeLockSupported,
  onToggleKeepScreenAwake,
  theme,
  onChangeTheme,
  gpsError,
  onLeaveCircle,
  notifPermission,
  onRequestNotifications,
  onOpenNotifGuide,
  quotaExceeded,
  inSafeZoneEconomy = false,
  activeSafeZoneNames = [],
}) => {
  const isResponsavel = isResponsavelRole(myDevice?.roleLabel);
  const [copied, setCopied] = useState(false);
  const [displayName, setDisplayName] = useState(myDevice?.displayName ?? '');
  const [roleLabel, setRoleLabel] = useState(myDevice?.roleLabel ?? '');
  const [deviceName, setDeviceName] = useState(myDevice?.deviceName ?? '');
  const [phoneNumber, setPhoneNumber] = useState(
    formatPhoneDisplay(myDevice?.phoneNumber) || myDevice?.phoneNumber || ''
  );
  const [avatarColor, setAvatarColor] = useState(
    myDevice?.avatarColor ?? AVATAR_PALETTE[0]
  );
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [notifFeedback, setNotifFeedback] = useState<string | null>(null);
  const [syncFeedback, setSyncFeedback] = useState<string | null>(null);
  const [localMapUsage, setLocalMapUsage] = useState<LocalMapUsageState>(() =>
    getLocalMapUsage()
  );
  const isNativeApk = isRunningInsideNativeAndroidApk();
  const configuredGithubRepo = (import.meta.env.VITE_GITHUB_REPO ?? '').trim();
  const currentBuildNumber =
    (import.meta.env.VITE_APP_BUILD_NUMBER ?? '').trim() || '1';
  const [customGithubRepo, setCustomGithubRepo] = useState<string>(() => {
    try {
      return window.localStorage.getItem('sf_github_repo') ?? '';
    } catch {
      return '';
    }
  });
  const [nativeVersionInfo, setNativeVersionInfo] =
    useState<NativeAppVersionInfo | null>(() => getNativeAppVersionInfo());
  const [batteryOptIgnored, setBatteryOptIgnored] = useState<boolean>(() =>
    isNativeBatteryOptimizationIgnored()
  );
  const [exactAlarmAllowed, setExactAlarmAllowed] = useState<boolean>(() =>
    canNativeScheduleExactAlarms()
  );
  const [bgLocationGranted, setBgLocationGranted] = useState<boolean>(() =>
    hasNativeBackgroundLocationPermission()
  );
  const [smsGranted, setSmsGranted] = useState<boolean>(() =>
    hasNativeSmsPermission()
  );
  const [updateStatus, setUpdateStatus] = useState<NativeUpdateStatus | null>(
    null
  );

  useEffect(() => {
    if (!myDevice) return;
    setDisplayName(myDevice.displayName);
    setRoleLabel(myDevice.roleLabel);
    setDeviceName(myDevice.deviceName);
    setAvatarColor(myDevice.avatarColor);
    setPhoneNumber(
      formatPhoneDisplay(myDevice.phoneNumber) || myDevice.phoneNumber || ''
    );
  }, [
    myDevice?.deviceId,
    myDevice?.displayName,
    myDevice?.roleLabel,
    myDevice?.deviceName,
    myDevice?.avatarColor,
    myDevice?.phoneNumber,
  ]);

  useEffect(() => {
    const refresh = () => setLocalMapUsage(getLocalMapUsage());
    window.addEventListener('sf-map-usage-updated', refresh);
    return () => window.removeEventListener('sf-map-usage-updated', refresh);
  }, []);

  useEffect(() => {
    if (!isNativeApk) return;
    setNativeVersionInfo(getNativeAppVersionInfo());
    const refreshPermissions = () => {
      setBatteryOptIgnored(isNativeBatteryOptimizationIgnored());
      setExactAlarmAllowed(canNativeScheduleExactAlarms());
      setBgLocationGranted(hasNativeBackgroundLocationPermission());
      setSmsGranted(hasNativeSmsPermission());
    };
    refreshPermissions();
    window.addEventListener('focus', refreshPermissions);
    document.addEventListener('visibilitychange', refreshPermissions);
    const unsubUpdate = subscribeNativeUpdateStatus((status) => {
      setUpdateStatus(status);
      if (status.state === 'applied' || status.state === 'up_to_date') {
        setNativeVersionInfo(getNativeAppVersionInfo());
      }
    });
    return () => {
      window.removeEventListener('focus', refreshPermissions);
      document.removeEventListener('visibilitychange', refreshPermissions);
      unsubUpdate();
    };
  }, [isNativeApk]);

  const effectiveGithubRepo =
    configuredGithubRepo ||
    (nativeVersionInfo?.githubRepo ?? '').trim() ||
    customGithubRepo.trim();
  const isUpdatingApp =
    updateStatus?.state === 'checking' || updateStatus?.state === 'downloading';
  const activeBundleDisplay =
    (nativeVersionInfo?.otaVersion && nativeVersionInfo.otaVersion.trim()) ||
    (nativeVersionInfo?.bundledVersion && nativeVersionInfo.bundledVersion.trim()) ||
    currentBuildNumber;

  const handleCheckForAppUpdate = () => {
    if (!effectiveGithubRepo) {
      setUpdateStatus({
        state: 'error',
        message:
          'Informe o repositório GitHub (ex.: seu-usuario/seguranca-familiar) antes de verificar atualizações.',
      });
      return;
    }
    if (!configuredGithubRepo) {
      try {
        window.localStorage.setItem('sf_github_repo', effectiveGithubRepo);
      } catch {
        // Ignore storage errors
      }
    }
    const started = triggerNativeAppUpdate(
      effectiveGithubRepo,
      activeBundleDisplay
    );
    if (!started) {
      setUpdateStatus({
        state: 'error',
        message:
          'Esta versão do APK ainda não possui o atualizador integrado. Instale a nova compilação gerada no GitHub.',
      });
    }
  };

  const todayQuotaKey = getMapsQuotaDateKey();
  const circleMapCount =
    circle.mapUsageDate === todayQuotaKey &&
    typeof circle.mapUsageCount === 'number'
      ? circle.mapUsageCount
      : 0;
  const effectiveMapCount = Math.max(circleMapCount, localMapUsage.localCount);
  const quotaReachedToday =
    quotaExceeded ||
    localMapUsage.quotaReached ||
    circle.mapQuotaHitDate === todayQuotaKey;
  const usagePercent = Math.min(
    100,
    Math.round((effectiveMapCount / DAILY_MAP_QUOTA_LIMIT) * 100)
  );
  const resetTimeLocal = getQuotaResetTimeLocal();

  const handleCopyCode = async () => {
    try {
      await navigator.clipboard.writeText(circle.inviteCode);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard blocked in sandboxed iframe
    }
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!myDevice) return;
    setSaving(true);
    setSavedNotice(false);
    try {
      await updateDeviceProfile({
        circleId: circle.circleId,
        deviceId: myDevice.deviceId,
        displayName,
        roleLabel,
        deviceName,
        avatarColor,
        phoneNumber,
      });
      setSavedNotice(true);
      setTimeout(() => setSavedNotice(false), 2500);
    } finally {
      setSaving(false);
    }
  };

  const handleLeave = async () => {
    setLeaving(true);
    try {
      await onLeaveCircle();
    } finally {
      setLeaving(false);
    }
  };

  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
          Conta e Privacidade
        </h2>
        <p className="text-xs text-slate-500 dark:text-slate-400">
          Aparência, localização a cada 1 minuto e dados do aparelho
        </p>
      </div>

      <div className="p-4 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div>
            <p className="text-xs font-semibold text-slate-900 dark:text-slate-100">
              Tema do aplicativo
            </p>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Escolha entre visual claro ou escuro
            </p>
          </div>
        </div>
        <div
          role="group"
          aria-label="Selecionar tema"
          className="grid grid-cols-2 gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg"
        >
          <button
            type="button"
            onClick={() => onChangeTheme('light')}
            className={`inline-flex items-center justify-center gap-1.5 py-2 px-3 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              theme === 'light'
                ? 'bg-white text-slate-900 shadow-sm'
                : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <Sun className="w-3.5 h-3.5" />
            Tema Claro
          </button>
          <button
            type="button"
            onClick={() => onChangeTheme('dark')}
            className={`inline-flex items-center justify-center gap-1.5 py-2 px-3 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              theme === 'dark'
                ? 'bg-slate-900 text-white shadow-sm'
                : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <Moon className="w-3.5 h-3.5" />
            Tema Escuro
          </button>
        </div>
      </div>

      <div className="p-4 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl space-y-2.5">
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <MapIcon className="w-4 h-4 text-blue-700 dark:text-blue-400 shrink-0" />
            <div>
              <p className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                Uso diário do mapa
              </p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Meta de referência gratuita: {DAILY_MAP_QUOTA_LIMIT}/dia
              </p>
            </div>
          </div>
          <span
            className={`px-2 py-0.5 text-[11px] font-semibold rounded-md whitespace-nowrap shrink-0 ${
              quotaReachedToday || effectiveMapCount >= DAILY_MAP_QUOTA_LIMIT
                ? 'bg-red-100 dark:bg-red-950/70 text-red-800 dark:text-red-300 border border-red-200 dark:border-red-900'
                : effectiveMapCount >= 80
                  ? 'bg-amber-100 dark:bg-amber-950/70 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-900'
                  : 'bg-teal-50 dark:bg-teal-950/70 text-teal-800 dark:text-teal-300 border border-teal-200 dark:border-teal-900'
            }`}
          >
            {quotaReachedToday
              ? 'Limite atingido'
              : effectiveMapCount >= DAILY_MAP_QUOTA_LIMIT
                ? 'Meta atingida'
                : effectiveMapCount >= 80
                  ? 'Perto do limite'
                  : 'Disponível'}
          </span>
        </div>

        <div className="flex items-baseline justify-between gap-2">
          <div className="font-mono tabular-nums">
            <span className="text-xl font-bold text-slate-900 dark:text-slate-100">
              {effectiveMapCount}
            </span>
            <span className="text-xs text-slate-500 dark:text-slate-400">
              {' '}
              / {DAILY_MAP_QUOTA_LIMIT} aberturas hoje
            </span>
          </div>
          <span className="text-xs font-mono tabular-nums font-semibold text-slate-600 dark:text-slate-300">
            {usagePercent}%
          </span>
        </div>

        <div
          role="progressbar"
          aria-valuenow={effectiveMapCount}
          aria-valuemin={0}
          aria-valuemax={DAILY_MAP_QUOTA_LIMIT}
          aria-label="Uso diário do mapa"
          className="w-full h-2 bg-slate-100 dark:bg-slate-800 rounded-full overflow-hidden"
        >
          <div
            className={`h-full transition-all duration-300 rounded-full ${
              quotaReachedToday || effectiveMapCount >= DAILY_MAP_QUOTA_LIMIT
                ? 'bg-red-600'
                : effectiveMapCount >= 80
                  ? 'bg-amber-500'
                  : 'bg-blue-700 dark:bg-blue-500'
            }`}
            style={{ width: `${usagePercent}%` }}
          />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[11px] text-slate-600 dark:text-slate-300 font-mono tabular-nums">
          <span>Neste aparelho: {localMapUsage.localCount}</span>
          <span>No círculo hoje: {circleMapCount}</span>
        </div>

        <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
          {quotaReachedToday
            ? `O limite diário do mapa foi atingido hoje. Ele reinicia automaticamente por volta das ${resetTimeLocal} (meia-noite no Pacífico); enquanto isso, o GPS e os alertas seguem ativos.`
            : `Reinicia todo dia por volta das ${resetTimeLocal} (meia-noite no Pacífico). Cada abertura do mapa ou troca de tema em qualquer aparelho usando a mesma chave consome 1 uso.`}
        </p>
      </div>

      <div className="p-4 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl space-y-3">
        <div className="flex items-start justify-between gap-3">
          <div className="space-y-1">
            <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Compartilhar localização em tempo real
            </p>
            <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
              {!sharingEnabled
                ? 'Compartilhamento pausado. Sua localização em tempo real não está sendo transmitida.'
                : inSafeZoneEconomy
                  ? `GPS em economia automática dentro de ${
                      activeSafeZoneNames.length > 0
                        ? activeSafeZoneNames.join(', ')
                        : 'Zona Segura'
                    }. Será reativado sozinho ao sair da área.`
                  : 'Atualiza automaticamente ao se mover e a cada 1 minuto fora de zonas seguras; dentro de zonas seguras o GPS desliga sozinho e religa ao sair.'}
            </p>
            {sharingEnabled && isResponsavel && (
              <p className="text-[11px] text-teal-800 dark:text-teal-300 bg-teal-50 dark:bg-teal-950/45 border border-teal-200 dark:border-teal-900 rounded-lg px-2.5 py-1.5 leading-relaxed">
                Vínculo Responsável: seu GPS economiza bateria dentro de zonas seguras, sem enviar avisos de entrada ou saída para o círculo. Os demais vínculos continuam notificando por alerta e SMS.
              </p>
            )}
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={sharingEnabled}
            onClick={() => onToggleSharing(!sharingEnabled)}
            className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors ${
              sharingEnabled
                ? 'bg-blue-700'
                : 'bg-slate-300 dark:bg-slate-700'
            }`}
          >
            <span
              className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow-sm transition-transform ${
                sharingEnabled ? 'translate-x-5' : 'translate-x-0'
              }`}
            />
          </button>
        </div>

        {sharingEnabled && (
          <div className="pt-2 border-t border-slate-100 dark:border-slate-800 space-y-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={syncingLocation}
                onClick={() => {
                  setSyncFeedback(null);
                  void onSyncNow().then((ok) => {
                    setSyncFeedback(
                      ok
                        ? 'Posição atualizada agora no círculo.'
                        : 'Não foi possível ler o GPS neste momento.'
                    );
                  });
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-blue-700 dark:text-blue-300 bg-blue-50 dark:bg-blue-950/60 hover:bg-blue-100 dark:hover:bg-blue-900/60 border border-blue-200 dark:border-blue-800 rounded-lg transition-colors whitespace-nowrap disabled:opacity-60"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${syncingLocation ? 'animate-spin' : ''}`}
                />
                {syncingLocation ? 'Atualizando...' : 'Atualizar posição agora'}
              </button>
            </div>

            {wakeLockSupported && !isNativeApk && (
              <div className="flex items-start justify-between gap-3 pt-1">
                <div className="space-y-0.5">
                  <p className="text-xs font-medium text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                    <LocateFixed className="w-3.5 h-3.5 text-blue-700 dark:text-blue-400 shrink-0" />
                    Manter tela ativa (envio contínuo)
                  </p>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                    Evita que o celular suspenda o navegador para manter o envio a cada 1 min sem interrupção.
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={keepScreenAwake}
                  onClick={() => onToggleKeepScreenAwake(!keepScreenAwake)}
                  className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors ${
                    keepScreenAwake
                      ? 'bg-blue-700'
                      : 'bg-slate-300 dark:bg-slate-700'
                  }`}
                >
                  <span
                    className={`pointer-events-none inline-block h-4 w-4 transform rounded-full bg-white shadow-sm transition-transform ${
                      keepScreenAwake ? 'translate-x-4' : 'translate-x-0'
                    }`}
                  />
                </button>
              </div>
            )}

            <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
              {isNativeApk
                ? inSafeZoneEconomy
                  ? 'Modo aplicativo Android em economia: o GPS contínuo foi desligado automaticamente dentro da zona segura e será reativado sozinho assim que você sair dela.'
                  : 'Modo aplicativo Android ativo: fora de zonas seguras a localização envia a cada 1 minuto mesmo com a tela bloqueada; ao entrar em uma zona segura, o GPS desliga sozinho e religa ao sair.'
                : 'Importante: dentro de zonas seguras o GPS contínuo entra em economia automática e religa ao sair enquanto o app estiver ativo. Para atualizações contínuas com o app fechado no celular, use a versão APK Android.'}
            </p>
          </div>
        )}

        {syncFeedback && (
          <p className="text-[11px] text-teal-700 dark:text-teal-400 font-medium">
            {syncFeedback}
          </p>
        )}

        {gpsError && (
          <p className="text-xs text-amber-800 dark:text-amber-200 bg-amber-50 dark:bg-amber-950/60 border border-amber-200 dark:border-amber-900 rounded-lg px-3 py-2">
            {gpsError}
          </p>
        )}
      </div>

      <div className="p-4 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl space-y-3">
        <div className="space-y-1">
          <p className="text-xs font-semibold text-slate-900 dark:text-slate-100">
            Notificações no celular
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
            {notifPermission === 'granted'
              ? 'Alertas urgentes de Pedido de Socorro e avisos de Check-in ativados neste aparelho.'
              : notifPermission === 'denied'
                ? isNativeApk
                  ? 'Notificações bloqueadas nas permissões do Android. Libere para receber alertas mesmo com o aplicativo fechado.'
                  : 'Notificações bloqueadas no navegador. Libere nas configurações do celular para receber alertas mesmo com o app fechado.'
                : notifPermission === 'unsupported'
                  ? 'Notificações do sistema indisponíveis neste navegador.'
                  : 'Ative para receber alertas urgentes de Socorro e avisos de Check-in na barra do celular.'}
          </p>
        </div>

        {notifPermission !== 'granted' && (
          <div className="p-3 bg-amber-50 dark:bg-amber-950/50 border border-amber-200 dark:border-amber-900 rounded-lg flex items-start gap-2">
            <BellOff className="w-4 h-4 text-amber-700 dark:text-amber-400 shrink-0 mt-0.5" />
            <p className="text-[11px] text-amber-900 dark:text-amber-100 leading-relaxed">
              {notifPermission === 'denied'
                ? 'Modo reserva ativo: enquanto estiverem bloqueadas, o alarme sonoro e o aviso vermelho continuam funcionando na tela somente enquanto o aplicativo estiver aberto.'
                : notifPermission === 'unsupported'
                  ? 'Modo reserva ativo: enquanto não instalar na Tela de Início (iPhone) ou abrir no Chrome (Android), os alertas funcionam apenas com o aplicativo aberto na tela.'
                  : 'Modo reserva ativo: sem ativar a permissão, avisos e alarme só tocam enquanto o aplicativo estiver aberto na tela.'}
            </p>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2">
          {notifPermission === 'default' && (
            <button
              type="button"
              onClick={() => void onRequestNotifications()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-lg transition-colors whitespace-nowrap"
            >
              <Bell className="w-3.5 h-3.5" />
              Ativar agora
            </button>
          )}
          {isNativeApk && notifPermission === 'denied' && (
            <button
              type="button"
              onClick={() => void onRequestNotifications()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-lg transition-colors whitespace-nowrap"
            >
              <Bell className="w-3.5 h-3.5" />
              Liberar no Android
            </button>
          )}
          {(notifPermission === 'denied' || notifPermission === 'unsupported') && (
            <button
              type="button"
              onClick={() => {
                setNotifFeedback(null);
                onOpenNotifGuide();
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-amber-700 hover:bg-amber-800 rounded-lg transition-colors whitespace-nowrap"
            >
              <Settings className="w-3.5 h-3.5" />
              {notifPermission === 'denied' ? 'Liberar notificações' : 'Como ativar'}
            </button>
          )}
          {notifPermission === 'granted' && (
            <button
              type="button"
              onClick={() => {
                void showTestNotification().then((ok) => {
                  setNotifFeedback(
                    ok
                      ? 'Notificação de teste enviada para a barra do celular.'
                      : 'Permissão necessária para testar.'
                  );
                });
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-blue-700 dark:text-blue-300 bg-blue-50 dark:bg-blue-950/60 hover:bg-blue-100 dark:hover:bg-blue-900/60 border border-blue-200 dark:border-blue-800 rounded-lg transition-colors whitespace-nowrap"
            >
              <Bell className="w-3.5 h-3.5" />
              Testar
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              previewDistressSound();
              setNotifFeedback('Prévia do alarme de socorro reproduzida.');
            }}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-950/50 hover:bg-red-100 dark:hover:bg-red-900/50 border border-red-200 dark:border-red-900 rounded-lg transition-colors whitespace-nowrap"
          >
            <Volume2 className="w-3.5 h-3.5" />
            Testar alarme
          </button>
          {notifPermission !== 'denied' && notifPermission !== 'unsupported' && (
            <button
              type="button"
              onClick={() => {
                setNotifFeedback(null);
                onOpenNotifGuide();
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 rounded-lg transition-colors whitespace-nowrap"
            >
              <Settings className="w-3.5 h-3.5" />
              Configurações do celular
            </button>
          )}
        </div>
        {notifFeedback && (
          <p className="text-[11px] text-teal-700 dark:text-teal-400 font-medium">
            {notifFeedback}
          </p>
        )}

        {isNativeApk &&
          (!smsGranted || !batteryOptIgnored || !exactAlarmAllowed || !bgLocationGranted) && (
            <div className="p-3 bg-amber-50 dark:bg-amber-950/50 border border-amber-200 dark:border-amber-900 rounded-lg space-y-2">
              <p className="text-[11px] text-amber-900 dark:text-amber-100 leading-relaxed">
                Para enviar e receber Pedido de Socorro e Check-in por SMS automático mesmo com o app fechado e a tela bloqueada:
              </p>
              <div className="flex flex-wrap gap-2">
                {!smsGranted && (
                  <button
                    type="button"
                    onClick={() => requestNativeSmsPermission()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-lg transition-colors whitespace-nowrap"
                  >
                    <MessageSquareWarning className="w-3.5 h-3.5" />
                    Liberar envio/recebimento de SMS
                  </button>
                )}
                {!batteryOptIgnored && (
                  <button
                    type="button"
                    onClick={() => requestNativeIgnoreBatteryOptimizations()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-amber-700 hover:bg-amber-800 rounded-lg transition-colors whitespace-nowrap"
                  >
                    <Settings className="w-3.5 h-3.5" />
                    Liberar bateria sem restrições
                  </button>
                )}
                {!exactAlarmAllowed && (
                  <button
                    type="button"
                    onClick={() => requestNativeExactAlarmPermission()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-amber-700 hover:bg-amber-800 rounded-lg transition-colors whitespace-nowrap"
                  >
                    <Bell className="w-3.5 h-3.5" />
                    Permitir alarmes exatos
                  </button>
                )}
                {!bgLocationGranted && (
                  <button
                    type="button"
                    onClick={() => requestNativeBackgroundLocationPermission()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-amber-700 hover:bg-amber-800 rounded-lg transition-colors whitespace-nowrap"
                  >
                    <LocateFixed className="w-3.5 h-3.5" />
                    Localização o tempo todo
                  </button>
                )}
              </div>
            </div>
          )}

        {isNativeApk && smsGranted && (
          <p className="text-[11px] text-teal-700 dark:text-teal-400 font-medium">
            SMS automático de Socorro e Check-in liberado neste aparelho.
          </p>
        )}
      </div>

      <PWAInstallButton variant="card" />

      {isNativeApk && (
        <div className="p-4 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl space-y-3">
          <div className="flex items-start justify-between gap-2">
            <div>
              <p className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                Atualização do aplicativo
              </p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Verifica novas versões publicadas no GitHub e atualiza direto pelo aplicativo (web instantâneo ou APK na mesma instalação)
              </p>
            </div>
            <span className="px-2 py-0.5 text-[11px] font-mono font-semibold rounded-md bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300 border border-blue-200 dark:border-blue-800 whitespace-nowrap shrink-0">
              Build {activeBundleDisplay}
            </span>
          </div>

          <p className="text-[11px] text-slate-600 dark:text-slate-300 font-mono">
            Nativo Android v{nativeVersionInfo?.nativeVersion ?? 8}
            {nativeVersionInfo?.otaActive ? ' · Pacote direto ativo' : ''}
          </p>

          {!configuredGithubRepo && !(nativeVersionInfo?.githubRepo ?? '').trim() && (
            <div>
              <label
                htmlFor="sf-github-repo-input"
                className="block text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1"
              >
                Repositório GitHub (usuario/repositorio)
              </label>
              <input
                id="sf-github-repo-input"
                type="text"
                value={customGithubRepo}
                onChange={(e) => setCustomGithubRepo(e.target.value)}
                placeholder="ex.: seu-usuario/seguranca-familiar"
                className="w-full px-3 py-1.5 text-xs bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>
          )}

          <button
            type="button"
            disabled={isUpdatingApp}
            onClick={handleCheckForAppUpdate}
            className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 rounded-lg transition-colors"
          >
            {isUpdatingApp ? (
              <RefreshCw className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Download className="w-3.5 h-3.5" />
            )}
            {isUpdatingApp ? 'Verificando e baixando...' : 'Atualizar aplicativo'}
          </button>

          {updateStatus && (
            <p
              className={`text-[11px] leading-relaxed rounded-lg px-3 py-2 border ${
                updateStatus.state === 'error'
                  ? 'bg-red-50 dark:bg-red-950/50 text-red-800 dark:text-red-200 border-red-200 dark:border-red-900'
                  : updateStatus.state === 'applied' || updateStatus.state === 'up_to_date'
                    ? 'bg-teal-50 dark:bg-teal-950/50 text-teal-800 dark:text-teal-200 border-teal-200 dark:border-teal-900'
                    : 'bg-blue-50 dark:bg-blue-950/50 text-blue-800 dark:text-blue-200 border-blue-200 dark:border-blue-900'
              }`}
            >
              {updateStatus.message}
            </p>
          )}
        </div>
      )}

      <div className="p-4 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl space-y-2.5">
        <div className="flex items-center justify-between">
          <span className="text-xs font-medium text-slate-600 dark:text-slate-300">
            Código de convite ({circle.name})
          </span>
          <span className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
            {circle.memberUids.length}/15 membros
          </span>
        </div>
        <div className="flex items-center justify-between gap-2 p-2.5 bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 rounded-lg">
          <span className="font-mono text-base font-bold tracking-widest text-slate-900 dark:text-slate-100">
            {circle.inviteCode}
          </span>
          <button
            type="button"
            onClick={() => void handleCopyCode()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-md transition-colors whitespace-nowrap shrink-0"
          >
            {copied ? (
              <>
                <Check className="w-3.5 h-3.5 text-teal-700 dark:text-teal-400" />
                Copiado
              </>
            ) : (
              <>
                <Copy className="w-3.5 h-3.5" />
                Copiar código
              </>
            )}
          </button>
        </div>
        <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
          Envie este código apenas para familiares de confiança entrarem neste círculo.
        </p>
      </div>

      {myDevice && (
        <form
          onSubmit={(e) => void handleSaveProfile(e)}
          className="p-4 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl space-y-3"
        >
          <p className="text-xs font-semibold text-slate-900 dark:text-slate-100">
            Dados do seu aparelho
          </p>
          <div>
            <label className="block text-xs text-slate-600 dark:text-slate-300 mb-1">
              Nome exibido
            </label>
            <input
              type="text"
              required
              maxLength={50}
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              className="w-full px-3 py-2 text-xs bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
          </div>
          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label className="block text-xs text-slate-600 dark:text-slate-300 mb-1">
                Vínculo
              </label>
              <input
                type="text"
                required
                maxLength={30}
                value={roleLabel}
                onChange={(e) => setRoleLabel(e.target.value)}
                className="w-full px-3 py-2 text-xs bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>
            <div>
              <label className="block text-xs text-slate-600 dark:text-slate-300 mb-1">
                Aparelho
              </label>
              <input
                type="text"
                required
                maxLength={50}
                value={deviceName}
                onChange={(e) => setDeviceName(e.target.value)}
                className="w-full px-3 py-2 text-xs bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>
          </div>
          <div>
            <label
              htmlFor="account-phone-number"
              className="block text-xs text-slate-600 dark:text-slate-300 mb-1"
            >
              Celular com DDD (para receber e enviar SMS de Socorro)
            </label>
            <input
              id="account-phone-number"
              type="tel"
              inputMode="tel"
              maxLength={20}
              value={phoneNumber}
              onChange={(e) => setPhoneNumber(e.target.value)}
              placeholder="Ex.: (11) 99999-9999"
              className="w-full px-3 py-2 text-xs bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
          </div>
          <div className="flex items-center gap-1.5">
            {AVATAR_PALETTE.map((c) => (
              <button
                key={c}
                type="button"
                onClick={() => setAvatarColor(c)}
                className={`w-6 h-6 rounded-full border-2 ${
                  avatarColor === c
                    ? 'border-slate-900 dark:border-white'
                    : 'border-transparent'
                }`}
                style={{ backgroundColor: c }}
                aria-label={`Selecionar cor ${c}`}
              />
            ))}
          </div>
          <div className="flex items-center justify-between gap-2 pt-1">
            <button
              type="submit"
              disabled={saving}
              className="px-4 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap"
            >
              {saving ? 'Salvando...' : 'Atualizar perfil'}
            </button>
            {savedNotice && (
              <span className="text-xs text-teal-700 dark:text-teal-400 font-medium">
                Perfil atualizado
              </span>
            )}
          </div>
        </form>
      )}

      <div className="p-4 bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-800 rounded-xl space-y-2">
        <div className="flex items-center gap-2 text-slate-800 dark:text-slate-200">
          <ShieldCheck className="w-4 h-4 text-blue-700 dark:text-blue-400 shrink-0" />
          <span className="text-xs font-semibold">
            Termos de Uso e Consentimento
          </span>
        </div>
        <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
          O rastreamento depende de consentimento ativo e pode ser revogado a qualquer momento acima. Este aplicativo utiliza recursos do Google Maps Platform e não substitui serviços públicos de emergência.
        </p>
      </div>

      <div className="pt-1">
        {!confirmLeave ? (
          <button
            type="button"
            onClick={() => setConfirmLeave(true)}
            className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-medium text-red-700 dark:text-red-300 bg-white dark:bg-slate-900 border border-red-200 dark:border-red-900 hover:bg-red-50 dark:hover:bg-red-950/50 rounded-lg transition-colors"
          >
            <LogOut className="w-3.5 h-3.5" />
            {circle.ownerId === user.uid && circle.memberUids.length <= 1
              ? 'Excluir círculo familiar'
              : 'Sair deste círculo familiar'}
          </button>
        ) : (
          <div className="p-3 bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-900 rounded-xl space-y-2.5">
            <p className="text-xs text-red-900 dark:text-red-200">
              Tem certeza? Seus dados de localização serão removidos deste círculo.
            </p>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={leaving}
                onClick={() => void handleLeave()}
                className="flex-1 py-1.5 px-3 text-xs font-semibold text-white bg-red-700 hover:bg-red-800 rounded-lg"
              >
                {leaving ? 'Removendo...' : 'Confirmar saída'}
              </button>
              <button
                type="button"
                onClick={() => setConfirmLeave(false)}
                className="py-1.5 px-3 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg"
              >
                Cancelar
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
