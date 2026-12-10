import React, { useState } from 'react';
import { User } from 'firebase/auth';
import {
  Check,
  KeyRound,
  LogOut,
  MapPin,
  ShieldCheck,
  Smartphone,
  Users,
} from 'lucide-react';
import { AVATAR_PALETTE } from '../lib/geo';
import { createFamilyCircle, joinFamilyCircle } from '../services/familyService';
import type { LatLngLiteral } from '../types/family';
import { PWAInstallButton } from './PWAInstallButton';

interface AuthOnboardingProps {
  user: User | null;
  authLoading: boolean;
  loginBusy?: boolean;
  loginError?: string | null;
  onGoogleLogin: () => Promise<void>;
  onSignOut: () => Promise<void>;
  onCircleReady: (circleId: string) => void;
  currentCoords: LatLngLiteral | null;
}

export const AuthOnboarding: React.FC<AuthOnboardingProps> = ({
  user,
  authLoading,
  loginBusy = false,
  loginError = null,
  onGoogleLogin,
  onSignOut,
  onCircleReady,
  currentCoords,
}) => {
  const [mode, setMode] = useState<'create' | 'join'>('create');
  const [circleName, setCircleName] = useState('Família');
  const [inviteCode, setInviteCode] = useState('');
  const [displayName, setDisplayName] = useState(
    user?.displayName?.split(' ')[0] || 'Meu Perfil'
  );
  const [roleLabel, setRoleLabel] = useState('Responsável');
  const [deviceName, setDeviceName] = useState('Meu Celular');
  const [phoneNumber, setPhoneNumber] = useState('');
  const [avatarColor, setAvatarColor] = useState<string>(AVATAR_PALETTE[0]);
  const [consentChecked, setConsentChecked] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;
    setErrorMsg(null);
    setSubmitting(true);

    try {
      if (mode === 'create') {
        if (circleName.trim().length < 2) {
          throw new Error('Digite um nome com pelo menos 2 caracteres para o círculo.');
        }
        const res = await createFamilyCircle({
          user,
          circleName,
          displayName,
          roleLabel,
          deviceName,
          avatarColor,
          phoneNumber,
          initialCoords: currentCoords,
          sharingEnabled: consentChecked,
        });
        onCircleReady(res.circleId);
      } else {
        const res = await joinFamilyCircle({
          user,
          inviteCode,
          displayName,
          roleLabel,
          deviceName,
          avatarColor,
          phoneNumber,
          initialCoords: currentCoords,
          sharingEnabled: consentChecked,
        });
        onCircleReady(res.circleId);
      }
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Não foi possível concluir a operação. Tente novamente.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  if (authLoading) {
    return (
      <div className="min-h-dvh bg-slate-50 dark:bg-slate-950 flex items-center justify-center p-6 pb-[max(1.5rem,env(safe-area-inset-bottom))]">
        <div className="w-full max-w-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-8 space-y-4">
          <div className="h-6 w-40 bg-slate-200 dark:bg-slate-800 rounded" />
          <div className="h-4 w-full bg-slate-100 dark:bg-slate-800/70 rounded" />
          <div className="h-10 w-full bg-slate-100 dark:bg-slate-800/70 rounded-lg" />
        </div>
      </div>
    );
  }

  if (!user) {
    return (
      <div className="min-h-dvh bg-slate-50 dark:bg-slate-950 flex flex-col">
        <header className="h-14 sm:h-16 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 px-4 sm:px-6 flex items-center justify-between gap-4 sm:gap-8 shrink-0">
          <span className="text-base sm:text-lg font-bold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap shrink-0">
            Segurança Familiar
          </span>
          <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600 dark:text-slate-400">
            <a href="#recursos" className="hover:text-slate-900 dark:hover:text-slate-100 transition-colors whitespace-nowrap shrink-0">
              Recursos
            </a>
            <a href="#privacidade" className="hover:text-slate-900 dark:hover:text-slate-100 transition-colors whitespace-nowrap shrink-0">
              Privacidade
            </a>
          </nav>
          <button
            type="button"
            disabled={loginBusy}
            onClick={() => void onGoogleLogin()}
            className="px-3.5 py-2 text-xs sm:text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            {loginBusy ? 'Conectando...' : 'Entrar com Google'}
          </button>
        </header>

        <main className="flex-1 max-w-5xl w-full mx-auto px-4 sm:px-6 py-4 sm:py-12 grid grid-cols-1 lg:grid-cols-12 gap-4 sm:gap-10 items-center">
          <div className="lg:col-span-7 space-y-3 sm:space-y-5">
            <p className="text-xs sm:text-sm font-medium text-blue-700 dark:text-blue-400">
              Localização compartilhada com consentimento explícito
            </p>
            <h1 className="text-2xl sm:text-4xl font-bold tracking-tight text-slate-900 dark:text-slate-100 leading-tight text-balance">
              Acompanhe os celulares da sua família em tempo real
            </h1>
            <p className="text-xs sm:text-base text-slate-600 dark:text-slate-400 leading-relaxed max-w-xl">
              Crie um círculo privado para sua família, acompanhe localização e bateria no mapa, configure zonas seguras e envie pedidos de socorro.
            </p>

            <div className="pt-1 flex flex-wrap items-center gap-2.5 sm:gap-3">
              <button
                type="button"
                disabled={loginBusy}
                onClick={() => void onGoogleLogin()}
                className="inline-flex items-center gap-2 px-4 sm:px-6 py-2.5 sm:py-3 text-xs sm:text-sm font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                <Users className="w-4 h-4" />
                {loginBusy ? 'Conectando conta...' : 'Acessar com conta Google'}
              </button>
              <PWAInstallButton />
            </div>
            {loginError && (
              <p
                role="alert"
                className="text-xs sm:text-sm text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-900 rounded-lg px-3 py-2 max-w-xl"
              >
                {loginError}
              </p>
            )}
          </div>

          <div
            id="recursos"
            className="lg:col-span-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 sm:p-6 space-y-3 sm:space-y-5"
          >
            <div className="flex items-start gap-3.5">
              <MapPin className="w-5 h-5 text-blue-700 dark:text-blue-400 mt-0.5 shrink-0" />
              <div>
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Mapa ao vivo e rotas diretas
                </h2>
                <p className="text-xs text-slate-600 dark:text-slate-400 mt-1 leading-relaxed">
                  Visualize o deslocamento, precisão do GPS e trace rotas de carro ou a pé até qualquer aparelho do círculo.
                </p>
              </div>
            </div>

            <div className="border-t border-slate-100 dark:border-slate-800 pt-4 flex items-start gap-3.5">
              <Smartphone className="w-5 h-5 text-teal-700 dark:text-teal-400 mt-0.5 shrink-0" />
              <div>
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Telemetria e bateria do aparelho
                </h2>
                <p className="text-xs text-slate-600 dark:text-slate-400 mt-1 leading-relaxed">
                  Saiba quando o celular de um familiar está com bateria baixa, carregando ou dentro de uma Zona Segura.
                </p>
              </div>
            </div>

            <div
              id="privacidade"
              className="border-t border-slate-100 dark:border-slate-800 pt-4 flex items-start gap-3.5"
            >
              <ShieldCheck className="w-5 h-5 text-slate-700 dark:text-slate-300 mt-0.5 shrink-0" />
              <div>
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Círculo fechado e consentimento
                </h2>
                <p className="text-xs text-slate-600 dark:text-slate-400 mt-1 leading-relaxed">
                  Apenas convidados com o código de 6 dígitos acessam o mapa. Cada membro pode pausar seu GPS com um clique.
                </p>
              </div>
            </div>
          </div>
        </main>
      </div>
    );
  }

  return (
    <div className="min-h-dvh bg-slate-50 dark:bg-slate-950 flex flex-col">
      <header className="h-14 sm:h-16 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 px-4 sm:px-6 flex items-center justify-between gap-4 sm:gap-8 shrink-0">
        <span className="text-base sm:text-lg font-bold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap shrink-0">
          Segurança Familiar
        </span>
        <div className="flex items-center gap-3 sm:gap-4 text-sm text-slate-600 dark:text-slate-400">
          <span className="hidden sm:inline truncate max-w-[220px]">
            {user.email}
          </span>
          <button
            type="button"
            onClick={() => void onSignOut()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:text-slate-900 dark:hover:text-white border border-slate-200 dark:border-slate-700 rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            <LogOut className="w-3.5 h-3.5" />
            Sair
          </button>
        </div>
      </header>

      <main className="flex-1 max-w-2xl w-full mx-auto px-4 sm:px-6 py-4 sm:py-8">
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 sm:p-7 space-y-4">
          <div className="space-y-1">
            <h1 className="text-lg sm:text-2xl font-bold text-slate-900 dark:text-slate-100">
              Configure seu Círculo Familiar
            </h1>
            <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-400">
              Crie um novo círculo ou entre com um código de convite.
            </p>
          </div>

          <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg">
            <button
              type="button"
              onClick={() => {
                setMode('create');
                setErrorMsg(null);
              }}
              className={`py-1.5 px-3 text-xs sm:text-sm font-medium rounded-md transition-colors whitespace-nowrap ${
                mode === 'create'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
              }`}
            >
              Criar novo círculo
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('join');
                setErrorMsg(null);
              }}
              className={`py-1.5 px-3 text-xs sm:text-sm font-medium rounded-md transition-colors whitespace-nowrap ${
                mode === 'join'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
              }`}
            >
              Entrar com código
            </button>
          </div>

          <form onSubmit={(e) => void handleSubmit(e)} className="space-y-3">
            {mode === 'create' ? (
              <div>
                <label
                  htmlFor="circle-name"
                  className="block text-xs sm:text-sm font-medium text-slate-700 dark:text-slate-300 mb-1"
                >
                  Nome do círculo familiar
                </label>
                <input
                  id="circle-name"
                  type="text"
                  required
                  maxLength={60}
                  value={circleName}
                  onChange={(e) => setCircleName(e.target.value)}
                  placeholder="Ex.: Família Oliveira"
                  className="w-full px-3 py-2 text-sm bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>
            ) : (
              <div>
                <label
                  htmlFor="invite-code"
                  className="block text-xs sm:text-sm font-medium text-slate-700 dark:text-slate-300 mb-1"
                >
                  Código de convite (6 caracteres)
                </label>
                <div className="relative">
                  <KeyRound className="w-4 h-4 text-slate-400 dark:text-slate-500 absolute left-3 top-2.5" />
                  <input
                    id="invite-code"
                    type="text"
                    required
                    maxLength={6}
                    value={inviteCode}
                    onChange={(e) =>
                      setInviteCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))
                    }
                    placeholder="EX: K9M4P2"
                    className="w-full pl-9 pr-3 py-2 text-sm font-mono uppercase tracking-widest bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>
              </div>
            )}

            <div className="grid grid-cols-2 gap-2.5 sm:gap-4">
              <div>
                <label
                  htmlFor="member-name"
                  className="block text-xs sm:text-sm font-medium text-slate-700 dark:text-slate-300 mb-1"
                >
                  Seu nome
                </label>
                <input
                  id="member-name"
                  type="text"
                  required
                  maxLength={50}
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="Ex.: Ana Paula"
                  className="w-full px-3 py-2 text-sm bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>

              <div>
                <label
                  htmlFor="role-label"
                  className="block text-xs sm:text-sm font-medium text-slate-700 dark:text-slate-300 mb-1"
                >
                  Vínculo
                </label>
                <input
                  id="role-label"
                  type="text"
                  required
                  maxLength={30}
                  value={roleLabel}
                  onChange={(e) => setRoleLabel(e.target.value)}
                  placeholder="Ex.: Mãe, Pai"
                  className="w-full px-3 py-2 text-sm bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 sm:gap-4">
              <div>
                <label
                  htmlFor="device-name"
                  className="block text-xs sm:text-sm font-medium text-slate-700 dark:text-slate-300 mb-1"
                >
                  Nome deste aparelho
                </label>
                <input
                  id="device-name"
                  type="text"
                  required
                  maxLength={50}
                  value={deviceName}
                  onChange={(e) => setDeviceName(e.target.value)}
                  placeholder="Ex.: Galaxy S24"
                  className="w-full px-3 py-2 text-sm bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>

              <div>
                <label
                  htmlFor="member-phone"
                  className="block text-xs sm:text-sm font-medium text-slate-700 dark:text-slate-300 mb-1"
                >
                  Seu celular com DDD (SMS)
                </label>
                <input
                  id="member-phone"
                  type="tel"
                  inputMode="tel"
                  maxLength={20}
                  value={phoneNumber}
                  onChange={(e) => setPhoneNumber(e.target.value)}
                  placeholder="Ex.: (11) 99999-9999"
                  className="w-full px-3 py-2 text-sm bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>
            </div>

            <div>
                <span className="block text-xs sm:text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Cor no mapa
                </span>
                <div className="flex items-center gap-2 pt-0.5">
                  {AVATAR_PALETTE.map((color) => (
                    <button
                      key={color}
                      type="button"
                      onClick={() => setAvatarColor(color)}
                      aria-label={`Selecionar cor ${color}`}
                      className="w-7 h-7 rounded-full flex items-center justify-center transition-transform focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700"
                      style={{ backgroundColor: color }}
                    >
                      {avatarColor === color && (
                        <Check className="w-3.5 h-3.5 text-white" />
                      )}
                    </button>
                  ))}
                </div>
            </div>

            <label className="flex items-start gap-2.5 p-2.5 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg cursor-pointer">
              <input
                type="checkbox"
                checked={consentChecked}
                onChange={(e) => setConsentChecked(e.target.checked)}
                className="mt-0.5 h-4 w-4 rounded border-slate-300 dark:border-slate-600 text-blue-700 focus:ring-blue-600"
              />
              <span className="text-[11px] sm:text-xs text-slate-700 dark:text-slate-300 leading-snug">
                <strong>Consentimento de localização:</strong> autorizo compartilhar meu GPS com o círculo familiar (revogável na aba Conta).
              </span>
            </label>

            {errorMsg && (
              <p role="alert" className="text-xs sm:text-sm text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-900 rounded-lg px-3 py-2">
                {errorMsg}
              </p>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="w-full py-2.5 px-4 text-sm font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap"
            >
              {submitting
                ? 'Salvando...'
                : mode === 'create'
                  ? 'Criar círculo familiar'
                  : 'Entrar no círculo'}
            </button>
          </form>
        </div>
      </main>
    </div>
  );
};
