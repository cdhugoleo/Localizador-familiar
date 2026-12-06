import { stopNativeDistressAlarm } from './nativeAndroidBridge';

let sharedCtx: AudioContext | null = null;
let sharedWavAudio: HTMLAudioElement | null = null;
let soundIntervalId: number | null = null;

function getWavAudio(): HTMLAudioElement | null {
  if (typeof window === 'undefined' || typeof Audio === 'undefined') return null;
  if (!sharedWavAudio) {
    sharedWavAudio = new Audio('/socorro-alarme.wav');
    sharedWavAudio.loop = true;
    sharedWavAudio.preload = 'auto';
    sharedWavAudio.volume = 1;
  }
  return sharedWavAudio;
}

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext })
      .webkitAudioContext;
  if (!AudioCtx) return null;
  if (!sharedCtx || sharedCtx.state === 'closed') {
    sharedCtx = new AudioCtx();
  }
  return sharedCtx;
}

export function initAudioUnlockListener(): () => void {
  if (typeof window === 'undefined') return () => {};
  const unlock = () => {
    try {
      const ctx = getAudioContext();
      if (ctx && ctx.state === 'suspended') {
        void ctx.resume().catch(() => {});
      }
      const wav = getWavAudio();
      if (wav && wav.paused && soundIntervalId === null) {
        wav.load();
      }
    } catch {
      // Ignore audio restrictions
    }
  };
  window.addEventListener('pointerdown', unlock, { passive: true });
  window.addEventListener('keydown', unlock, { passive: true });
  return () => {
    window.removeEventListener('pointerdown', unlock);
    window.removeEventListener('keydown', unlock);
  };
}

function playDistressPulse(): void {
  try {
    if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
      navigator.vibrate([450, 120, 450, 120, 300]);
    }
  } catch {
    // Ignore vibration restrictions
  }

  try {
    const ctx = getAudioContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => {});
    }

    const masterGain = ctx.createGain();
    masterGain.gain.value = 0.85;

    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.setValueAtTime(-12, ctx.currentTime);
    compressor.knee.setValueAtTime(10, ctx.currentTime);
    compressor.ratio.setValueAtTime(6, ctx.currentTime);
    compressor.attack.setValueAtTime(0.005, ctx.currentTime);
    compressor.release.setValueAtTime(0.1, ctx.currentTime);

    masterGain.connect(compressor);
    compressor.connect(ctx.destination);

    // Urgent alternating emergency siren pattern (Hi-Lo-Hi-Lo)
    const steps = [
      { hi: 1180, lo: 590, offset: 0.0, dur: 0.21 },
      { hi: 1580, lo: 790, offset: 0.22, dur: 0.21 },
      { hi: 1180, lo: 590, offset: 0.44, dur: 0.21 },
      { hi: 1580, lo: 790, offset: 0.66, dur: 0.23 },
    ];

    steps.forEach((step) => {
      const start = ctx.currentTime + step.offset;
      const end = start + step.dur;

      const oscPrimary = ctx.createOscillator();
      const gainPrimary = ctx.createGain();
      oscPrimary.type = 'sawtooth';
      oscPrimary.frequency.setValueAtTime(step.hi, start);

      gainPrimary.gain.setValueAtTime(0.001, start);
      gainPrimary.gain.exponentialRampToValueAtTime(0.55, start + 0.015);
      gainPrimary.gain.setValueAtTime(0.55, end - 0.03);
      gainPrimary.gain.exponentialRampToValueAtTime(0.001, end);

      oscPrimary.connect(gainPrimary);
      gainPrimary.connect(masterGain);
      oscPrimary.start(start);
      oscPrimary.stop(end + 0.01);

      const oscSub = ctx.createOscillator();
      const gainSub = ctx.createGain();
      oscSub.type = 'square';
      oscSub.frequency.setValueAtTime(step.lo, start);

      gainSub.gain.setValueAtTime(0.001, start);
      gainSub.gain.exponentialRampToValueAtTime(0.28, start + 0.015);
      gainSub.gain.setValueAtTime(0.28, end - 0.03);
      gainSub.gain.exponentialRampToValueAtTime(0.001, end);

      oscSub.connect(gainSub);
      gainSub.connect(masterGain);
      oscSub.start(start);
      oscSub.stop(end + 0.01);
    });
  } catch {
    // Browser autoplay policy may block audio before user gesture
  }
}

export function previewDistressSound(): void {
  playDistressPulse();
}

export function startContinuousDistressSound(): void {
  try {
    const wav = getWavAudio();
    if (wav && wav.paused) {
      wav.currentTime = 0;
      void wav.play().catch(() => {});
    }
  } catch {
    // Ignore HTMLAudio autoplay fallback restrictions
  }
  if (soundIntervalId !== null) return;
  playDistressPulse();
  soundIntervalId = window.setInterval(() => {
    playDistressPulse();
  }, 1050);
}

export function stopContinuousDistressSound(): void {
  if (soundIntervalId !== null) {
    window.clearInterval(soundIntervalId);
    soundIntervalId = null;
  }
  try {
    if (sharedWavAudio && !sharedWavAudio.paused) {
      sharedWavAudio.pause();
      sharedWavAudio.currentTime = 0;
    }
  } catch {
    // Ignore HTMLAudio pause errors
  }
  stopNativeDistressAlarm();
  try {
    if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
      navigator.vibrate(0);
    }
  } catch {
    // Ignore vibration restrictions
  }
}

export function playCheckInChime(): void {
  try {
    if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
      navigator.vibrate([120, 60, 120]);
    }
  } catch {
    // Ignore vibration restrictions
  }

  try {
    const ctx = getAudioContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => {});
    }
    const notes = [523.25, 659.25];
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      const start = ctx.currentTime + idx * 0.13;
      gain.gain.setValueAtTime(0.001, start);
      gain.gain.exponentialRampToValueAtTime(0.12, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, start + 0.16);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + 0.17);
    });
  } catch {
    // Browser autoplay policy may block audio before user gesture
  }
}

