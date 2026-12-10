import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import http from 'http';
import { createRequire } from 'module';
import path from 'path';
import { fileURLToPath } from 'url';
import { getApp, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import type webPushType from 'web-push';

const require = createRequire(import.meta.url);
const webPush = require('web-push') as typeof webPushType;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const firebaseConfig = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, 'firebase-applet-config.json'), 'utf8')
) as { projectId: string };

const adminApp = getApps().length
  ? getApp()
  : initializeApp({ projectId: firebaseConfig.projectId });
const adminAuth = getAuth(adminApp);

const vapidPublicKey = (process.env.VAPID_PUBLIC_KEY || '').trim();
const vapidPrivateKey = (process.env.VAPID_PRIVATE_KEY || '').trim();
const vapidSubject =
  (process.env.VAPID_SUBJECT || '').trim() ||
  'mailto:seguranca-familiar@example.com';
const vapidConfigured = Boolean(vapidPublicKey && vapidPrivateKey);

if (vapidConfigured) {
  webPush.setVapidDetails(vapidSubject, vapidPublicKey, vapidPrivateKey);
}

const ALLOWED_PUSH_HOSTS = [
  'fcm.googleapis.com',
  'android.googleapis.com',
  'updates.push.services.mozilla.com',
  'push.services.mozilla.com',
  'web.push.apple.com',
];

const ALLOWED_PUSH_SUFFIXES = [
  '.push.apple.com',
  '.notify.windows.com',
  '.push.samsungosp.com',
];

function isAllowedPushEndpoint(rawUrl: string): boolean {
  if (typeof rawUrl !== 'string' || rawUrl.length < 12 || rawUrl.length > 1024) {
    return false;
  }
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password) return false;
    if (parsed.port && parsed.port !== '443') return false;
    const host = parsed.hostname.toLowerCase();
    if (ALLOWED_PUSH_HOSTS.includes(host)) return true;
    return ALLOWED_PUSH_SUFFIXES.some((suffix) => host.endsWith(suffix));
  } catch {
    return false;
  }
}

function sanitizeText(val: unknown, maxLen: number, fallback = ''): string {
  if (typeof val !== 'string') return fallback;
  const cleaned = val.trim().replace(/\s+/g, ' ');
  return cleaned ? cleaned.slice(0, maxLen) : fallback;
}

interface IncomingSubscription {
  endpoint: string;
  p256dh: string;
  auth: string;
}

async function startServer() {
  const app = express();
  const httpServer = http.createServer(app);
  app.use(express.json({ limit: '64kb' }));

  app.get('/api/push/config', (_req, res) => {
    res.json({
      enabled: vapidConfigured,
      publicKey: vapidConfigured ? vapidPublicKey : null,
    });
  });

  app.post('/api/push/notify', async (req, res) => {
    const authHeader = req.headers.authorization || '';
    const match = authHeader.match(/^Bearer\s+(.+)$/i);
    if (!match) {
      res.status(401).json({ error: 'Token de autenticação ausente.' });
      return;
    }

    try {
      await adminAuth.verifyIdToken(match[1]);
    } catch {
      res.status(401).json({ error: 'Sessão inválida ou expirada.' });
      return;
    }

    if (!vapidConfigured) {
      res.json({ configured: false, sent: 0, failed: 0 });
      return;
    }

    const body = req.body as Record<string, unknown>;
    const kind = body?.kind;
    if (
      kind !== 'attention' &&
      kind !== 'checkin' &&
      kind !== 'zone_entry' &&
      kind !== 'zone_exit' &&
      kind !== 'location_request'
    ) {
      res.status(400).json({ error: 'Tipo de notificação inválido.' });
      return;
    }

    const checkInId = sanitizeText(body.checkInId, 128);
    const deviceId = sanitizeText(body.deviceId, 128);
    const memberName = sanitizeText(body.memberName, 50, 'Familiar');
    const deviceName = sanitizeText(body.deviceName, 50, 'Celular');
    const message = sanitizeText(body.message, 160, 'Atualização familiar');
    const lat = typeof body.lat === 'number' && Number.isFinite(body.lat)
      ? Math.min(90, Math.max(-90, body.lat))
      : undefined;
    const lng = typeof body.lng === 'number' && Number.isFinite(body.lng)
      ? Math.min(180, Math.max(-180, body.lng))
      : undefined;

    const rawSubs = Array.isArray(body.subscriptions) ? body.subscriptions : [];
    const validSubs: IncomingSubscription[] = [];
    for (const item of rawSubs.slice(0, 20)) {
      if (!item || typeof item !== 'object') continue;
      const candidate = item as Record<string, unknown>;
      const endpoint = typeof candidate.endpoint === 'string' ? candidate.endpoint : '';
      const p256dh = typeof candidate.p256dh === 'string' ? candidate.p256dh : '';
      const auth = typeof candidate.auth === 'string' ? candidate.auth : '';
      if (
        isAllowedPushEndpoint(endpoint) &&
        p256dh.length >= 16 &&
        p256dh.length <= 256 &&
        auth.length >= 8 &&
        auth.length <= 128
      ) {
        validSubs.push({ endpoint, p256dh, auth });
      }
    }

    if (validSubs.length === 0) {
      res.json({ configured: true, sent: 0, failed: 0 });
      return;
    }

    const isUrgent = kind === 'attention';
    const isLocationRequest = kind === 'location_request';
    const title = isUrgent
      ? `URGENTE · Pedido de Socorro — ${memberName}`
      : isLocationRequest
        ? `Solicitação de Posição — ${memberName}`
        : kind === 'zone_entry' || kind === 'zone_exit'
          ? `Zona Segura · ${memberName}`
          : `Check-in · ${memberName}`;

    const pushBody = isUrgent
      ? `${deviceName}: precisa de ajuda agora. Toque para abrir no mapa.`
      : isLocationRequest
        ? `${memberName} (${deviceName}) pediu sua localização agora. Toque para atualizar o mapa.`
        : `${message} (${deviceName})`;

    const payload = JSON.stringify({
      kind,
      title,
      body: pushBody,
      checkInId,
      deviceId,
      lat,
      lng,
    });

    const results = await Promise.allSettled(
      validSubs.map((sub) =>
        webPush.sendNotification(
          {
            endpoint: sub.endpoint,
            keys: { p256dh: sub.p256dh, auth: sub.auth },
          },
          payload,
          {
            TTL: isUrgent || isLocationRequest ? 300 : 1800,
            urgency: isUrgent || isLocationRequest ? 'high' : 'normal',
          }
        )
      )
    );

    let sent = 0;
    let failed = 0;
    for (const result of results) {
      if (result.status === 'fulfilled') {
        sent += 1;
      } else {
        failed += 1;
      }
    }

    res.json({ configured: true, sent, failed });
  });

  if (process.env.NODE_ENV !== 'production') {
    process.env.DISABLE_HMR = 'true';
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        ws: {
          server: httpServer,
        },
        allowedHosts: ['.run.app'],
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(
      express.static(distDir, {
        setHeaders: (res, filePath) => {
          const base = path.basename(filePath);
          if (
            base === 'index.html' ||
            base === 'apk-auth.html' ||
            base === 'sw.js' ||
            base === 'sw-notifications.js' ||
            base === 'manifest.webmanifest'
          ) {
            res.setHeader(
              'Cache-Control',
              'no-cache, no-store, must-revalidate'
            );
          }
        },
      })
    );
    app.get('*', (_req, res) => {
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const port =
    process.env.NODE_ENV === 'production'
      ? Number(process.env.PORT) || 3000
      : 3000;
  httpServer.listen(port, '0.0.0.0', () => {
    console.log(`Segurança Familiar server listening on port ${port}`);
  });
}

void startServer();
