import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import { initPWAInstallCapture } from './hooks/usePWAInstall.ts';
import { initTheme } from './hooks/useTheme.ts';
import { initAutoPWAUpdates } from './lib/pwaUpdater.ts';
import './index.css';

initTheme();
initPWAInstallCapture();
initAutoPWAUpdates();

// Two-tier Google Maps Demo Key quota detection (Tier 1: JS API & Map loading)
const markMapsQuotaExceeded = () => {
  (window as unknown as { __gmpQuotaExceeded?: boolean }).__gmpQuotaExceeded =
    true;
  window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
};

const isMapsQuotaMessage = (args: unknown[]): boolean => {
  const msg = args
    .map((a) => (typeof a === 'string' ? a : a instanceof Error ? a.message : String(a)))
    .join(' ');
  return (
    msg.includes('OverQuotaMapError') ||
    msg.includes('QuotaExceededError') ||
    msg.includes('Maps Demo Key limit reached') ||
    msg.includes('daily quota for Maps JavaScript')
  );
};

(window as unknown as { gm_authFailure?: () => void }).gm_authFailure = () => {
  markMapsQuotaExceeded();
};

const origError = console.error;
console.error = (...args: unknown[]) => {
  origError.apply(console, args);
  if (isMapsQuotaMessage(args)) {
    markMapsQuotaExceeded();
  }
};

const origWarn = console.warn;
console.warn = (...args: unknown[]) => {
  origWarn.apply(console, args);
  if (isMapsQuotaMessage(args)) {
    markMapsQuotaExceeded();
  }
};

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>
);
