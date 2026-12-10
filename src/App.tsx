import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { APIProvider } from '@vis.gl/react-google-maps';
import {
  getRedirectResult,
  GoogleAuthProvider,
  onAuthStateChanged,
  onIdTokenChanged,
  signInWithCredential,
  signInWithPopup,
  signOut,
  User,
} from 'firebase/auth';
import firebaseConfig from '../firebase-applet-config.json';
import {
  collection,
  doc,
  getDocs,
  getDocsFromServer,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  Timestamp,
  updateDoc,
  where,
} from 'firebase/firestore';
import {
  AlertTriangle,
  Bell,
  BellOff,
  CheckCircle2,
  Clock,
  LocateFixed,
  Lock,
  Map as MapIcon,
  MapPin,
  Menu,
  Navigation,
  Shield,
  Smartphone,
  X,
} from 'lucide-react';
import { AuthOnboarding } from './components/AuthOnboarding';
import {
  CheckInFeed,
  STANDARD_CHECKIN_MESSAGE,
} from './components/CheckInFeed';
import { DeviceListPanel } from './components/DeviceListPanel';
import { FamilyMap } from './components/FamilyMap';
import { LeafletFamilyMap } from './components/LeafletFamilyMap';
import {
  MapErrorBoundary,
  MapFallbackView,
} from './components/MapFallbackAndBoundary';
import { MapStandbyView } from './components/MapStandbyView';
import { NotificationGuideModal } from './components/NotificationGuideModal';
import { OfflineIndicator } from './components/OfflineIndicator';
import { PrivacyConsentPanel } from './components/PrivacyConsentPanel';
import { SafeZoneManager } from './components/SafeZoneManager';
import { useTheme } from './hooks/useTheme';
import {
  initAudioUnlockListener,
  playCheckInChime,
  startContinuousDistressSound,
  stopContinuousDistressSound,
} from './lib/distressAudio';
import {
  clearDistressNotification,
  getNotificationPermission,
  type NotifPermissionState,
  requestNotificationPermission,
  showCheckInNotification,
  showLocationRequestNotification,
  showUrgentDistressNotification,
} from './lib/notifications';
import {
  getNativeAppVersionInfo,
  getNativeSafeZoneState,
  hasNativeSmsPermission,
  isRunningInsideNativeAndroidApk,
  refreshNativeAndroidAuthToken,
  reportNativeLocationFix,
  requestNativeSmsPermission,
  sendNativeCircleSms,
  startNativeApkGoogleLogin,
  startNativeDistressAlarm,
  stopNativeDistressAlarm,
  subscribeNativeLocationUpdates,
  subscribeNativeZoneState,
  syncNativeBackgroundLocation,
} from './lib/nativeAndroidBridge';
import { registerDeviceWebPush } from './lib/webPushClient';
import {
  auth,
  db,
  googleProvider,
  handleFirestoreError,
  OperationType,
} from './lib/firebase';
import {
  buildGoogleMapsLocationUrl,
  calculateDistanceMeters,
  computeNextSafeZoneState,
  DEFAULT_BRAZIL_CENTER,
  formatCoords,
  formatRelativeTime,
  type GeoFixResult,
  getBestCurrentPosition,
  getSafeZoneExitRadiusMeters,
  isResponsavelRole,
  sanitizePhoneNumber,
} from './lib/geo';
import {
  getMapsQuotaDateKey,
  markLocalMapQuotaReached,
  recordLocalMapLoad,
} from './lib/mapUsage';
import {
  acknowledgeDistressAlert,
  createFamilyCheckIn,
  ensureUserProfile,
  leaveFamilyCircle,
  recordCircleMapLoad,
  recordCircleMapQuotaHit,
  recordLocationConsent,
  updateDeviceTelemetry,
} from './services/familyService';
import type {
  FamilyCheckIn,
  FamilyCircle,
  FamilyDevice,
  LatLngLiteral,
  SafeZone,
  UserProfile,
} from './types/family';

type SidebarTab = 'devices' | 'zones' | 'history' | 'privacy';

const MAPS_API_KEY = import.meta.env.VITE_GOOGLE_MAPS_API_KEY || '';
const ALERT_WINDOW_MS = 15 * 60 * 1000;
const CHECKIN_LIVE_WINDOW_MS = 30 * 60 * 1000;
const CHECKIN_RESUME_WINDOW_MS = 30 * 60 * 1000;
const CHECKIN_FIRST_BOOT_WINDOW_MS = 90 * 1000;
const CHECKIN_NOTIFY_WINDOW_MS = 5 * 60 * 1000;

function loadPersistedSeenEvents(storageKey: string): string[] | null {
  try {
    const raw = window.localStorage.getItem(storageKey);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((x): x is string => typeof x === 'string' && x.length > 0)
      : null;
  } catch {
    return null;
  }
}

function savePersistedSeenEvents(storageKey: string, ids: Set<string>): void {
  try {
    const recent = Array.from(ids).slice(-160);
    window.localStorage.setItem(storageKey, JSON.stringify(recent));
  } catch {
    // Ignore storage quota errors
  }
}

function loadPersistedZoneIds(storageKey: string): string[] | null {
  try {
    const raw = window.localStorage.getItem(storageKey);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((x): x is string => typeof x === 'string' && x.length > 0)
      : null;
  } catch {
    return null;
  }
}

function savePersistedZoneIds(storageKey: string, zoneIds: string[]): void {
  try {
    window.localStorage.setItem(storageKey, JSON.stringify(zoneIds));
  } catch {
    // Ignore storage quota errors
  }
}

export default function App() {
  const [quotaExceeded, setQuotaExceeded] = useState(() =>
    Boolean(
      (window as unknown as { __gmpQuotaExceeded?: boolean }).__gmpQuotaExceeded
    )
  );
  const [mapRenderFailed, setMapRenderFailed] = useState(false);
  const [mapRetryKey, setMapRetryKey] = useState(0);
  const [mapOpened, setMapOpened] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [userProfile, setUserProfile] = useState<UserProfile | null>(null);
  const [circle, setCircle] = useState<FamilyCircle | null>(null);
  const [devicesMap, setDevicesMap] = useState<Record<string, FamilyDevice>>({});
  const [zonesMap, setZonesMap] = useState<Record<string, SafeZone>>({});
  const [checkIns, setCheckIns] = useState<FamilyCheckIn[]>([]);

  const [activeTab, setActiveTab] = useState<SidebarTab>('devices');
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(true);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string | null>(null);
  const [focusTarget, setFocusTarget] = useState<LatLngLiteral | null>(null);
  const [routeTargetDevice, setRouteTargetDevice] =
    useState<FamilyDevice | null>(null);

  // Safe zone creation state shared with map
  const [mapPickingMode, setMapPickingMode] = useState(false);
  const [draftZoneCoords, setDraftZoneCoords] = useState<LatLngLiteral | null>(
    null
  );
  const [draftZoneRadius, setDraftZoneRadius] = useState(250);

  // Real browser Geolocation + Battery state
  const [currentCoords, setCurrentCoords] = useState<LatLngLiteral | null>(null);
  const [gpsError, setGpsError] = useState<string | null>(null);
  const [sharingEnabled, setSharingEnabled] = useState(true);
  const [quickCheckInBusy, setQuickCheckInBusy] = useState(false);
  const [syncingLocation, setSyncingLocation] = useState(false);
  const [keepScreenAwake, setKeepScreenAwake] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    try {
      return window.localStorage.getItem('seguranca_familiar_wake_lock') === '1';
    } catch {
      return false;
    }
  });
  const wakeLockSupported =
    typeof navigator !== 'undefined' && 'wakeLock' in navigator;

  const { theme, setTheme } = useTheme();

  const [leavingCircle, setLeavingCircle] = useState(false);
  const [loginBusy, setLoginBusy] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);

  // Pedido de Socorro instant dispatch & global acknowledgment state
  const [distressSending, setDistressSending] = useState(false);
  const [acknowledging, setAcknowledging] = useState(false);
  const [distressError, setDistressError] = useState<string | null>(null);
  const [distressSentBanner, setDistressSentBanner] = useState<string | null>(
    null
  );
  const [requestingLocTargetId, setRequestingLocTargetId] = useState<
    string | null
  >(null);
  const [locationReqBanner, setLocationReqBanner] = useState<string | null>(
    null
  );

  // System notifications & discrete check-in toast
  const [notifPermission, setNotifPermission] = useState<NotifPermissionState>(
    () => getNotificationPermission()
  );
  const [notifPromptDismissed, setNotifPromptDismissed] = useState(false);
  const [notifGuideOpen, setNotifGuideOpen] = useState(false);
  const [notifGuideFeedback, setNotifGuideFeedback] = useState<string | null>(
    null
  );
  const [latestCheckInNotice, setLatestCheckInNotice] =
    useState<FamilyCheckIn | null>(null);

  const lastPushRef = useRef<{ at: number; lat: number; lng: number } | null>(
    null
  );
  const geoFixInFlightRef = useRef<Promise<GeoFixResult | null> | null>(null);
  const latestWatchFixRef = useRef<{
    coords: LatLngLiteral;
    accuracy: number;
    speedKmh: number;
    at: number;
  } | null>(null);
  const pendingNotifActionRef = useRef<{
    action: string;
    data: {
      checkInId?: string;
      deviceId?: string;
      lat?: number;
      lng?: number;
    };
  } | null>(null);
  const lastZoneIdsRef = useRef<string[]>([]);
  const zoneSeededKeyRef = useRef<string>('');
  const [nativeZoneState, setNativeZoneState] = useState<{
    inSafeZone: boolean;
    zoneIds: string[];
    zoneNames: string[];
  }>(
    () =>
      getNativeSafeZoneState() ?? {
        inSafeZone: false,
        zoneIds: [],
        zoneNames: [],
      }
  );
  const [webZoneEconomy, setWebZoneEconomy] = useState<{
    inSafeZone: boolean;
    zoneNames: string[];
  }>({
    inSafeZone: false,
    zoneNames: [],
  });
  const nativeHandlesSafeZones =
    isRunningInsideNativeAndroidApk() &&
    (getNativeAppVersionInfo()?.nativeVersion ?? 0) >= 8;
  const inSafeZoneEconomy = nativeHandlesSafeZones
    ? nativeZoneState.inSafeZone
    : webZoneEconomy.inSafeZone;
  const activeSafeZoneNames = nativeHandlesSafeZones
    ? nativeZoneState.zoneNames
    : webZoneEconomy.zoneNames;
  const inSafeZoneEconomyRef = useRef(false);
  inSafeZoneEconomyRef.current = inSafeZoneEconomy;

  const circleRef = useRef<FamilyCircle | null>(null);
  const myDeviceRef = useRef<FamilyDevice | null>(null);
  const devicesRef = useRef<FamilyDevice[]>([]);
  const safeZonesRef = useRef<SafeZone[]>([]);
  const extraMemberUidsRef = useRef<string[]>([]);
  const userRef = useRef<User | null>(null);
  const sharingEnabledRef = useRef(true);
  const [unreadHistoryCount, setUnreadHistoryCount] = useState(0);
  const respondedLocationReqIdsRef = useRef<Set<string>>(new Set());
  const seenEventIdsRef = useRef<Set<string>>(new Set());
  const eventsInitializedRef = useRef(false);
  const lastResumeSyncRef = useRef(0);
  const activeTabRef = useRef<SidebarTab>('devices');
  const mobileDrawerOpenRef = useRef(true);
  const checkInNoticeTimerRef = useRef<number | null>(null);
  const locationReqTimerRef = useRef<number | null>(null);

  activeTabRef.current = activeTab;
  mobileDrawerOpenRef.current = mobileDrawerOpen;

  useEffect(() => {
    if (activeTab === 'history' && mobileDrawerOpen) {
      setUnreadHistoryCount(0);
    }
  }, [activeTab, mobileDrawerOpen]);

  useEffect(() => {
    return initAudioUnlockListener();
  }, []);

  useEffect(() => {
    const syncPermission = () => {
      const next = getNotificationPermission();
      setNotifPermission((prev) => {
        if (prev !== next && next !== 'granted') {
          setNotifPromptDismissed(false);
        }
        return next;
      });
    };
    window.addEventListener('focus', syncPermission);
    document.addEventListener('visibilitychange', syncPermission);
    return () => {
      window.removeEventListener('focus', syncPermission);
      document.removeEventListener('visibilitychange', syncPermission);
    };
  }, []);

  useEffect(() => {
    if (
      isRunningInsideNativeAndroidApk() ||
      !authReady ||
      !user ||
      !circle?.circleId ||
      notifPermission !== 'granted'
    ) {
      return;
    }
    void registerDeviceWebPush({
      user,
      circleId: circle.circleId,
      deviceId: user.uid,
    });
  }, [authReady, user, circle?.circleId, notifPermission]);

  useEffect(() => {
    return () => {
      if (checkInNoticeTimerRef.current !== null) {
        window.clearTimeout(checkInNoticeTimerRef.current);
      }
      if (locationReqTimerRef.current !== null) {
        window.clearTimeout(locationReqTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    const onQuota = () => {
      setQuotaExceeded(true);
      markLocalMapQuotaReached();
      if (circleRef.current) {
        void recordCircleMapQuotaHit(circleRef.current, getMapsQuotaDateKey());
      }
    };
    window.addEventListener('gmp-quota-exceeded', onQuota);
    return () => window.removeEventListener('gmp-quota-exceeded', onQuota);
  }, []);

  useEffect(() => {
    if (!quotaExceeded) return;
    markLocalMapQuotaReached();
    if (circle) {
      const todayKey = getMapsQuotaDateKey();
      if (circle.mapQuotaHitDate !== todayKey) {
        void recordCircleMapQuotaHit(circle, todayKey);
      }
    }
  }, [quotaExceeded, circle]);

  const handleTrackMapUsage = useCallback(() => {
    const res = recordLocalMapLoad();
    if (res.incremented && circleRef.current) {
      void recordCircleMapLoad(circleRef.current, res.dateKey);
    }
  }, []);

  useEffect(() => {
    void getRedirectResult(auth).catch(() => {});
    const unsub = onAuthStateChanged(auth, async (nextUser) => {
      setUser(nextUser);
      if (nextUser) {
        try {
          const profile = await ensureUserProfile(nextUser);
          setUserProfile(profile);
        } catch (err) {
          console.error(err);
        }
      } else {
        setUserProfile(null);
        setCircle(null);
        setDevicesMap({});
        setZonesMap({});
        setCheckIns([]);
      }
      setAuthReady(true);
    });
    return () => unsub();
  }, []);

  // Subscribe to user profile
  useEffect(() => {
    if (!authReady || !user) return;
    const path = `users/${user.uid}`;
    return onSnapshot(
      doc(db, 'users', user.uid),
      (snap) => {
        if (snap.exists()) {
          setUserProfile(snap.data() as UserProfile);
        }
      },
      (error) => {
        handleFirestoreError(error, OperationType.GET, path);
      }
    );
  }, [authReady, user]);

  const activeCircleId = leavingCircle ? '' : (userProfile?.circleId || '');

  // Subscribe to circle document
  useEffect(() => {
    if (!authReady || !user || !activeCircleId) {
      setCircle(null);
      return;
    }
    const path = `circles/${activeCircleId}`;
    return onSnapshot(
      doc(db, 'circles', activeCircleId),
      (snap) => {
        if (snap.exists()) {
          setCircle(snap.data() as FamilyCircle);
        } else {
          setCircle(null);
          // Clear stale circleId reference on user profile if circle was deleted
          void updateDoc(doc(db, 'users', user.uid), {
            circleId: '',
            updatedAt: serverTimestamp(),
          }).catch(() => {});
        }
      },
      (error) => {
        handleFirestoreError(error, OperationType.GET, path);
      }
    );
  }, [authReady, user, activeCircleId]);

  const deviceIdsKey = circle?.deviceIds?.join(',') ?? '';
  const safeZoneIdsKey = circle?.safeZoneIds?.join(',') ?? '';

  // Subscribe to each device doc in circle.deviceIds
  useEffect(() => {
    if (!authReady || !user || !circle || !deviceIdsKey) {
      setDevicesMap({});
      return;
    }
    const ids = deviceIdsKey.split(',').filter(Boolean);
    setDevicesMap((prev) => {
      const next: Record<string, FamilyDevice> = {};
      ids.forEach((id) => {
        if (prev[id]) next[id] = prev[id];
      });
      return next;
    });

    const unsubs = ids.map((deviceId) => {
      const path = `circles/${circle.circleId}/members/${deviceId}`;
      return onSnapshot(
        doc(db, 'circles', circle.circleId, 'members', deviceId),
        (snap) => {
          if (snap.exists()) {
            const dev = snap.data() as FamilyDevice;
            setDevicesMap((prev) => ({ ...prev, [deviceId]: dev }));
          }
        },
        (error) => {
          handleFirestoreError(error, OperationType.GET, path);
        }
      );
    });

    return () => {
      unsubs.forEach((u) => u());
    };
  }, [authReady, user, circle?.circleId, deviceIdsKey]);

  // Subscribe to each safeZone doc in circle.safeZoneIds
  useEffect(() => {
    if (!authReady || !user || !circle || !safeZoneIdsKey) {
      setZonesMap({});
      return;
    }
    const ids = safeZoneIdsKey.split(',').filter(Boolean);
    setZonesMap((prev) => {
      const next: Record<string, SafeZone> = {};
      ids.forEach((id) => {
        if (prev[id]) next[id] = prev[id];
      });
      return next;
    });

    const unsubs = ids.map((zoneId) => {
      const path = `circles/${circle.circleId}/safeZones/${zoneId}`;
      return onSnapshot(
        doc(db, 'circles', circle.circleId, 'safeZones', zoneId),
        (snap) => {
          if (snap.exists()) {
            const z = snap.data() as SafeZone;
            setZonesMap((prev) => ({ ...prev, [zoneId]: z }));
          }
        },
        (error) => {
          handleFirestoreError(error, OperationType.GET, path);
        }
      );
    });

    return () => {
      unsubs.forEach((u) => u());
    };
  }, [authReady, user, circle?.circleId, safeZoneIdsKey]);

  // Subscribe to check-ins using secure list query (Pillar 8) + resume catch-up
  useEffect(() => {
    seenEventIdsRef.current = new Set();
    eventsInitializedRef.current = false;
    setUnreadHistoryCount(0);
    if (!authReady || !user || !circle) {
      setCheckIns([]);
      setLatestCheckInNotice(null);
      return;
    }

    const storageKey = `sf_seen_events_${circle.circleId}_${user.uid}`;
    const path = `circles/${circle.circleId}/checkIns`;
    const q = query(
      collection(db, 'circles', circle.circleId, 'checkIns'),
      where('circleMemberUids', 'array-contains', user.uid),
      limit(500)
    );

    const handleCheckInDocs = (list: FamilyCheckIn[]) => {
      list.sort((a, b) => {
        const tA = a.createdAt?.toMillis?.() ?? Date.now();
        const tB = b.createdAt?.toMillis?.() ?? Date.now();
        return tB - tA;
      });
      setCheckIns(list);

      const now = Date.now();
      const myId = myDeviceRef.current?.deviceId || user.uid;

      if (!eventsInitializedRef.current) {
        const persistedIds = loadPersistedSeenEvents(storageKey);
        const hadPersistedStore = persistedIds !== null;
        if (persistedIds) {
          persistedIds.forEach((id) => seenEventIdsRef.current.add(id));
        }

        const unseenOnBoot = list.filter(
          (item) => !seenEventIdsRef.current.has(item.checkInId)
        );
        list.forEach((item) => seenEventIdsRef.current.add(item.checkInId));
        savePersistedSeenEvents(storageKey, seenEventIdsRef.current);
        eventsInitializedRef.current = true;

        const pendingReq = list.find(
          (item) =>
            item.authorUid !== user.uid &&
            item.type === 'location_request' &&
            !item.acknowledgedAt &&
            (!item.targetDeviceId || item.targetDeviceId === myId) &&
            (!item.createdAt?.toMillis ||
              now - item.createdAt.toMillis() < CHECKIN_NOTIFY_WINDOW_MS)
        );
        if (
          pendingReq &&
          sharingEnabledRef.current &&
          !respondedLocationReqIdsRef.current.has(pendingReq.checkInId)
        ) {
          void respondToLocationRequest(
            pendingReq.checkInId,
            pendingReq.targetDeviceId,
            false
          );
        }

        const bootWindowMs = hadPersistedStore
          ? CHECKIN_RESUME_WINDOW_MS
          : CHECKIN_FIRST_BOOT_WINDOW_MS;
        const recentCheckIns = unseenOnBoot.filter(
          (item) =>
            item.authorUid !== user.uid &&
            (item.type === 'checkin' ||
              item.type === 'zone_entry' ||
              item.type === 'zone_exit') &&
            (!item.createdAt?.toMillis ||
              now - item.createdAt.toMillis() < bootWindowMs)
        );
        if (recentCheckIns.length > 0) {
          const latestCheckIn = recentCheckIns[0];
          setLatestCheckInNotice(latestCheckIn);
          if (
            !(activeTabRef.current === 'history' && mobileDrawerOpenRef.current)
          ) {
            setUnreadHistoryCount((c) => c + recentCheckIns.length);
          }
          if (checkInNoticeTimerRef.current !== null) {
            window.clearTimeout(checkInNoticeTimerRef.current);
          }
          checkInNoticeTimerRef.current = window.setTimeout(
            () => {
              setLatestCheckInNotice(null);
              checkInNoticeTimerRef.current = null;
            },
            getNotificationPermission() === 'granted' ? 8000 : 12000
          );
          playCheckInChime();
          void showCheckInNotification(latestCheckIn, () => {
            setFocusTarget({ lat: latestCheckIn.lat, lng: latestCheckIn.lng });
            setSelectedDeviceId(latestCheckIn.deviceId);
            setMapOpened(true);
            setMobileDrawerOpen(false);
          });
        }
        return;
      }

      const incoming = list.filter(
        (item) => !seenEventIdsRef.current.has(item.checkInId)
      );
      if (incoming.length === 0) return;
      incoming.forEach((item) => seenEventIdsRef.current.add(item.checkInId));
      savePersistedSeenEvents(storageKey, seenEventIdsRef.current);

      const fromOthers = incoming.filter((item) => item.authorUid !== user.uid);
      if (fromOthers.length === 0) return;

      const urgentIncoming = fromOthers.filter(
        (item) =>
          item.type === 'attention' &&
          !item.acknowledgedAt &&
          (!item.createdAt?.toMillis ||
            now - item.createdAt.toMillis() < CHECKIN_LIVE_WINDOW_MS)
      );

      const checkInIncoming = fromOthers.filter(
        (item) =>
          (item.type === 'checkin' ||
            item.type === 'zone_entry' ||
            item.type === 'zone_exit') &&
          (!item.createdAt?.toMillis ||
            now - item.createdAt.toMillis() < CHECKIN_LIVE_WINDOW_MS)
      );

      const locationReqIncoming = fromOthers.filter(
        (item) =>
          item.type === 'location_request' &&
          !item.acknowledgedAt &&
          (!item.targetDeviceId || item.targetDeviceId === myId) &&
          (!item.createdAt?.toMillis ||
            now - item.createdAt.toMillis() < CHECKIN_LIVE_WINDOW_MS)
      );

      if (urgentIncoming.length > 0) {
        const latest = urgentIncoming[0];
        setFocusTarget({ lat: latest.lat, lng: latest.lng });
        setSelectedDeviceId(latest.deviceId);
        setMobileDrawerOpen(false);
        try {
          window.focus();
        } catch {
          // Ignore window focus restrictions
        }
        void showUrgentDistressNotification(latest, () => {
          setFocusTarget({ lat: latest.lat, lng: latest.lng });
          setSelectedDeviceId(latest.deviceId);
          setMobileDrawerOpen(false);
        });
      }

      if (checkInIncoming.length > 0) {
        const latestCheckIn = checkInIncoming[0];
        setLatestCheckInNotice(latestCheckIn);
        if (
          !(activeTabRef.current === 'history' && mobileDrawerOpenRef.current)
        ) {
          setUnreadHistoryCount((c) => c + checkInIncoming.length);
        }
        if (checkInNoticeTimerRef.current !== null) {
          window.clearTimeout(checkInNoticeTimerRef.current);
        }
        checkInNoticeTimerRef.current = window.setTimeout(
          () => {
            setLatestCheckInNotice(null);
            checkInNoticeTimerRef.current = null;
          },
          getNotificationPermission() === 'granted' ? 8000 : 12000
        );

        const hasOtherActiveUrgent = list.some(
          (item) =>
            item.authorUid !== user.uid &&
            item.type === 'attention' &&
            !item.acknowledgedAt &&
            (!item.createdAt?.toMillis ||
              now - item.createdAt.toMillis() < ALERT_WINDOW_MS)
        );
        if (!hasOtherActiveUrgent) {
          playCheckInChime();
        }
        void showCheckInNotification(latestCheckIn, () => {
          setFocusTarget({ lat: latestCheckIn.lat, lng: latestCheckIn.lng });
          setSelectedDeviceId(latestCheckIn.deviceId);
          setMobileDrawerOpen(false);
        });
      }

      if (locationReqIncoming.length > 0) {
        const latestReq = locationReqIncoming[0];
        const hasOtherActiveUrgent = list.some(
          (item) =>
            item.authorUid !== user.uid &&
            item.type === 'attention' &&
            !item.acknowledgedAt &&
            (!item.createdAt?.toMillis ||
              now - item.createdAt.toMillis() < ALERT_WINDOW_MS)
        );
        if (!hasOtherActiveUrgent) {
          playCheckInChime();
        }
        void showLocationRequestNotification(latestReq, () => {
          void respondToLocationRequest(
            latestReq.checkInId,
            latestReq.targetDeviceId,
            true
          );
        });
        if (
          sharingEnabledRef.current &&
          !respondedLocationReqIdsRef.current.has(latestReq.checkInId)
        ) {
          void respondToLocationRequest(
            latestReq.checkInId,
            latestReq.targetDeviceId,
            false
          );
          showLocationReqNotice(
            `${latestReq.memberName} solicitou sua posição — GPS atualizado agora.`
          );
        } else if (!sharingEnabledRef.current) {
          showLocationReqNotice(
            `${latestReq.memberName} solicitou sua posição agora (compartilhamento pausado).`
          );
        }
      }
    };

    const unsubSnapshot = onSnapshot(
      q,
      (snapshot) => {
        handleCheckInDocs(
          snapshot.docs.map((d) => d.data() as FamilyCheckIn)
        );
      },
      (error) => {
        handleFirestoreError(error, OperationType.LIST, path);
      }
    );

    const catchUpOnResume = () => {
      if (document.visibilityState === 'hidden') return;
      const now = Date.now();
      if (now - lastResumeSyncRef.current < 10_000) return;
      lastResumeSyncRef.current = now;
      void getDocsFromServer(q)
        .catch(() => getDocs(q))
        .then((snap) => {
          handleCheckInDocs(snap.docs.map((d) => d.data() as FamilyCheckIn));
        })
        .catch(() => {
          lastResumeSyncRef.current = 0;
        });
    };

    document.addEventListener('visibilitychange', catchUpOnResume);
    window.addEventListener('focus', catchUpOnResume);
    window.addEventListener('online', catchUpOnResume);

    return () => {
      unsubSnapshot();
      document.removeEventListener('visibilitychange', catchUpOnResume);
      window.removeEventListener('focus', catchUpOnResume);
      window.removeEventListener('online', catchUpOnResume);
    };
  }, [authReady, user, circle?.circleId]);

  const devices = useMemo(() => Object.values(devicesMap), [devicesMap]);
  const safeZones = useMemo(() => Object.values(zonesMap), [zonesMap]);

  const myDevice = useMemo(
    () => (user ? devicesMap[user.uid] ?? null : null),
    [devicesMap, user]
  );

  const effectiveMyDevice = useMemo<FamilyDevice | null>(() => {
    if (!user || !circle) return null;
    const watchCoords =
      latestWatchFixRef.current &&
      Date.now() - latestWatchFixRef.current.at < 120_000
        ? latestWatchFixRef.current.coords
        : null;
    const liveCoords = watchCoords ?? currentCoords;
    if (myDevice) {
      if (
        liveCoords &&
        Number.isFinite(liveCoords.lat) &&
        Number.isFinite(liveCoords.lng)
      ) {
        return { ...myDevice, lat: liveCoords.lat, lng: liveCoords.lng };
      }
      return myDevice;
    }
    const nowTs = Timestamp.now();
    return {
      deviceId: user.uid,
      circleId: circle.circleId,
      ownerUid: user.uid,
      joinedWithCode: circle.inviteCode,
      displayName:
        userProfile?.displayName || user.displayName || 'Familiar',
      roleLabel: 'Membro',
      deviceName: 'Celular',
      avatarColor: '#1D4ED8',
      isSimulated: false,
      sharingEnabled,
      lat: liveCoords?.lat ?? DEFAULT_BRAZIL_CENTER.lat,
      lng: liveCoords?.lng ?? DEFAULT_BRAZIL_CENTER.lng,
      accuracy: 50,
      batteryLevel: 85,
      isCharging: false,
      speedKmh: 0,
      movementState: 'stationary',
      addressLabel: 'Localização atual',
      createdAt: nowTs,
      updatedAt: nowTs,
    };
  }, [
    user,
    circle,
    myDevice,
    currentCoords,
    userProfile?.displayName,
    sharingEnabled,
  ]);

  const circleMemberExtraUids = useMemo(
    () =>
      Array.from(
        new Set(
          devices
            .filter((d) => !d.isSimulated && d.ownerUid)
            .map((d) => d.ownerUid)
        )
      ),
    [devices]
  );

  const nativeZonesPayload = useMemo(
    () =>
      safeZones.map((z) => ({
        zoneId: z.zoneId,
        name: z.name,
        lat: z.lat,
        lng: z.lng,
        radiusMeters: z.radiusMeters,
      })),
    [safeZones]
  );

  const nativeZonesSignature = useMemo(
    () => JSON.stringify(nativeZonesPayload),
    [nativeZonesPayload]
  );

  const nativeCirclePhones = useMemo(() => {
    const myId = myDevice?.deviceId || user?.uid;
    const myPhone = sanitizePhoneNumber(myDevice?.phoneNumber ?? '');
    return Array.from(
      new Set(
        devices
          .filter((d) => !d.isSimulated && d.deviceId !== myId)
          .map((d) => sanitizePhoneNumber(d.phoneNumber ?? ''))
          .filter((p) => Boolean(p) && p !== myPhone)
      )
    );
  }, [devices, myDevice?.deviceId, myDevice?.phoneNumber, user?.uid]);

  const nativeCirclePhonesKey = nativeCirclePhones.join(',');
  const circleMemberExtraUidsKey = circleMemberExtraUids.join(',');

  // Sync Firebase ID token and circle config with native Android APK Foreground Service
  useEffect(() => {
    const syncNativeService = async (activeUser: User | null) => {
      if (!authReady || !activeUser || leavingCircle || !circle?.circleId) {
        syncNativeBackgroundLocation(false, null);
        return;
      }
      try {
        const idToken = await activeUser.getIdToken();
        syncNativeBackgroundLocation(true, {
          circleId: circle.circleId,
          deviceId: myDevice?.deviceId || activeUser.uid,
          uid: activeUser.uid,
          memberName:
            myDevice?.displayName ||
            userProfile?.displayName ||
            activeUser.displayName ||
            'Familiar',
          deviceName: myDevice?.deviceName || 'Celular',
          roleLabel: myDevice?.roleLabel || 'Membro',
          projectId: firebaseConfig.projectId,
          databaseId: firebaseConfig.firestoreDatabaseId,
          apiKey: firebaseConfig.apiKey,
          idToken,
          refreshToken: activeUser.refreshToken || '',
          intervalMs: 60_000,
          sharingEnabled,
          safeZones: nativeZonesPayload,
          circlePhones: nativeCirclePhones,
          memberUids: circleMemberExtraUids,
        });
      } catch {
        // Ignore token fetch errors while offline
      }
    };

    void syncNativeService(user);
    const initialZoneState = getNativeSafeZoneState();
    if (initialZoneState) {
      setNativeZoneState(initialZoneState);
    }

    const onReturnSync = () => {
      if (document.visibilityState === 'visible') {
        void syncNativeService(userRef.current);
        const latestZoneState = getNativeSafeZoneState();
        if (latestZoneState) {
          setNativeZoneState(latestZoneState);
        }
      }
    };
    document.addEventListener('visibilitychange', onReturnSync);
    window.addEventListener('focus', onReturnSync);

    const unsubToken = onIdTokenChanged(auth, (tokenUser) => {
      if (!tokenUser) {
        syncNativeBackgroundLocation(false, null);
        return;
      }
      void tokenUser
        .getIdToken()
        .then((token) => {
          refreshNativeAndroidAuthToken(
            token,
            tokenUser.refreshToken || undefined
          );
        })
        .catch(() => {});
    });

    const unsubNativeLoc = subscribeNativeLocationUpdates((fix) => {
      setCurrentCoords(fix.coords);
    });

    const unsubNativeZone = subscribeNativeZoneState((state) => {
      setNativeZoneState(state);
    });

    return () => {
      document.removeEventListener('visibilitychange', onReturnSync);
      window.removeEventListener('focus', onReturnSync);
      unsubToken();
      unsubNativeLoc();
      unsubNativeZone();
    };
  }, [
    authReady,
    user,
    leavingCircle,
    sharingEnabled,
    circle?.circleId,
    myDevice?.deviceId,
    myDevice?.displayName,
    myDevice?.deviceName,
    myDevice?.roleLabel,
    userProfile?.displayName,
    nativeZonesSignature,
    nativeCirclePhonesKey,
    circleMemberExtraUidsKey,
  ]);

  const activeAlerts = useMemo(() => {
    const now = Date.now();
    return checkIns.filter((item) => {
      if (item.type !== 'attention') return false;
      if (item.acknowledgedAt) return false;
      const ms = item.createdAt?.toMillis?.();
      if (!ms) return true;
      return now - ms < ALERT_WINDOW_MS;
    });
  }, [checkIns]);

  const incomingAlertsFromOthers = useMemo(
    () =>
      user ? activeAlerts.filter((item) => item.authorUid !== user.uid) : [],
    [activeAlerts, user]
  );

  const myActiveAlerts = useMemo(
    () =>
      user ? activeAlerts.filter((item) => item.authorUid === user.uid) : [],
    [activeAlerts, user]
  );

  const topIncomingAlert = incomingAlertsFromOthers[0] ?? null;
  const topIncomingAlertId = topIncomingAlert?.checkInId ?? '';
  const topIncomingMemberName = topIncomingAlert?.memberName ?? '';
  const topIncomingDeviceName = topIncomingAlert?.deviceName ?? '';
  const topIncomingMessage = topIncomingAlert?.message ?? '';
  const topIncomingLat = topIncomingAlert?.lat ?? 0;
  const topIncomingLng = topIncomingAlert?.lng ?? 0;

  // Continuous alert sound & urgent tab title fallback for receiving members
  useEffect(() => {
    const defaultTitle = 'Segurança Familiar — Localização Segura em Família';
    if (topIncomingAlertId) {
      startContinuousDistressSound();
      startNativeDistressAlarm({
        checkInId: topIncomingAlertId,
        memberName: topIncomingMemberName,
        deviceName: topIncomingDeviceName,
        message: topIncomingMessage,
        lat: topIncomingLat,
        lng: topIncomingLng,
      });
      let urgentPhase = true;
      const updateTitle = () => {
        document.title = urgentPhase
          ? `SOCORRO! ${topIncomingMemberName} — Segurança Familiar`
          : defaultTitle;
        urgentPhase = !urgentPhase;
      };
      updateTitle();
      const titleTimer = window.setInterval(updateTitle, 1200);
      return () => {
        window.clearInterval(titleTimer);
        document.title = defaultTitle;
        stopContinuousDistressSound();
      };
    }

    document.title = defaultTitle;
    stopContinuousDistressSound();
    stopNativeDistressAlarm();
    void clearDistressNotification();
    return () => {
      stopContinuousDistressSound();
    };
  }, [
    topIncomingAlertId,
    topIncomingMemberName,
    topIncomingDeviceName,
    topIncomingMessage,
    topIncomingLat,
    topIncomingLng,
  ]);

  const alertDeviceIds = useMemo(
    () => new Set(activeAlerts.map((a) => a.deviceId)),
    [activeAlerts]
  );

  const recipientCount = useMemo(
    () => devices.filter((d) => d.deviceId !== myDevice?.deviceId).length,
    [devices, myDevice?.deviceId]
  );

  const pendingLocationRequestForMe = useMemo(() => {
    if (!user || sharingEnabled) return null;
    const now = Date.now();
    const myId = myDevice?.deviceId || user.uid;
    return (
      checkIns.find((item) => {
        if (item.type !== 'location_request') return false;
        if (item.authorUid === user.uid || item.acknowledgedAt) return false;
        if (item.targetDeviceId && item.targetDeviceId !== myId) return false;
        const ms = item.createdAt?.toMillis?.();
        return !ms || now - ms < CHECKIN_NOTIFY_WINDOW_MS;
      }) ?? null
    );
  }, [checkIns, user, myDevice?.deviceId, sharingEnabled]);

  useEffect(() => {
    circleRef.current = circle;
    myDeviceRef.current = myDevice;
    devicesRef.current = devices;
    safeZonesRef.current = safeZones;
    extraMemberUidsRef.current = circleMemberExtraUids;
    userRef.current = user;
    sharingEnabledRef.current = sharingEnabled;
  });

  // Handle Service Worker notification clicks / push wakes / URL params once circle AND myDevice are ready
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const notifAction = params.get('notifAction');
    if (notifAction) {
      const latVal = Number(params.get('lat'));
      const lngVal = Number(params.get('lng'));
      pendingNotifActionRef.current = {
        action: notifAction,
        data: {
          checkInId: params.get('checkInId') || undefined,
          deviceId: params.get('deviceId') || undefined,
          lat: Number.isFinite(latVal) ? latVal : undefined,
          lng: Number.isFinite(lngVal) ? lngVal : undefined,
        },
      };
      window.history.replaceState({}, '', window.location.pathname);
    }
  }, []);

  useEffect(() => {
    const applyNotificationAction = (
      action: string,
      data?: {
        checkInId?: string;
        deviceId?: string;
        lat?: number;
        lng?: number;
      }
    ) => {
      if (action === 'share-location') {
        void respondToLocationRequest(
          data?.checkInId,
          myDeviceRef.current?.deviceId || userRef.current?.uid,
          true
        );
        return;
      }

      if (data && typeof data.lat === 'number' && typeof data.lng === 'number') {
        setFocusTarget({ lat: data.lat, lng: data.lng });
      }
      if (data?.deviceId) {
        setSelectedDeviceId(data.deviceId);
      }
      setMapOpened(true);
      setMobileDrawerOpen(false);

      if (
        action === 'acknowledge' &&
        data?.checkInId &&
        userRef.current &&
        circleRef.current
      ) {
        const responderName =
          myDeviceRef.current?.displayName ||
          userRef.current.displayName ||
          'Familiar';
        void acknowledgeDistressAlert({
          circleId: circleRef.current.circleId,
          checkInId: data.checkInId,
          user: userRef.current,
          memberName: responderName,
        })
          .then(() => {
            stopContinuousDistressSound();
            void clearDistressNotification();
          })
          .catch(() => {});
      }
    };

    const handleSwMessage = (event: MessageEvent) => {
      const payload = event.data as
        | {
            type?: string;
            action?: string;
            kind?: string;
            data?: {
              checkInId?: string;
              deviceId?: string;
              lat?: number;
              lng?: number;
            };
          }
        | undefined;
      if (payload?.type === 'SEGURANCA_NOTIFICATION_ACTION') {
        applyNotificationAction(payload.action || 'open-map', payload.data);
      } else if (payload?.type === 'SEGURANCA_PUSH_WAKE') {
        if (payload.kind === 'attention') {
          startContinuousDistressSound();
          startNativeDistressAlarm({
            checkInId: payload.data?.checkInId,
            memberName: 'Familiar',
            deviceName: 'Celular',
            message: 'Pedido de socorro recebido.',
            lat: payload.data?.lat,
            lng: payload.data?.lng,
          });
        } else if (
          payload.kind === 'location_request' &&
          sharingEnabledRef.current
        ) {
          void respondToLocationRequest(
            payload.data?.checkInId,
            myDeviceRef.current?.deviceId || userRef.current?.uid,
            false
          );
        }
      }
    };

    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('message', handleSwMessage);
    }

    if (pendingNotifActionRef.current && circle?.circleId && myDevice?.deviceId) {
      const queued = pendingNotifActionRef.current;
      pendingNotifActionRef.current = null;
      applyNotificationAction(queued.action, queued.data);
    }

    return () => {
      if ('serviceWorker' in navigator) {
        navigator.serviceWorker.removeEventListener('message', handleSwMessage);
      }
    };
  }, [circle?.circleId, myDevice?.deviceId]);

  // Sync local sharing state from Firestore device document on load
  useEffect(() => {
    if (myDevice) {
      setSharingEnabled(myDevice.sharingEnabled);
    }
  }, [myDevice?.deviceId, myDevice?.sharingEnabled]);

  const dispatchCircleSmsFallback = useCallback(
    (params: {
      kind: 'attention' | 'checkin' | 'zone_entry' | 'zone_exit';
      senderName: string;
      message: string;
      lat: number;
      lng: number;
    }): {
      attempted: boolean;
      sentCount: number;
      missingPhones: boolean;
      permissionDenied: boolean;
      error?: string;
    } => {
      if (!isRunningInsideNativeAndroidApk()) {
        return {
          attempted: false,
          sentCount: 0,
          missingPhones: false,
          permissionDenied: false,
        };
      }
      const activeDev = myDeviceRef.current;
      const activeUsr = userRef.current;
      const activeDevs = devicesRef.current;
      const myId = activeDev?.deviceId || activeUsr?.uid;
      const myPhone = sanitizePhoneNumber(activeDev?.phoneNumber ?? '');
      const targetPhones = Array.from(
        new Set(
          activeDevs
            .filter((d) => !d.isSimulated && d.deviceId !== myId)
            .map((d) => sanitizePhoneNumber(d.phoneNumber ?? ''))
            .filter((p) => Boolean(p) && p !== myPhone)
        )
      );
      if (targetPhones.length === 0) {
        return {
          attempted: false,
          sentCount: 0,
          missingPhones: true,
          permissionDenied: false,
        };
      }
      if (!hasNativeSmsPermission()) {
        requestNativeSmsPermission();
        return {
          attempted: false,
          sentCount: 0,
          missingPhones: false,
          permissionDenied: true,
        };
      }
      const mapUrl = buildGoogleMapsLocationUrl(params.lat, params.lng);
      const smsBody =
        params.kind === 'attention'
          ? `[SF-SOCORRO] ${params.senderName}: ${params.message} Posição: ${mapUrl}`
          : params.kind === 'zone_entry' || params.kind === 'zone_exit'
            ? `[SF-ZONA] ${params.senderName}: ${params.message} Local: ${mapUrl}`
            : `[SF-CHECKIN] ${params.senderName}: ${params.message} Local: ${mapUrl}`;
      const res = sendNativeCircleSms({
        phones: targetPhones,
        message: smsBody,
      });
      return {
        attempted: true,
        sentCount: res.sentCount,
        missingPhones: false,
        permissionDenied: false,
        error: res.ok ? undefined : res.error,
      };
    },
    []
  );

  const evaluateWebSafeZones = useCallback(
    (params: {
      coords: LatLngLiteral;
      accuracy: number;
      circle: FamilyCircle;
      device: FamilyDevice;
      user: User;
      zones: SafeZone[];
    }): {
      inSafeZone: boolean;
      zoneNames: string[];
      enteredZones: SafeZone[];
      exitedZones: SafeZone[];
    } => {
      const { coords, accuracy, circle: activeCircle, device: activeDevice, user: activeUser, zones } = params;
      if (zones.length === 0 && activeCircle.safeZoneIds.length > 0) {
        // SafeZones are still loading from Firestore; avoid premature seeding or exit
        return {
          inSafeZone: inSafeZoneEconomyRef.current,
          zoneNames: [],
          enteredZones: [],
          exitedZones: [],
        };
      }

      const seedKey = `${activeCircle.circleId}_${activeDevice.deviceId}`;
      const storageKey = `sf_zone_state_${seedKey}`;
      let isInitialSeed = false;

      if (zoneSeededKeyRef.current !== seedKey) {
        const persisted = loadPersistedZoneIds(storageKey);
        if (persisted !== null) {
          lastZoneIdsRef.current = persisted;
        } else {
          lastZoneIdsRef.current = [];
          isInitialSeed = true;
        }
        zoneSeededKeyRef.current = seedKey;
      }

      const evalResult = computeNextSafeZoneState({
        position: coords,
        accuracy,
        zones,
        previousZoneIds: lastZoneIdsRef.current,
      });

      lastZoneIdsRef.current = evalResult.nextZoneIds;
      savePersistedZoneIds(storageKey, evalResult.nextZoneIds);

      const zoneNames = evalResult.activeZones.map((z) => z.name);
      const inSafeZone = evalResult.activeZones.length > 0;
      setWebZoneEconomy({ inSafeZone, zoneNames });

      if (
        !isInitialSeed &&
        !isResponsavelRole(activeDevice.roleLabel) &&
        (evalResult.enteredZones.length > 0 || evalResult.exitedZones.length > 0)
      ) {
        for (const zone of evalResult.enteredZones) {
          const message = `Entrou na zona segura: ${zone.name}`;
          void createFamilyCheckIn({
            user: activeUser,
            circle: activeCircle,
            device: { ...activeDevice, ...coords },
            type: 'zone_entry',
            message,
            extraMemberUids: extraMemberUidsRef.current,
          });
          dispatchCircleSmsFallback({
            kind: 'zone_entry',
            senderName: activeDevice.displayName,
            message,
            lat: coords.lat,
            lng: coords.lng,
          });
        }
        for (const zone of evalResult.exitedZones) {
          const message = `Saiu da zona segura: ${zone.name}`;
          void createFamilyCheckIn({
            user: activeUser,
            circle: activeCircle,
            device: { ...activeDevice, ...coords },
            type: 'zone_exit',
            message,
            extraMemberUids: extraMemberUidsRef.current,
          });
          dispatchCircleSmsFallback({
            kind: 'zone_exit',
            senderName: activeDevice.displayName,
            message,
            lat: coords.lat,
            lng: coords.lng,
          });
        }
      }

      return {
        inSafeZone,
        zoneNames,
        enteredZones: isInitialSeed ? [] : evalResult.enteredZones,
        exitedZones: isInitialSeed ? [] : evalResult.exitedZones,
      };
    },
    [dispatchCircleSmsFallback]
  );

  // Immediately evaluate Safe Zone GPS economy when zones load or change (Web/PWA)
  useEffect(() => {
    if (nativeHandlesSafeZones || !sharingEnabled || leavingCircle || !circle || !myDevice) {
      if (!sharingEnabled || !circle || leavingCircle) {
        setWebZoneEconomy({ inSafeZone: false, zoneNames: [] });
      }
      return;
    }
    const coords =
      latestWatchFixRef.current?.coords ??
      currentCoords ??
      (Number.isFinite(myDevice.lat) && Number.isFinite(myDevice.lng)
        ? { lat: myDevice.lat, lng: myDevice.lng }
        : null);
    if (!coords) return;
    evaluateWebSafeZones({
      coords,
      accuracy: latestWatchFixRef.current?.accuracy ?? myDevice.accuracy ?? 20,
      circle,
      device: myDevice,
      user: user!,
      zones: safeZones,
    });
  }, [
    nativeHandlesSafeZones,
    sharingEnabled,
    leavingCircle,
    circle?.circleId,
    circle?.safeZoneIds.length,
    myDevice?.deviceId,
    myDevice?.roleLabel,
    safeZones,
    evaluateWebSafeZones,
  ]);

  const pushGeoPosition = useCallback(
    async (
      coords: LatLngLiteral,
      accuracy: number,
      speedKmh: number,
      sourceLabel: string,
      force = false
    ): Promise<boolean> => {
      setGpsError(null);
      setCurrentCoords(coords);

      const activeCircle = circleRef.current;
      const activeDevice = myDeviceRef.current;
      const activeUser = userRef.current;
      const activeZones = safeZonesRef.current;

      if (!activeCircle || !activeDevice || !activeUser) return false;

      if (nativeHandlesSafeZones) {
        reportNativeLocationFix(coords.lat, coords.lng, accuracy);
        const now = Date.now();
        const prev = lastPushRef.current;
        const movedMeters = prev
          ? calculateDistanceMeters(prev, coords)
          : Infinity;
        if (!force && inSafeZoneEconomyRef.current) {
          return false;
        }
        if (!force && prev && now - prev.at < 55_000) {
          if (now - prev.at < 5000 || movedMeters < 10) {
            return false;
          }
        }
      } else {
        const zoneEval = evaluateWebSafeZones({
          coords,
          accuracy,
          circle: activeCircle,
          device: activeDevice,
          user: activeUser,
          zones: activeZones,
        });
        const transitioned =
          zoneEval.enteredZones.length > 0 || zoneEval.exitedZones.length > 0;

        if (!force && !transitioned && zoneEval.inSafeZone) {
          // GPS economy mode inside safe zone: skip periodic telemetry uploads
          return false;
        }

        const now = Date.now();
        const prev = lastPushRef.current;
        const movedMeters = prev
          ? calculateDistanceMeters(prev, coords)
          : Infinity;

        if (!force && !transitioned && prev && now - prev.at < 55_000) {
          if (now - prev.at < 5000 || movedMeters < 10) {
            return false;
          }
        }

        const effectiveLabel = zoneEval.inSafeZone
          ? `Na zona segura (${zoneEval.zoneNames.join(', ')}) · GPS em economia`
          : sourceLabel;
        const effectiveSpeed = zoneEval.inSafeZone ? 0 : speedKmh;

        let batteryLevel = activeDevice.batteryLevel;
        let isCharging = activeDevice.isCharging;
        try {
          const navWithBattery = navigator as Navigator & {
            getBattery?: () => Promise<{ level: number; charging: boolean }>;
          };
          if (navWithBattery.getBattery) {
            const bat = await navWithBattery.getBattery();
            batteryLevel = Math.round(bat.level * 100);
            isCharging = bat.charging;
          }
        } catch {
          // Ignore battery API restrictions
        }

        await updateDeviceTelemetry({
          circleId: activeCircle.circleId,
          deviceId: activeDevice.deviceId,
          lat: coords.lat,
          lng: coords.lng,
          accuracy,
          batteryLevel,
          isCharging,
          speedKmh: effectiveSpeed,
          movementState: effectiveSpeed >= 3 ? 'moving' : 'stationary',
          addressLabel: effectiveLabel,
          sharingEnabled: true,
        });
        lastPushRef.current = { at: Date.now(), ...coords };
        return true;
      }

      let batteryLevel = activeDevice.batteryLevel;
      let isCharging = activeDevice.isCharging;
      try {
        const navWithBattery = navigator as Navigator & {
          getBattery?: () => Promise<{ level: number; charging: boolean }>;
        };
        if (navWithBattery.getBattery) {
          const bat = await navWithBattery.getBattery();
          batteryLevel = Math.round(bat.level * 100);
          isCharging = bat.charging;
        }
      } catch {
        // Ignore battery API restrictions
      }

      await updateDeviceTelemetry({
        circleId: activeCircle.circleId,
        deviceId: activeDevice.deviceId,
        lat: coords.lat,
        lng: coords.lng,
        accuracy,
        batteryLevel,
        isCharging,
        speedKmh,
        movementState: speedKmh >= 3 ? 'moving' : 'stationary',
        addressLabel: sourceLabel,
        sharingEnabled: true,
      });
      lastPushRef.current = { at: Date.now(), ...coords };
      return true;
    },
    [evaluateWebSafeZones, nativeHandlesSafeZones]
  );

  const showLocationReqNotice = useCallback((text: string) => {
    setLocationReqBanner(text);
    if (locationReqTimerRef.current !== null) {
      window.clearTimeout(locationReqTimerRef.current);
    }
    locationReqTimerRef.current = window.setTimeout(() => {
      setLocationReqBanner(null);
      locationReqTimerRef.current = null;
    }, 6500);
  }, []);

  const acquireSharedGeoFix = useCallback(
    async (fresh = true): Promise<GeoFixResult | null> => {
      if (geoFixInFlightRef.current) {
        return geoFixInFlightRef.current;
      }
      const promise = getBestCurrentPosition({ fresh }).finally(() => {
        geoFixInFlightRef.current = null;
      });
      geoFixInFlightRef.current = promise;
      return promise;
    },
    []
  );

  const respondToLocationRequest = useCallback(
    async (
      checkInId?: string,
      targetDeviceId?: string,
      forceEnableSharing = false
    ) => {
      if (checkInId) {
        respondedLocationReqIdsRef.current.add(checkInId);
      }
      const activeUser = userRef.current;
      const activeCircle = circleRef.current;
      const activeDevice = myDeviceRef.current;
      if (!activeUser || !activeCircle || !activeDevice) return;

      if (forceEnableSharing && !sharingEnabledRef.current) {
        setSharingEnabled(true);
        sharingEnabledRef.current = true;
        void recordLocationConsent(activeUser.uid).catch(() => {});
      }
      if (!sharingEnabledRef.current && !forceEnableSharing) return;

      const freshFix = await acquireSharedGeoFix(true);
      const cachedWatch =
        latestWatchFixRef.current &&
        Date.now() - latestWatchFixRef.current.at < 90_000
          ? latestWatchFixRef.current
          : null;
      const fix = freshFix ?? cachedWatch;

      if (fix) {
        await pushGeoPosition(
          fix.coords,
          fix.accuracy,
          fix.speedKmh,
          'Atualizado após solicitação da família',
          true
        );
      } else if (forceEnableSharing) {
        await updateDeviceTelemetry({
          circleId: activeCircle.circleId,
          deviceId: activeDevice.deviceId,
          lat: activeDevice.lat,
          lng: activeDevice.lng,
          accuracy: activeDevice.accuracy,
          batteryLevel: activeDevice.batteryLevel,
          isCharging: activeDevice.isCharging,
          speedKmh: 0,
          movementState: 'stationary',
          addressLabel: 'Compartilhamento reativado (aguardando GPS)',
          sharingEnabled: true,
        });
      }
      if (
        checkInId &&
        targetDeviceId &&
        targetDeviceId === activeDevice.deviceId
      ) {
        const responderName =
          activeDevice.displayName || activeUser.displayName || 'Familiar';
        await acknowledgeDistressAlert({
          circleId: activeCircle.circleId,
          checkInId,
          user: activeUser,
          memberName: responderName,
        }).catch(() => {});
      }
      if (forceEnableSharing) {
        showLocationReqNotice(
          fix
            ? 'Sua posição atual foi enviada para a família.'
            : 'Compartilhamento reativado — aguardando sinal de GPS.'
        );
      }
    },
    [acquireSharedGeoFix, pushGeoPosition, showLocationReqNotice]
  );

  // Multi-source Geolocation watcher + 1-minute heartbeat (auto-disabled inside Safe Zones!)
  const hasMyDevice = Boolean(myDevice);
  useEffect(() => {
    if (!sharingEnabled || leavingCircle || !hasMyDevice) {
      return;
    }
    if (inSafeZoneEconomy) {
      // Inside a Safe Zone: high-accuracy GPS hardware is OFF.
      // On Native APK v8+, GeofencingClient + low-power native service detects exit automatically.
      // On Browser/PWA, run only a lightweight network-only coarse check every 45s.
      if (nativeHandlesSafeZones || !('geolocation' in navigator)) {
        return;
      }

      let cancelled = false;
      const checkCoarseExit = () => {
        if (cancelled) return;
        navigator.geolocation.getCurrentPosition(
          (pos) => {
            if (cancelled) return;
            const coords = {
              lat: pos.coords.latitude,
              lng: pos.coords.longitude,
            };
            const accuracy = pos.coords.accuracy ?? 120;
            const activeZones = safeZonesRef.current;
            const activeIds = lastZoneIdsRef.current;
            const stillNearAnyTrackedZone = activeZones.some((z) => {
              if (!activeIds.includes(z.zoneId)) return false;
              const dist = calculateDistanceMeters(coords, {
                lat: z.lat,
                lng: z.lng,
              });
              return dist <= getSafeZoneExitRadiusMeters(z.radiusMeters);
            });
            if (stillNearAnyTrackedZone || activeIds.length === 0) {
              return;
            }
            const minZoneRadius = activeZones
              .filter((z) => activeIds.includes(z.zoneId))
              .reduce((min, z) => Math.min(min, z.radiusMeters), 250);
            const accLimit = Math.max(150, minZoneRadius * 0.85);
            if (accuracy > accLimit) {
              // Coarse tower fix jumped outside; confirm once with fresh GPS before exiting economy
              void acquireSharedGeoFix(true).then((confirmed) => {
                if (cancelled || !confirmed) return;
                void pushGeoPosition(
                  confirmed.coords,
                  confirmed.accuracy,
                  confirmed.speedKmh,
                  'GPS reativado ao sair da zona segura',
                  false
                );
              });
            } else {
              void pushGeoPosition(
                coords,
                accuracy,
                pos.coords.speed && pos.coords.speed > 0
                  ? Math.round(pos.coords.speed * 3.6)
                  : 0,
                'GPS reativado ao sair da zona segura',
                false
              );
            }
          },
          () => {
            // Ignore transient network geolocation timeouts while in economy mode
          },
          {
            enableHighAccuracy: false,
            maximumAge: 30_000,
            timeout: 10_000,
          }
        );
      };

      const coarseTimer = window.setInterval(checkCoarseExit, 45_000);
      const onWakeCoarse = () => {
        if (document.visibilityState === 'visible') {
          checkCoarseExit();
        }
      };
      document.addEventListener('visibilitychange', onWakeCoarse);
      window.addEventListener('focus', onWakeCoarse);
      window.addEventListener('online', onWakeCoarse);

      return () => {
        cancelled = true;
        window.clearInterval(coarseTimer);
        document.removeEventListener('visibilitychange', onWakeCoarse);
        window.removeEventListener('focus', onWakeCoarse);
        window.removeEventListener('online', onWakeCoarse);
      };
    }

    if (!('geolocation' in navigator)) {
      setGpsError('Geolocalização não suportada neste navegador.');
      return;
    }

    let cancelled = false;

    const pushFromPosition = async (
      pos: GeolocationPosition,
      sourceLabel: string,
      force = false
    ) => {
      if (cancelled) return;
      const speedKmh =
        pos.coords.speed && pos.coords.speed > 0
          ? Math.round(pos.coords.speed * 3.6)
          : 0;
      const coords = {
        lat: pos.coords.latitude,
        lng: pos.coords.longitude,
      };
      const accuracy = pos.coords.accuracy ?? 20;
      latestWatchFixRef.current = {
        coords,
        accuracy,
        speedKmh,
        at: Date.now(),
      };
      await pushGeoPosition(coords, accuracy, speedKmh, sourceLabel, force);
    };

    const syncNow = async (force = false) => {
      if (cancelled) return;
      const prevAt = lastPushRef.current?.at ?? 0;
      if (!force && Date.now() - prevAt < 55_000) return;
      const freshFix = await acquireSharedGeoFix(true);
      if (cancelled) return;
      const recentWatch =
        latestWatchFixRef.current &&
        Date.now() - latestWatchFixRef.current.at < 90_000
          ? latestWatchFixRef.current
          : null;
      const fix = freshFix ?? recentWatch;
      if (fix) {
        const label =
          'source' in fix && fix.source === 'network'
            ? 'Atualização automática (Wi-Fi / Dados móveis)'
            : 'Atualização automática (GPS + Wi-Fi / Dados móveis)';
        await pushGeoPosition(
          fix.coords,
          fix.accuracy,
          fix.speedKmh,
          label,
          true
        );
      }
    };

    // Push immediately on start and check every 20s so updates stay close to every 1 minute
    void syncNow(true);
    const heartbeatTimer = window.setInterval(() => {
      void syncNow(false);
    }, 20_000);

    const onWakeSync = () => {
      const prevAt = lastPushRef.current?.at ?? 0;
      if (document.visibilityState === 'visible') {
        void syncNow(Date.now() - prevAt >= 15_000);
      } else {
        void syncNow(false);
      }
    };
    document.addEventListener('visibilitychange', onWakeSync);
    window.addEventListener('focus', onWakeSync);
    window.addEventListener('pageshow', onWakeSync);
    window.addEventListener('online', onWakeSync);

    const watchId = navigator.geolocation.watchPosition(
      (pos) => {
        void pushFromPosition(
          pos,
          'Localização ativa (GPS / Wi-Fi / Rede móvel)',
          false
        );
      },
      (err) => {
        if (err.code === err.PERMISSION_DENIED) {
          setGpsError(
            'Permissão de localização negada no navegador. Libere o acesso para transmitir sua posição.'
          );
          return;
        }
        navigator.geolocation.getCurrentPosition(
          (fallbackPos) => {
            void pushFromPosition(
              fallbackPos,
              'Localização via Wi-Fi / Rede móvel',
              false
            );
          },
          () => {
            setGpsError(
              'Aguardando sinal de localização (GPS, Wi-Fi ou rede móvel).'
            );
          },
          {
            enableHighAccuracy: false,
            maximumAge: 30000,
            timeout: 8000,
          }
        );
      },
      {
        enableHighAccuracy: true,
        maximumAge: 5000,
        timeout: 15000,
      }
    );

    return () => {
      cancelled = true;
      window.clearInterval(heartbeatTimer);
      document.removeEventListener('visibilitychange', onWakeSync);
      window.removeEventListener('focus', onWakeSync);
      window.removeEventListener('pageshow', onWakeSync);
      window.removeEventListener('online', onWakeSync);
      navigator.geolocation.clearWatch(watchId);
    };
  }, [
    sharingEnabled,
    leavingCircle,
    inSafeZoneEconomy,
    nativeHandlesSafeZones,
    circle?.circleId,
    user?.uid,
    hasMyDevice,
    acquireSharedGeoFix,
    pushGeoPosition,
  ]);

  // Optional Screen Wake Lock to sustain 1-minute updates continuously while open
  useEffect(() => {
    try {
      window.localStorage.setItem(
        'seguranca_familiar_wake_lock',
        keepScreenAwake ? '1' : '0'
      );
    } catch {
      // Ignore storage errors
    }

    if (
      !keepScreenAwake ||
      !sharingEnabled ||
      leavingCircle ||
      !circle?.circleId ||
      !wakeLockSupported
    ) {
      return;
    }

    let sentinel: WakeLockSentinel | null = null;
    let released = false;

    const acquire = async () => {
      if (released || document.visibilityState !== 'visible') return;
      try {
        sentinel = await navigator.wakeLock.request('screen');
      } catch {
        // Ignore OS battery/visibility wake-lock rejections
      }
    };

    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void acquire();
      }
    };

    void acquire();
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      released = true;
      document.removeEventListener('visibilitychange', onVisibility);
      if (sentinel) {
        void sentinel.release().catch(() => {});
      }
    };
  }, [
    keepScreenAwake,
    sharingEnabled,
    leavingCircle,
    circle?.circleId,
    wakeLockSupported,
  ]);

  const handleForceLocationSync = useCallback(async (): Promise<boolean> => {
    if (!sharingEnabled || syncingLocation) return false;
    setSyncingLocation(true);
    try {
      const freshFix = await acquireSharedGeoFix(true);
      const recentWatch =
        latestWatchFixRef.current &&
        Date.now() - latestWatchFixRef.current.at < 90_000
          ? latestWatchFixRef.current
          : null;
      const fix = freshFix ?? recentWatch;
      if (!fix) return false;
      const label =
        'source' in fix && fix.source === 'network'
          ? 'Atualização manual (Wi-Fi / Dados móveis)'
          : 'Atualização manual (GPS + Wi-Fi / Dados móveis)';
      await pushGeoPosition(
        fix.coords,
        fix.accuracy,
        fix.speedKmh,
        label,
        true
      );
      return true;
    } finally {
      setSyncingLocation(false);
    }
  }, [acquireSharedGeoFix, sharingEnabled, syncingLocation, pushGeoPosition]);

  const handleToggleSharing = useCallback(
    async (nextEnabled: boolean) => {
      setSharingEnabled(nextEnabled);
      if (!user || !circle || !myDevice) return;
      if (nextEnabled) {
        await recordLocationConsent(user.uid);
      }
      await updateDeviceTelemetry({
        circleId: circle.circleId,
        deviceId: myDevice.deviceId,
        lat: myDevice.lat,
        lng: myDevice.lng,
        accuracy: myDevice.accuracy,
        batteryLevel: myDevice.batteryLevel,
        isCharging: myDevice.isCharging,
        speedKmh: 0,
        movementState: nextEnabled ? 'stationary' : 'paused',
        addressLabel: nextEnabled
          ? 'Localização em tempo real ativa'
          : 'Compartilhamento pausado',
        sharingEnabled: nextEnabled,
      });
    },
    [user, circle, myDevice]
  );

  const handleGoogleLogin = async () => {
    setLoginError(null);
    setLoginBusy(true);
    try {
      if (isRunningInsideNativeAndroidApk()) {
        const tokens = await startNativeApkGoogleLogin();
        const credential = GoogleAuthProvider.credential(
          tokens.idToken ?? null,
          tokens.accessToken ?? null
        );
        await signInWithCredential(auth, credential);
        return;
      }
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Não foi possível concluir o login Google.';
      setLoginError(msg);
      console.error('Erro no login Google:', err);
    } finally {
      setLoginBusy(false);
    }
  };

  const handleSignOut = async () => {
    setLeavingCircle(true);
    setMapOpened(false);
    await new Promise((r) => setTimeout(r, 60));
    await signOut(auth);
    setLeavingCircle(false);
  };

  const handleLeaveCircle = async () => {
    if (!user || !circle) return;
    setLeavingCircle(true);
    // Allow active Firestore snapshot listeners to unmount cleanly before deleting documents
    await new Promise((r) => setTimeout(r, 60));
    try {
      await leaveFamilyCircle({ user, circle, devices });
      setCircle(null);
      setDevicesMap({});
      setZonesMap({});
      setCheckIns([]);
      setSelectedDeviceId(null);
      setRouteTargetDevice(null);
      setMapOpened(false);
      setActiveTab('devices');
    } finally {
      setLeavingCircle(false);
    }
  };

  const sendStandardCheckInNow = async () => {
    if (quickCheckInBusy) return;
    if (!user || !circle || !effectiveMyDevice) {
      setDistressError('Seu aparelho ainda está conectando ao círculo.');
      return;
    }
    setQuickCheckInBusy(true);
    setDistressError(null);
    const smsRes = dispatchCircleSmsFallback({
      kind: 'checkin',
      senderName: effectiveMyDevice.displayName,
      message: STANDARD_CHECKIN_MESSAGE,
      lat: effectiveMyDevice.lat,
      lng: effectiveMyDevice.lng,
    });
    let firestoreOk = false;
    try {
      await createFamilyCheckIn({
        user,
        circle,
        device: effectiveMyDevice,
        type: 'checkin',
        message: STANDARD_CHECKIN_MESSAGE,
        extraMemberUids: circleMemberExtraUids,
      });
      firestoreOk = true;
      setActiveTab('history');
      setMobileDrawerOpen(true);
    } catch (err) {
      if (smsRes.sentCount === 0) {
        setDistressError(
          err instanceof Error
            ? err.message
            : 'Não foi possível enviar o check-in agora.'
        );
      }
    } finally {
      setQuickCheckInBusy(false);
    }

    if (firestoreOk || smsRes.sentCount > 0) {
      let bannerText: string;
      if (smsRes.sentCount > 0 && firestoreOk) {
        bannerText = `Check-in enviado no app e por SMS para ${smsRes.sentCount} ${
          smsRes.sentCount === 1 ? 'familiar' : 'familiares'
        }.`;
      } else if (smsRes.sentCount > 0) {
        bannerText = `Check-in enviado por SMS para ${smsRes.sentCount} ${
          smsRes.sentCount === 1 ? 'familiar' : 'familiares'
        } (sem internet para sincronizar no app).`;
      } else if (smsRes.permissionDenied) {
        bannerText =
          'Check-in enviado no app. Libere a permissão de SMS que apareceu na tela para enviar automaticamente por SMS.';
      } else if (smsRes.missingPhones && isRunningInsideNativeAndroidApk()) {
        bannerText =
          'Check-in enviado no app. Cadastre os celulares dos familiares na aba Conta para enviar também por SMS.';
      } else if (recipientCount > 0) {
        bannerText = `Check-in enviado para ${recipientCount} ${
          recipientCount === 1 ? 'outro celular' : 'outros celulares'
        } do círculo.`;
      } else {
        bannerText = 'Check-in enviado para o círculo familiar.';
      }
      setDistressSentBanner(bannerText);
      window.setTimeout(() => {
        setDistressSentBanner(null);
      }, 5500);
    }
  };

  const handleQuickHeaderAction = async () => {
    if (!sharingEnabled) {
      await handleToggleSharing(true);
      return;
    }
    await sendStandardCheckInNow();
  };

  const handleRequestNotifications = async () => {
    const next = await requestNotificationPermission();
    setNotifPermission(next);
    if (next === 'granted') {
      setNotifPromptDismissed(true);
      setNotifGuideFeedback(null);
      setNotifGuideOpen(false);
    } else if (next === 'denied') {
      setNotifGuideFeedback(
        'As notificações continuam bloqueadas — siga os passos acima para liberar no celular.'
      );
    }
  };

  const handleAcknowledgeAllActive = async () => {
    if (!user || !circle || activeAlerts.length === 0 || acknowledging) return;
    setAcknowledging(true);
    try {
      const responderName =
        effectiveMyDevice?.displayName || user.displayName || 'Familiar';
      await Promise.all(
        activeAlerts.map((alert) =>
          acknowledgeDistressAlert({
            circleId: circle.circleId,
            checkInId: alert.checkInId,
            user,
            memberName: responderName,
          })
        )
      );
      stopContinuousDistressSound();
      stopNativeDistressAlarm();
      void clearDistressNotification();
    } catch (err) {
      setDistressError(
        err instanceof Error
          ? err.message
          : 'Não foi possível confirmar o alerta.'
      );
    } finally {
      setAcknowledging(false);
    }
  };

  const handleTriggerDistressNow = async (customMessage?: string) => {
    if (distressSending) return;
    if (!user || !circle || !effectiveMyDevice) {
      setDistressError('Seu aparelho ainda não está conectado ao círculo.');
      return;
    }
    setDistressError(null);
    setDistressSending(true);
    try {
      const hasFallbackCoords = Boolean(
        currentCoords ||
          latestWatchFixRef.current ||
          effectiveMyDevice.lat ||
          effectiveMyDevice.lng
      );
      const fixPromise = acquireSharedGeoFix(true);
      const fix = await Promise.race([
        fixPromise,
        new Promise<null>((resolve) =>
          window.setTimeout(
            () => resolve(null),
            hasFallbackCoords ? 2200 : 3500
          )
        ),
      ]);

      const recentWatch =
        latestWatchFixRef.current &&
        Date.now() - latestWatchFixRef.current.at < 120_000
          ? latestWatchFixRef.current
          : null;

      const coords = fix?.coords ??
        recentWatch?.coords ??
        currentCoords ?? {
          lat: effectiveMyDevice.lat,
          lng: effectiveMyDevice.lng,
        };
      if (fix) {
        setCurrentCoords(fix.coords);
      }

      const updatedDevice: FamilyDevice = {
        ...effectiveMyDevice,
        lat: coords.lat,
        lng: coords.lng,
        accuracy:
          fix?.accuracy ?? recentWatch?.accuracy ?? effectiveMyDevice.accuracy,
        sharingEnabled: true,
      };

      if (myDevice) {
        void updateDeviceTelemetry({
          circleId: circle.circleId,
          deviceId: myDevice.deviceId,
          lat: coords.lat,
          lng: coords.lng,
          accuracy:
            fix?.accuracy ??
            recentWatch?.accuracy ??
            (myDevice.accuracy || 20),
          batteryLevel: myDevice.batteryLevel,
          isCharging: myDevice.isCharging,
          speedKmh: fix?.speedKmh ?? recentWatch?.speedKmh ?? 0,
          movementState: 'stationary',
          addressLabel: 'Pedido de socorro enviado (GPS / Wi-Fi / Rede móvel)',
          sharingEnabled: true,
        }).catch(() => {});
      }
      setSharingEnabled(true);

      const cleanCustom = customMessage?.trim();
      const distressMessage = cleanCustom
        ? `PEDIDO DE SOCORRO: ${cleanCustom}`
        : 'PEDIDO DE SOCORRO: Preciso de ajuda na minha localização atual.';

      const smsRes = dispatchCircleSmsFallback({
        kind: 'attention',
        senderName: updatedDevice.displayName,
        message: cleanCustom || 'Preciso de ajuda na minha localização atual.',
        lat: coords.lat,
        lng: coords.lng,
      });

      let firestoreOk = false;
      try {
        await createFamilyCheckIn({
          user,
          circle,
          device: updatedDevice,
          type: 'attention',
          message: distressMessage,
          extraMemberUids: circleMemberExtraUids,
        });
        firestoreOk = true;
      } catch (fsErr) {
        if (smsRes.sentCount === 0) {
          throw fsErr;
        }
      }

      let bannerText: string;
      if (smsRes.sentCount > 0 && firestoreOk) {
        bannerText = `Pedido de socorro acionado no app e por SMS urgente para ${smsRes.sentCount} ${
          smsRes.sentCount === 1 ? 'familiar' : 'familiares'
        }.`;
      } else if (smsRes.sentCount > 0) {
        bannerText = `Pedido de socorro enviado por SMS urgente para ${smsRes.sentCount} ${
          smsRes.sentCount === 1 ? 'familiar' : 'familiares'
        } (sem internet para sincronizar no app).`;
      } else if (smsRes.permissionDenied) {
        bannerText =
          'Pedido de socorro enviado no app. Libere a permissão de SMS para acionar os celulares mesmo com o app fechado.';
      } else if (smsRes.missingPhones && isRunningInsideNativeAndroidApk()) {
        bannerText =
          'Pedido de socorro acionado no app. Cadastre os celulares na aba Conta para disparar SMS de emergência automático.';
      } else if (recipientCount > 0) {
        bannerText = `Pedido de socorro acionado para ${recipientCount} ${
          recipientCount === 1 ? 'outro celular' : 'outros celulares'
        } do círculo.`;
      } else {
        bannerText =
          'Pedido de socorro acionado no círculo familiar com sua localização atual.';
      }
      setDistressSentBanner(bannerText);
      setTimeout(() => {
        setDistressSentBanner(null);
      }, 6500);
    } catch (err) {
      setDistressError(
        err instanceof Error
          ? err.message
          : 'Não foi possível enviar o pedido de socorro.'
      );
    } finally {
      setDistressSending(false);
    }
  };

  const handleRequestLocationNow = async (targetDevice?: FamilyDevice) => {
    if (!user || !circle || !effectiveMyDevice || requestingLocTargetId) return;
    const targetKey = targetDevice ? targetDevice.deviceId : '__all__';
    setRequestingLocTargetId(targetKey);
    try {
      await createFamilyCheckIn({
        user,
        circle,
        device: effectiveMyDevice,
        type: 'location_request',
        targetDeviceId: targetDevice?.deviceId,
        message: targetDevice
          ? `Solicitou a posição atual de ${targetDevice.displayName}`
          : 'Solicitou a posição atual de todos do círculo',
        extraMemberUids: circleMemberExtraUids,
      });
      showLocationReqNotice(
        targetDevice
          ? `Alerta enviado para ${targetDevice.displayName}. Se o celular estiver ativo ou ao tocar na notificação, o mapa atualizará na hora.`
          : 'Alerta de posição enviado para todos os celulares da família.'
      );
    } catch (err) {
      setDistressError(
        err instanceof Error
          ? err.message
          : 'Não foi possível enviar a solicitação de posição.'
      );
    } finally {
      setRequestingLocTargetId(null);
    }
  };

  const quotaBanner = quotaExceeded ? (
    <div className="bg-amber-50 dark:bg-amber-950/80 border-b border-amber-200 dark:border-amber-900 text-amber-900 dark:text-amber-100 px-4 py-2.5 text-xs md:text-sm text-center sticky top-0 z-50 shadow-sm">
      <span>
        Google Maps Platform quota reached. If you are the app owner, visit{' '}
        <a
          href="https://developers.google.com/maps/ai/ai-studio?utm_campaign=gmp_mcp_codeassist_v1_aistudio#quota_exceeded_errors"
          target="_blank"
          rel="noopener noreferrer"
          className="underline font-semibold text-amber-950 dark:text-amber-50 hover:text-amber-800 dark:hover:text-amber-200"
        >
          maps developer site
        </a>{' '}
        for instructions to update your account.
      </span>
    </div>
  ) : null;

  if (!authReady || !user || !circle) {
    return (
      <>
        {quotaBanner}
        <AuthOnboarding
          user={user}
          authLoading={!authReady}
          loginBusy={loginBusy}
          loginError={loginError}
          onGoogleLogin={handleGoogleLogin}
          onSignOut={handleSignOut}
          onCircleReady={() => {
            // Firestore snapshot automatically activates workspace
          }}
          currentCoords={currentCoords}
        />
        <OfflineIndicator />
      </>
    );
  }

  return (
      <div className="fixed inset-0 flex flex-col bg-slate-50 dark:bg-slate-950 overflow-hidden">
        {quotaBanner}

        <header className="h-14 sm:h-16 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 px-3 sm:px-6 flex items-center justify-between gap-4 sm:gap-8 shrink-0 z-30">
          <div className="flex items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={() => setMobileDrawerOpen((v) => !v)}
              aria-label="Abrir painel lateral"
              className="hidden md:inline-flex lg:hidden p-2 -ml-2 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg"
            >
              {mobileDrawerOpen ? (
                <X className="w-5 h-5" />
              ) : (
                <Menu className="w-5 h-5" />
              )}
            </button>
            <span className="text-base sm:text-lg font-bold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap shrink-0">
              Segurança Familiar
            </span>
          </div>

          <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600 dark:text-slate-300">
            <button
              type="button"
              onClick={() => {
                setActiveTab('devices');
                setMobileDrawerOpen((v) => (activeTab === 'devices' ? !v : true));
              }}
              className={`py-1 transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'devices'
                  ? 'text-blue-700 dark:text-blue-400 underline underline-offset-8 decoration-2'
                  : 'hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              Aparelhos
            </button>
            <button
              type="button"
              onClick={() => {
                setActiveTab('zones');
                setMobileDrawerOpen(true);
              }}
              className={`py-1 transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'zones'
                  ? 'text-blue-700 dark:text-blue-400 underline underline-offset-8 decoration-2'
                  : 'hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              Zonas Seguras
            </button>
            <button
              type="button"
              onClick={() => {
                setActiveTab('history');
                setMobileDrawerOpen(true);
              }}
              className={`py-1 transition-colors whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 ${
                activeTab === 'history'
                  ? 'text-blue-700 dark:text-blue-400 underline underline-offset-8 decoration-2'
                  : 'hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              <span>Histórico</span>
              {unreadHistoryCount > 0 && (
                <span
                  aria-label="Novas mensagens de check-in"
                  className="w-2 h-2 rounded-full bg-blue-600"
                />
              )}
            </button>
            <button
              type="button"
              onClick={() => {
                setActiveTab('privacy');
                setMobileDrawerOpen(true);
              }}
              className={`py-1 transition-colors whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 ${
                activeTab === 'privacy'
                  ? 'text-blue-700 dark:text-blue-400 underline underline-offset-8 decoration-2'
                  : 'hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              <span>Conta</span>
              {notifPermission !== 'granted' && (
                <span
                  aria-label="Notificações não ativadas"
                  className="w-2 h-2 rounded-full bg-amber-500"
                />
              )}
            </button>
          </nav>

          <div className="shrink-0">
            <button
              type="button"
              disabled={quickCheckInBusy}
              onClick={() => void handleQuickHeaderAction()}
              className="px-4 py-2 text-xs sm:text-sm font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              {!sharingEnabled
                ? 'Ativar GPS'
                : quickCheckInBusy
                  ? 'Enviando...'
                  : 'Fazer Check-in'}
            </button>
          </div>
        </header>

        {incomingAlertsFromOthers.length > 0 && (() => {
          const topAlert = incomingAlertsFromOthers[0];
          const targetDev = devicesMap[topAlert.deviceId] ?? null;
          return (
            <div
              role="alert"
              className="bg-red-700 text-white px-4 sm:px-6 py-3 border-b border-red-800 shrink-0 z-20"
            >
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-start gap-2.5 min-w-0 flex-1">
                  <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" />
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex items-center flex-wrap gap-x-2 text-xs sm:text-sm font-bold">
                      <span>
                        Pedido de Socorro · {topAlert.memberName} (
                        {topAlert.deviceName})
                      </span>
                      <span className="font-mono font-normal text-red-100 text-xs tabular-nums">
                        {formatRelativeTime(topAlert.createdAt?.toDate?.())}
                      </span>
                    </div>
                    <p className="text-xs sm:text-sm text-red-50 leading-snug">
                      {topAlert.message}{' '}
                      <span className="font-mono text-[11px] text-red-200 tabular-nums">
                        ({formatCoords(topAlert.lat, topAlert.lng)})
                      </span>
                    </p>
                    {notifPermission !== 'granted' && (
                      <p className="text-[11px] text-red-100/95">
                        Notificações do celular desativadas — mantendo aviso e sirene na tela.{' '}
                        <button
                          type="button"
                          onClick={() => {
                            if (notifPermission === 'default') {
                              void handleRequestNotifications();
                            } else {
                              setNotifGuideFeedback(null);
                              setNotifGuideOpen(true);
                            }
                          }}
                          className="underline font-semibold text-white hover:text-red-50"
                        >
                          {notifPermission === 'default'
                            ? 'Ativar avisos'
                            : 'Liberar avisos'}
                        </button>
                      </p>
                    )}
                  </div>
                </div>

                <div className="flex items-center flex-wrap gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      setFocusTarget({ lat: topAlert.lat, lng: topAlert.lng });
                      setSelectedDeviceId(topAlert.deviceId);
                      setMapOpened(true);
                      setMobileDrawerOpen(false);
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-white text-red-800 hover:bg-red-50 rounded-lg transition-colors whitespace-nowrap"
                  >
                    <MapPin className="w-3.5 h-3.5" />
                    Ver no mapa
                  </button>
                  {targetDev && myDevice && (
                    <button
                      type="button"
                      onClick={() => {
                        setRouteTargetDevice(targetDev);
                        setSelectedDeviceId(targetDev.deviceId);
                        setFocusTarget({
                          lat: targetDev.lat,
                          lng: targetDev.lng,
                        });
                        setMapOpened(true);
                        setMobileDrawerOpen(false);
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-red-800 text-white hover:bg-red-900 border border-red-600 rounded-lg transition-colors whitespace-nowrap"
                    >
                      <Navigation className="w-3.5 h-3.5" />
                      Traçar rota
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={acknowledging}
                    onClick={() => void handleAcknowledgeAllActive()}
                    className="px-3.5 py-1.5 text-xs font-bold bg-white text-red-800 hover:bg-red-50 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap"
                  >
                    {acknowledging ? 'Confirmando...' : 'Ciente'}
                  </button>
                </div>
              </div>
            </div>
          );
        })()}

        {incomingAlertsFromOthers.length === 0 && myActiveAlerts.length > 0 && (
          <div className="bg-amber-700 text-white px-4 sm:px-6 py-2.5 text-xs sm:text-sm flex items-center justify-between gap-3 shrink-0 z-20">
            <div className="flex items-center gap-2 min-w-0">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span className="truncate">
                Seu Pedido de Socorro está ativo nos celulares do círculo (sem som aqui).
              </span>
            </div>
            <button
              type="button"
              disabled={acknowledging}
              onClick={() => void handleAcknowledgeAllActive()}
              className="px-3 py-1 text-xs font-semibold bg-white text-amber-900 hover:bg-amber-50 disabled:opacity-60 rounded-md whitespace-nowrap shrink-0"
            >
              {acknowledging ? 'Encerrando...' : 'Encerrar'}
            </button>
          </div>
        )}

        {incomingAlertsFromOthers.length === 0 && distressSentBanner && (
          <div className="bg-teal-700 text-white px-4 sm:px-6 py-2.5 text-xs sm:text-sm flex items-center justify-between gap-3 shrink-0 z-20">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>{distressSentBanner}</span>
            </div>
            <button
              type="button"
              onClick={() => setDistressSentBanner(null)}
              aria-label="Fechar aviso"
              className="p-1 text-teal-100 hover:text-white rounded"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {locationReqBanner && (
          <div className="bg-blue-700 text-white px-4 sm:px-6 py-2.5 text-xs sm:text-sm flex items-center justify-between gap-3 shrink-0 z-20">
            <div className="flex items-center gap-2 min-w-0">
              <LocateFixed className="w-4 h-4 shrink-0" />
              <span>{locationReqBanner}</span>
            </div>
            <button
              type="button"
              onClick={() => setLocationReqBanner(null)}
              aria-label="Fechar aviso de posição"
              className="p-1 text-blue-100 hover:text-white rounded shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {pendingLocationRequestForMe && (
          <div className="bg-teal-50 dark:bg-teal-950/60 border-b border-teal-200 dark:border-teal-900 text-teal-950 dark:text-teal-100 px-3 sm:px-6 py-2 text-xs flex items-center justify-between gap-2 shrink-0 z-20">
            <div className="flex items-center gap-2 min-w-0">
              <LocateFixed className="w-4 h-4 text-teal-700 dark:text-teal-400 shrink-0" />
              <span className="truncate">
                {pendingLocationRequestForMe.memberName} solicitou sua posição agora.
              </span>
            </div>
            <button
              type="button"
              onClick={() =>
                void respondToLocationRequest(
                  pendingLocationRequestForMe.checkInId,
                  pendingLocationRequestForMe.targetDeviceId,
                  true
                )
              }
              className="px-3 py-1 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-md whitespace-nowrap shrink-0"
            >
              Ativar e enviar posição
            </button>
          </div>
        )}

        {distressError && (
          <div className="bg-red-50 dark:bg-red-950/60 border-b border-red-200 dark:border-red-900 text-red-800 dark:text-red-200 px-4 py-2 text-xs flex items-center justify-between gap-2 shrink-0 z-20">
            <span>{distressError}</span>
            <button
              type="button"
              onClick={() => setDistressError(null)}
              aria-label="Fechar erro"
              className="p-0.5 text-red-600 dark:text-red-300 hover:text-red-900 dark:hover:text-white"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {notifPermission === 'default' && !notifPromptDismissed && (
          <div className="bg-blue-50 dark:bg-blue-950/50 border-b border-blue-200 dark:border-blue-900 text-blue-950 dark:text-blue-100 px-3 sm:px-6 py-1.5 text-xs flex items-center justify-between gap-2 shrink-0 z-20">
            <div className="flex items-center gap-2 min-w-0">
              <Bell className="w-3.5 h-3.5 text-blue-700 dark:text-blue-400 shrink-0" />
              <span className="truncate">
                Ative notificações para receber Socorro e Check-ins mesmo com o app fechado.
              </span>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => void handleRequestNotifications()}
                className="px-2.5 py-1 text-[11px] font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-md whitespace-nowrap"
              >
                Ativar
              </button>
              <button
                type="button"
                onClick={() => setNotifPromptDismissed(true)}
                aria-label="Dispensar aviso de notificações"
                className="p-1 text-blue-700 dark:text-blue-300 hover:text-blue-950 dark:hover:text-white rounded"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}

        {(notifPermission === 'denied' || notifPermission === 'unsupported') &&
          !notifPromptDismissed && (
            <div className="bg-amber-50 dark:bg-amber-950/50 border-b border-amber-200 dark:border-amber-900 text-amber-950 dark:text-amber-100 px-3 sm:px-6 py-1.5 text-xs flex items-center justify-between gap-2 shrink-0 z-20">
              <div className="flex items-center gap-2 min-w-0">
                <BellOff className="w-3.5 h-3.5 text-amber-700 dark:text-amber-400 shrink-0" />
                <span className="truncate">
                  {notifPermission === 'denied'
                    ? 'Notificações bloqueadas — alertas só tocam e aparecem enquanto o app estiver aberto.'
                    : 'Notificações indisponíveis neste navegador — alertas só aparecem com o app aberto.'}
                </span>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    if (isRunningInsideNativeAndroidApk()) {
                      void handleRequestNotifications();
                      return;
                    }
                    setNotifGuideFeedback(null);
                    setNotifGuideOpen(true);
                  }}
                  className="px-2.5 py-1 text-[11px] font-semibold text-white bg-amber-700 hover:bg-amber-800 rounded-md whitespace-nowrap"
                >
                  {isRunningInsideNativeAndroidApk()
                    ? 'Liberar no Android'
                    : notifPermission === 'denied'
                      ? 'Como liberar'
                      : 'Como ativar'}
                </button>
                <button
                  type="button"
                  onClick={() => setNotifPromptDismissed(true)}
                  aria-label="Dispensar aviso de notificações bloqueadas"
                  className="p-1 text-amber-700 dark:text-amber-300 hover:text-amber-950 dark:hover:text-white rounded"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          )}

        <div className="lg:hidden shrink-0 px-3 py-2 bg-red-50/80 dark:bg-red-950/40 border-b border-red-200/80 dark:border-red-900/70 z-20">
          <button
            type="button"
            disabled={distressSending}
            onClick={() => void handleTriggerDistressNow()}
            className="w-full inline-flex items-center justify-center gap-2 px-3 py-2 text-xs font-bold text-white bg-red-700 hover:bg-red-800 disabled:opacity-60 rounded-lg transition-colors"
          >
            <AlertTriangle className="w-4 h-4 shrink-0" />
            {distressSending
              ? 'Acionando familiares...'
              : 'Pedido de Socorro'}
          </button>
        </div>

        <div className="flex-1 flex min-h-0 relative">
          {latestCheckInNotice && incomingAlertsFromOthers.length === 0 && (
            <div
              role="status"
              className="absolute top-3 left-3 right-3 sm:left-auto sm:right-3 sm:w-80 bg-white/95 dark:bg-slate-900/95 backdrop-blur-sm border border-teal-200 dark:border-teal-800 shadow-lg rounded-xl p-3 z-40 flex items-start gap-2.5"
            >
              <CheckCircle2 className="w-4 h-4 text-teal-700 dark:text-teal-400 shrink-0 mt-0.5" />
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                    {latestCheckInNotice.type === 'zone_entry' ||
                    latestCheckInNotice.type === 'zone_exit'
                      ? `Zona Segura · ${latestCheckInNotice.memberName}`
                      : `Check-in · ${latestCheckInNotice.memberName}`}
                  </span>
                  <button
                    type="button"
                    onClick={() => setLatestCheckInNotice(null)}
                    aria-label="Fechar notificação de check-in"
                    className="p-0.5 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
                <p className="text-xs text-slate-600 dark:text-slate-300 leading-snug">
                  {latestCheckInNotice.message}
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setFocusTarget({
                      lat: latestCheckInNotice.lat,
                      lng: latestCheckInNotice.lng,
                    });
                    setSelectedDeviceId(latestCheckInNotice.deviceId);
                    setMapOpened(true);
                    setMobileDrawerOpen(false);
                    setLatestCheckInNotice(null);
                  }}
                  className="inline-flex items-center gap-1 text-[11px] font-semibold text-blue-700 dark:text-blue-400 hover:text-blue-900 dark:hover:text-blue-300"
                >
                  <MapPin className="w-3 h-3" />
                  Ver no mapa
                </button>
              </div>
            </div>
          )}

          <aside
            className={`${
              mobileDrawerOpen
                ? 'absolute inset-y-0 left-0 z-30 flex w-full md:w-[340px]'
                : 'hidden'
            } lg:static lg:flex flex-col lg:w-[340px] bg-white dark:bg-slate-900 border-r border-slate-200 dark:border-slate-800 shrink-0 h-full`}
          >
            <div className="hidden lg:block p-3 border-b border-slate-200 dark:border-slate-800 bg-red-50/70 dark:bg-red-950/35 shrink-0">
              <button
                type="button"
                disabled={distressSending}
                onClick={() => void handleTriggerDistressNow()}
                className="w-full inline-flex items-center justify-center gap-2 px-3 py-2.5 text-sm font-bold text-white bg-red-700 hover:bg-red-800 disabled:opacity-60 rounded-lg transition-colors"
              >
                <AlertTriangle className="w-4 h-4 shrink-0" />
                {distressSending
                  ? 'Acionando familiares...'
                  : 'Pedido de Socorro'}
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-3 sm:p-4">
              {activeTab === 'devices' && (
                <DeviceListPanel
                  user={user}
                  circle={circle}
                  devices={devices}
                  safeZones={safeZones}
                  myDevice={myDevice}
                  selectedDeviceId={selectedDeviceId}
                  alertDeviceIds={alertDeviceIds}
                  onSelectDevice={(dev) => {
                    setSelectedDeviceId(dev.deviceId);
                    setFocusTarget({ lat: dev.lat, lng: dev.lng });
                    setMobileDrawerOpen(false);
                  }}
                  onRequestRoute={(dev) => {
                    setRouteTargetDevice(dev);
                    setSelectedDeviceId(dev.deviceId);
                    setFocusTarget({ lat: dev.lat, lng: dev.lng });
                    setMapOpened(true);
                    setMobileDrawerOpen(false);
                  }}
                  onRequestLocationNow={(dev) =>
                    void handleRequestLocationNow(dev)
                  }
                  requestingLocationDeviceId={requestingLocTargetId}
                />
              )}

              {activeTab === 'zones' && (
                <SafeZoneManager
                  user={user}
                  circle={circle}
                  safeZones={safeZones}
                  devices={devices}
                  myDevice={myDevice}
                  mapsReady={mapOpened}
                  onOpenMap={() => {
                    setMapOpened(true);
                    setMobileDrawerOpen(false);
                  }}
                  mapPickingMode={mapPickingMode}
                  onToggleMapPicking={(enabled) => {
                    setMapPickingMode(enabled);
                    if (enabled) {
                      setMapOpened(true);
                      setMobileDrawerOpen(false);
                    }
                  }}
                  draftCoords={draftZoneCoords}
                  onDraftCoordsChange={(coords) => {
                    setDraftZoneCoords(coords);
                    if (coords) setFocusTarget(coords);
                  }}
                  draftRadius={draftZoneRadius}
                  onDraftRadiusChange={setDraftZoneRadius}
                  onFocusZone={(zone) => {
                    setFocusTarget({ lat: zone.lat, lng: zone.lng });
                    setMapOpened(true);
                    setMobileDrawerOpen(false);
                  }}
                />
              )}

              {activeTab === 'history' && (
                <CheckInFeed
                  circle={circle}
                  checkIns={checkIns}
                  onFocusCoords={(coords) => {
                    setFocusTarget(coords);
                    setMapOpened(true);
                    setMobileDrawerOpen(false);
                  }}
                  onSendStandardCheckIn={() => sendStandardCheckInNow()}
                  checkInBusy={quickCheckInBusy}
                  onTriggerDistress={(customMsg) =>
                    handleTriggerDistressNow(customMsg)
                  }
                  distressSending={distressSending}
                  onRequestFamilyLocationNow={() =>
                    void handleRequestLocationNow()
                  }
                  requestingFamilyLocation={requestingLocTargetId === '__all__'}
                />
              )}

              {activeTab === 'privacy' && (
                <PrivacyConsentPanel
                  user={user}
                  circle={circle}
                  myDevice={myDevice}
                  sharingEnabled={sharingEnabled}
                  onToggleSharing={(val) => void handleToggleSharing(val)}
                  onSyncNow={handleForceLocationSync}
                  syncingLocation={syncingLocation}
                  keepScreenAwake={keepScreenAwake}
                  wakeLockSupported={wakeLockSupported}
                  onToggleKeepScreenAwake={setKeepScreenAwake}
                  theme={theme}
                  onChangeTheme={setTheme}
                  gpsError={gpsError}
                  onLeaveCircle={handleLeaveCircle}
                  notifPermission={notifPermission}
                  onRequestNotifications={handleRequestNotifications}
                  onOpenNotifGuide={() => {
                    setNotifGuideFeedback(null);
                    setNotifGuideOpen(true);
                  }}
                  quotaExceeded={quotaExceeded}
                  inSafeZoneEconomy={inSafeZoneEconomy}
                  activeSafeZoneNames={activeSafeZoneNames}
                />
              )}
            </div>
          </aside>

          <main className="flex-1 min-w-0 h-full relative isolate z-0">
            {!mapOpened ? (
              <MapStandbyView
                circle={circle}
                devices={devices}
                safeZones={safeZones}
                myDevice={myDevice}
                selectedDeviceId={selectedDeviceId}
                alertDeviceIds={alertDeviceIds}
                quotaExceeded={quotaExceeded}
                mapsConfigured={Boolean(MAPS_API_KEY)}
                onSelectDeviceId={(id) => {
                  setSelectedDeviceId(id);
                  if (devicesMap[id]) {
                    setFocusTarget({
                      lat: devicesMap[id].lat,
                      lng: devicesMap[id].lng,
                    });
                  }
                }}
                onOpenMap={() => setMapOpened(true)}
                onRequestRouteToDevice={(dev) => {
                  setRouteTargetDevice(dev);
                  setSelectedDeviceId(dev.deviceId);
                  setFocusTarget({ lat: dev.lat, lng: dev.lng });
                  setMapOpened(true);
                }}
                onRequestLocationToDevice={(dev) =>
                  void handleRequestLocationNow(dev)
                }
                requestingLocationDeviceId={requestingLocTargetId}
                onExternalMapOpen={handleTrackMapUsage}
              />
            ) : !MAPS_API_KEY || quotaExceeded || mapRenderFailed ? (
              <LeafletFamilyMap
                theme={theme}
                devices={devices}
                safeZones={safeZones}
                myDevice={myDevice}
                selectedDeviceId={selectedDeviceId}
                alertDeviceIds={alertDeviceIds}
                onSelectDeviceId={(id) => {
                  setSelectedDeviceId(id);
                  if (id && devicesMap[id]) {
                    setFocusTarget({
                      lat: devicesMap[id].lat,
                      lng: devicesMap[id].lng,
                    });
                  }
                }}
                focusTarget={focusTarget}
                mapPickingMode={mapPickingMode}
                onMapPickCoords={(coords) => {
                  setDraftZoneCoords(coords);
                  setMapPickingMode(false);
                  setActiveTab('zones');
                }}
                draftZoneCoords={draftZoneCoords}
                draftZoneRadius={draftZoneRadius}
                routeTargetDevice={routeTargetDevice}
                onRequestRouteToDevice={setRouteTargetDevice}
                onRequestLocationToDevice={(dev) =>
                  void handleRequestLocationNow(dev)
                }
                requestingLocationDeviceId={requestingLocTargetId}
                onMapLoaded={handleTrackMapUsage}
                onExternalMapOpen={handleTrackMapUsage}
                onCloseMap={() => setMapOpened(false)}
              />
            ) : (
              <APIProvider
                apiKey={MAPS_API_KEY}
                language="pt-BR"
                region="BR"
                libraries={['marker', 'routes', 'places']}
                onError={(err) => {
                  console.warn('Google Maps APIProvider erro:', err);
                  setMapRenderFailed(true);
                }}
              >
                <MapErrorBoundary
                  resetKey={mapRetryKey}
                  onMapError={() => {
                    const isQuota = Boolean(
                      (window as unknown as { __gmpQuotaExceeded?: boolean })
                        .__gmpQuotaExceeded
                    );
                    if (isQuota) {
                      setQuotaExceeded(true);
                    }
                    setMapRenderFailed(true);
                  }}
                  fallback={
                    <MapFallbackView
                      quotaExceeded={quotaExceeded}
                      devices={devices}
                      safeZones={safeZones}
                      myDevice={myDevice}
                      alertDeviceIds={alertDeviceIds}
                      onSelectDeviceId={(id) => setSelectedDeviceId(id)}
                      onRequestLocationToDevice={(dev) =>
                        void handleRequestLocationNow(dev)
                      }
                      requestingLocationDeviceId={requestingLocTargetId}
                      onExternalMapOpen={handleTrackMapUsage}
                      onRetryMap={
                        !quotaExceeded
                          ? () => {
                              setMapRenderFailed(false);
                              setMapRetryKey((k) => k + 1);
                            }
                          : undefined
                      }
                    />
                  }
                >
                  {!quotaExceeded && !mapRenderFailed ? (
                    <FamilyMap
                      theme={theme}
                      devices={devices}
                      safeZones={safeZones}
                      myDevice={myDevice}
                      selectedDeviceId={selectedDeviceId}
                      alertDeviceIds={alertDeviceIds}
                      onSelectDeviceId={(id) => {
                        setSelectedDeviceId(id);
                        if (id && devicesMap[id]) {
                          setFocusTarget({
                            lat: devicesMap[id].lat,
                            lng: devicesMap[id].lng,
                          });
                        }
                      }}
                      focusTarget={focusTarget}
                      mapPickingMode={mapPickingMode}
                      onMapPickCoords={(coords) => {
                        setDraftZoneCoords(coords);
                        setMapPickingMode(false);
                        setActiveTab('zones');
                      }}
                      draftZoneCoords={draftZoneCoords}
                      draftZoneRadius={draftZoneRadius}
                      routeTargetDevice={routeTargetDevice}
                      onRequestRouteToDevice={setRouteTargetDevice}
                      onRequestLocationToDevice={(dev) =>
                        void handleRequestLocationNow(dev)
                      }
                      requestingLocationDeviceId={requestingLocTargetId}
                      onMapUnavailable={() => {
                        const isQuota = Boolean(
                          (window as unknown as { __gmpQuotaExceeded?: boolean })
                            .__gmpQuotaExceeded
                        );
                        if (isQuota) {
                          setQuotaExceeded(true);
                        }
                        setMapRenderFailed(true);
                      }}
                      onMapLoaded={handleTrackMapUsage}
                      onCloseMap={() => setMapOpened(false)}
                    />
                  ) : (
                    <MapFallbackView
                      quotaExceeded={quotaExceeded}
                      devices={devices}
                      safeZones={safeZones}
                      myDevice={myDevice}
                      alertDeviceIds={alertDeviceIds}
                      onSelectDeviceId={(id) => setSelectedDeviceId(id)}
                      onRequestLocationToDevice={(dev) =>
                        void handleRequestLocationNow(dev)
                      }
                      requestingLocationDeviceId={requestingLocTargetId}
                      onExternalMapOpen={handleTrackMapUsage}
                      onRetryMap={
                        !quotaExceeded
                          ? () => {
                              setMapRenderFailed(false);
                              setMapRetryKey((k) => k + 1);
                            }
                          : undefined
                      }
                    />
                  )}
                </MapErrorBoundary>
              </APIProvider>
            )}
          </main>
        </div>

        <nav
          aria-label="Navegação inferior"
          className="md:hidden shrink-0 bg-white dark:bg-slate-900 border-t border-slate-200 dark:border-slate-800 z-30"
        >
          <div className="grid grid-cols-5 h-14">
            <button
              type="button"
              onClick={() => setMobileDrawerOpen(false)}
              className={`flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium transition-colors ${
                !mobileDrawerOpen
                  ? 'text-blue-700 dark:text-blue-400'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              <MapIcon className="w-4 h-4" />
              <span>Mapa</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setActiveTab('devices');
                setMobileDrawerOpen(true);
              }}
              className={`flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium transition-colors ${
                mobileDrawerOpen && activeTab === 'devices'
                  ? 'text-blue-700 dark:text-blue-400'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              <Smartphone className="w-4 h-4" />
              <span>Aparelhos</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setActiveTab('zones');
                setMobileDrawerOpen(true);
              }}
              className={`flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium transition-colors ${
                mobileDrawerOpen && activeTab === 'zones'
                  ? 'text-blue-700 dark:text-blue-400'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              <Shield className="w-4 h-4" />
              <span>Zonas</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setActiveTab('history');
                setMobileDrawerOpen(true);
              }}
              className={`relative flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium transition-colors ${
                mobileDrawerOpen && activeTab === 'history'
                  ? 'text-blue-700 dark:text-blue-400'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              <div className="relative">
                <Clock className="w-4 h-4" />
                {unreadHistoryCount > 0 && (
                  <span
                    aria-label="Novas mensagens de check-in"
                    className="absolute -top-0.5 -right-1 w-2 h-2 rounded-full bg-blue-600 ring-2 ring-white dark:ring-slate-900"
                  />
                )}
              </div>
              <span>Histórico</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setActiveTab('privacy');
                setMobileDrawerOpen(true);
              }}
              className={`relative flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium transition-colors ${
                mobileDrawerOpen && activeTab === 'privacy'
                  ? 'text-blue-700 dark:text-blue-400'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              <div className="relative">
                <Lock className="w-4 h-4" />
                {notifPermission !== 'granted' && (
                  <span
                    aria-label="Notificações não ativadas"
                    className="absolute -top-0.5 -right-1 w-2 h-2 rounded-full bg-amber-500 ring-2 ring-white dark:ring-slate-900"
                  />
                )}
              </div>
              <span>Conta</span>
            </button>
          </div>
        </nav>

        <NotificationGuideModal
          open={notifGuideOpen}
          permission={notifPermission}
          feedback={notifGuideFeedback}
          onClose={() => setNotifGuideOpen(false)}
          onVerifyPermission={() => void handleRequestNotifications()}
        />

        <OfflineIndicator />
      </div>
  );
}
