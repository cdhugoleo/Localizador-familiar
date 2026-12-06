import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { initializeApp } from 'firebase/app';
import {
  getAuth,
  getRedirectResult,
  GoogleAuthProvider,
  signInWithPopup,
  signInWithRedirect,
} from 'firebase/auth';
import firebaseConfig from '../firebase-applet-config.json';
import './index.css';

const authApp = initializeApp(firebaseConfig, 'apk-custom-tab-auth');
const tabAuth = getAuth(authApp);
const provider = new GoogleAuthProvider();
provider.setCustomParameters({ prompt: 'select_account' });

function ApkAuthPage() {
  const params = new URLSearchParams(window.location.search);
  const nonce = params.get('nonce') || '';

  const [status, setStatus] = useState<'ready' | 'working' | 'done' | 'error'>(
    'working'
  );
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const submittedRef = useRef(false);

  const deliverCredentials = useCallback(
    async (idToken: string, accessToken: string) => {
      if (submittedRef.current) return;
      submittedRef.current = true;
      setStatus('done');
      try {
        await fetch('/apk-auth-complete', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ nonce, idToken, accessToken }),
        });
      } catch {
        // Best-effort POST; user can also tap return link
      }
      window.location.href = 'com.segurancafamiliar.app://auth-return';
    },
    [nonce]
  );

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const redirectResult = await getRedirectResult(tabAuth);
        if (!active) return;
        if (redirectResult) {
          const cred = GoogleAuthProvider.credentialFromResult(redirectResult);
          if (cred?.idToken || cred?.accessToken) {
            await deliverCredentials(
              cred.idToken || '',
              cred.accessToken || ''
            );
            return;
          }
        }
        setStatus('ready');
      } catch (err) {
        if (!active) return;
        setStatus('error');
        setErrorMsg(
          err instanceof Error
            ? err.message
            : 'Não foi possível concluir o login Google.'
        );
      }
    })();
    return () => {
      active = false;
    };
  }, [deliverCredentials]);

  const handleStartGoogleLogin = async () => {
    setErrorMsg(null);
    setStatus('working');
    try {
      const popupResult = await signInWithPopup(tabAuth, provider);
      const cred = GoogleAuthProvider.credentialFromResult(popupResult);
      if (cred?.idToken || cred?.accessToken) {
        await deliverCredentials(cred.idToken || '', cred.accessToken || '');
        return;
      }
      throw new Error('Credencial Google não retornada.');
    } catch (err) {
      const code =
        typeof err === 'object' && err !== null && 'code' in err
          ? String((err as { code?: unknown }).code)
          : '';
      if (
        code === 'auth/popup-blocked' ||
        code === 'auth/operation-not-supported-in-this-environment'
      ) {
        try {
          await signInWithRedirect(tabAuth, provider);
          return;
        } catch (redirErr) {
          setStatus('error');
          setErrorMsg(
            redirErr instanceof Error
              ? redirErr.message
              : 'Falha ao abrir login Google.'
          );
          return;
        }
      }
      setStatus('error');
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Erro ao conectar sua conta Google.'
      );
    }
  };

  return (
    <div className="min-h-dvh flex items-center justify-center p-5 bg-slate-50">
      <div className="w-full max-w-sm bg-white border border-slate-200 rounded-2xl p-6 shadow-sm space-y-4 text-center">
        <h1 className="text-lg font-bold text-slate-900">Segurança Familiar</h1>

        {status === 'working' && (
          <p className="text-sm text-slate-600">
            Conectando com sua conta Google...
          </p>
        )}

        {status === 'ready' && (
          <>
            <p className="text-sm text-slate-600">
              Toque abaixo para selecionar sua conta Google e voltar automaticamente para o aplicativo.
            </p>
            <button
              type="button"
              onClick={() => void handleStartGoogleLogin()}
              className="w-full py-3 px-4 rounded-xl bg-blue-700 hover:bg-blue-800 text-white text-sm font-semibold transition-colors"
            >
              Continuar com Google
            </button>
          </>
        )}

        {status === 'done' && (
          <>
            <p className="text-sm font-medium text-emerald-700">
              Conta conectada! Retornando ao aplicativo...
            </p>
            <a
              href="com.segurancafamiliar.app://auth-return"
              className="inline-block w-full py-3 px-4 rounded-xl bg-emerald-700 text-white text-sm font-semibold"
            >
              Voltar ao Segurança Familiar
            </a>
          </>
        )}

        {status === 'error' && (
          <>
            <p className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg p-3 text-left">
              {errorMsg || 'Não foi possível entrar com sua conta Google.'}
            </p>
            <button
              type="button"
              onClick={() => void handleStartGoogleLogin()}
              className="w-full py-3 px-4 rounded-xl bg-blue-700 hover:bg-blue-800 text-white text-sm font-semibold"
            >
              Tentar novamente
            </button>
          </>
        )}
      </div>
    </div>
  );
}

createRoot(document.getElementById('apk-auth-root')!).render(
  <React.StrictMode>
    <ApkAuthPage />
  </React.StrictMode>
);
