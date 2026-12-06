import { registerSW } from 'virtual:pwa-register';

let activeRegistration: ServiceWorkerRegistration | undefined;
let triggerUpdateSW: ((reloadPage?: boolean) => Promise<void>) | undefined;

export function initAutoPWAUpdates(): void {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) {
    return;
  }

  let hadController = Boolean(navigator.serviceWorker.controller);
  let refreshing = false;

  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController) {
      hadController = true;
      return;
    }
    if (refreshing) return;
    refreshing = true;
    window.location.reload();
  });

  triggerUpdateSW = registerSW({
    immediate: true,
    onNeedRefresh() {
      void triggerUpdateSW?.(true);
    },
    onRegisteredSW(_swUrl, registration) {
      if (!registration) return;
      activeRegistration = registration;

      const checkForUpdate = () => {
        if (!navigator.onLine) return;
        void registration
          .update()
          .then(() => {
            if (registration.waiting) {
              void triggerUpdateSW?.(true);
            }
          })
          .catch(() => {});
      };

      checkForUpdate();
      window.setInterval(checkForUpdate, 3 * 60 * 1000);
      window.addEventListener('focus', checkForUpdate);
      window.addEventListener('online', checkForUpdate);
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') {
          checkForUpdate();
        }
      });
    },
  });
}

export async function checkForPWAUpdateNow(): Promise<
  'updated' | 'up-to-date' | 'unsupported'
> {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) {
    return 'unsupported';
  }
  try {
    const reg =
      activeRegistration || (await navigator.serviceWorker.getRegistration());
    if (!reg) return 'unsupported';

    await reg.update();
    if (reg.waiting || reg.installing) {
      await triggerUpdateSW?.(true);
      return 'updated';
    }
    return 'up-to-date';
  } catch {
    return 'up-to-date';
  }
}
