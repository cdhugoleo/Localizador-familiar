import { User } from 'firebase/auth';
import {
  arrayRemove,
  arrayUnion,
  doc,
  getDoc,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  writeBatch,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';
import { db, handleFirestoreError, OperationType } from '../lib/firebase';
import {
  DEFAULT_BRAZIL_CENTER,
  generateInviteCode,
  generateReverseTimeId,
  generateSafeId,
  sanitizePhoneNumber,
} from '../lib/geo';
import {
  BLUEPRINT_LIMITS,
  CheckInType,
  FamilyCircle,
  FamilyDevice,
  LatLngLiteral,
  MovementState,
  PushSubscriptionDoc,
  SafeZoneCategory,
  UserProfile,
} from '../types/family';

function sanitizeText(value: string, maxLen: number, fallback = ''): string {
  const cleaned = value.trim().replace(/\s+/g, ' ');
  if (!cleaned) return fallback;
  return cleaned.slice(0, maxLen);
}

function clampNumber(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

export async function ensureUserProfile(user: User): Promise<UserProfile> {
  const userPath = `users/${user.uid}`;
  const userRef = doc(db, 'users', user.uid);
  try {
    const snap = await getDoc(userRef);
    if (snap.exists()) {
      return snap.data() as UserProfile;
    }
    const payload = {
      uid: user.uid,
      displayName: sanitizeText(
        user.displayName || 'Familiar',
        BLUEPRINT_LIMITS.USER_NAME_MAX,
        'Familiar'
      ),
      email: sanitizeText(
        user.email || 'conta@familia.local',
        160,
        'conta@familia.local'
      ),
      circleId: '',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    await setDoc(userRef, payload);
    const createdSnap = await getDoc(userRef);
    return createdSnap.data() as UserProfile;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, userPath);
  }
}

export async function recordLocationConsent(userId: string): Promise<void> {
  const path = `users/${userId}`;
  try {
    await updateDoc(doc(db, 'users', userId), {
      consentGrantedAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function createFamilyCircle(params: {
  user: User;
  circleName: string;
  displayName: string;
  roleLabel: string;
  deviceName: string;
  avatarColor: string;
  phoneNumber?: string;
  initialCoords?: LatLngLiteral | null;
  sharingEnabled: boolean;
  batteryLevel?: number;
  isCharging?: boolean;
}): Promise<{ circleId: string; inviteCode: string }> {
  const {
    user,
    circleName,
    displayName,
    roleLabel,
    deviceName,
    avatarColor,
    phoneNumber = '',
    initialCoords,
    sharingEnabled,
    batteryLevel = 85,
    isCharging = false,
  } = params;

  const circleId = generateSafeId('cir');
  const inviteCode = generateInviteCode();
  const coords = initialCoords ?? DEFAULT_BRAZIL_CENTER;
  const cleanPhone = sanitizePhoneNumber(phoneNumber);

  const batch = writeBatch(db);

  const inviteRef = doc(db, 'circleInvites', inviteCode);
  batch.set(inviteRef, {
    inviteCode,
    circleId,
    circleName: sanitizeText(circleName, BLUEPRINT_LIMITS.CIRCLE_NAME_MAX, 'Minha Família'),
    ownerId: user.uid,
    createdAt: serverTimestamp(),
  });

  const circleRef = doc(db, 'circles', circleId);
  batch.set(circleRef, {
    circleId,
    name: sanitizeText(circleName, BLUEPRINT_LIMITS.CIRCLE_NAME_MAX, 'Minha Família'),
    inviteCode,
    ownerId: user.uid,
    memberUids: [user.uid],
    deviceIds: [user.uid],
    safeZoneIds: [],
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  const memberRef = doc(db, 'circles', circleId, 'members', user.uid);
  batch.set(memberRef, {
    deviceId: user.uid,
    circleId,
    ownerUid: user.uid,
    joinedWithCode: inviteCode,
    displayName: sanitizeText(displayName, BLUEPRINT_LIMITS.DISPLAY_NAME_MAX, 'Familiar'),
    roleLabel: sanitizeText(roleLabel, BLUEPRINT_LIMITS.ROLE_LABEL_MAX, 'Responsável'),
    deviceName: sanitizeText(deviceName, BLUEPRINT_LIMITS.DEVICE_NAME_MAX, 'Celular Principal'),
    avatarColor: /^#[0-9A-Fa-f]{6}$/.test(avatarColor) ? avatarColor : '#1D4ED8',
    ...(cleanPhone ? { phoneNumber: cleanPhone } : {}),
    isSimulated: false,
    sharingEnabled,
    lat: clampNumber(coords.lat, -90, 90),
    lng: clampNumber(coords.lng, -180, 180),
    accuracy: sharingEnabled ? 18 : 0,
    batteryLevel: clampNumber(batteryLevel, 0, 100),
    isCharging,
    speedKmh: 0,
    movementState: sharingEnabled ? 'stationary' : 'paused',
    addressLabel: sharingEnabled ? 'Localização em tempo real ativa' : 'Compartilhamento pausado',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  const userRef = doc(db, 'users', user.uid);
  batch.update(userRef, {
    circleId,
    ...(sharingEnabled ? { consentGrantedAt: serverTimestamp() } : {}),
    updatedAt: serverTimestamp(),
  });

  try {
    await batch.commit();
    return { circleId, inviteCode };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `circles/${circleId}`);
  }
}

export async function joinFamilyCircle(params: {
  user: User;
  inviteCode: string;
  displayName: string;
  roleLabel: string;
  deviceName: string;
  avatarColor: string;
  phoneNumber?: string;
  initialCoords?: LatLngLiteral | null;
  sharingEnabled: boolean;
  batteryLevel?: number;
  isCharging?: boolean;
}): Promise<{ circleId: string; circleName: string }> {
  const {
    user,
    inviteCode,
    displayName,
    roleLabel,
    deviceName,
    avatarColor,
    phoneNumber = '',
    initialCoords,
    sharingEnabled,
    batteryLevel = 85,
    isCharging = false,
  } = params;

  const cleanCode = inviteCode.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (cleanCode.length !== 6) {
    throw new Error('O código de convite deve ter exatamente 6 letras ou números.');
  }

  const invitePath = `circleInvites/${cleanCode}`;
  let inviteData: { circleId: string; circleName: string } | null = null;
  try {
    const inviteSnap = await getDoc(doc(db, 'circleInvites', cleanCode));
    if (!inviteSnap.exists()) {
      throw new Error('Código de convite não encontrado. Peça o código ao criador do círculo.');
    }
    const raw = inviteSnap.data();
    inviteData = { circleId: raw.circleId, circleName: raw.circleName };
  } catch (error) {
    if (error instanceof Error && error.message.includes('Código de convite não encontrado')) {
      throw error;
    }
    handleFirestoreError(error, OperationType.GET, invitePath);
  }

  const { circleId, circleName } = inviteData!;
  const coords = initialCoords ?? DEFAULT_BRAZIL_CENTER;
  const cleanPhone = sanitizePhoneNumber(phoneNumber);
  const batch = writeBatch(db);

  const circleRef = doc(db, 'circles', circleId);
  batch.update(circleRef, {
    memberUids: arrayUnion(user.uid),
    deviceIds: arrayUnion(user.uid),
    updatedAt: serverTimestamp(),
  });

  const memberRef = doc(db, 'circles', circleId, 'members', user.uid);
  batch.set(memberRef, {
    deviceId: user.uid,
    circleId,
    ownerUid: user.uid,
    joinedWithCode: cleanCode,
    displayName: sanitizeText(displayName, BLUEPRINT_LIMITS.DISPLAY_NAME_MAX, 'Familiar'),
    roleLabel: sanitizeText(roleLabel, BLUEPRINT_LIMITS.ROLE_LABEL_MAX, 'Membro'),
    deviceName: sanitizeText(deviceName, BLUEPRINT_LIMITS.DEVICE_NAME_MAX, 'Meu Celular'),
    avatarColor: /^#[0-9A-Fa-f]{6}$/.test(avatarColor) ? avatarColor : '#0F766E',
    ...(cleanPhone ? { phoneNumber: cleanPhone } : {}),
    isSimulated: false,
    sharingEnabled,
    lat: clampNumber(coords.lat, -90, 90),
    lng: clampNumber(coords.lng, -180, 180),
    accuracy: sharingEnabled ? 18 : 0,
    batteryLevel: clampNumber(batteryLevel, 0, 100),
    isCharging,
    speedKmh: 0,
    movementState: sharingEnabled ? 'stationary' : 'paused',
    addressLabel: sharingEnabled ? 'Localização em tempo real ativa' : 'Compartilhamento pausado',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  const userRef = doc(db, 'users', user.uid);
  batch.update(userRef, {
    circleId,
    ...(sharingEnabled ? { consentGrantedAt: serverTimestamp() } : {}),
    updatedAt: serverTimestamp(),
  });

  try {
    await batch.commit();
    return { circleId, circleName };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `circles/${circleId}`);
  }
}

export async function leaveFamilyCircle(params: {
  user: User;
  circle: FamilyCircle;
  devices: FamilyDevice[];
}): Promise<void> {
  const { user, circle, devices } = params;
  const batch = writeBatch(db);
  const circleRef = doc(db, 'circles', circle.circleId);
  const userRef = doc(db, 'users', user.uid);

  const isSoleOwner =
    circle.ownerId === user.uid && circle.memberUids.length <= 1;

  if (isSoleOwner) {
    for (const devId of circle.deviceIds) {
      batch.delete(doc(db, 'circles', circle.circleId, 'members', devId));
      const pushRef = doc(
        db,
        'circles',
        circle.circleId,
        'pushSubscriptions',
        devId
      );
      const pushSnap = await getDoc(pushRef).catch(() => null);
      if (pushSnap?.exists()) {
        batch.delete(pushRef);
      }
    }
    for (const zoneId of circle.safeZoneIds) {
      batch.delete(doc(db, 'circles', circle.circleId, 'safeZones', zoneId));
    }
    batch.delete(doc(db, 'circleInvites', circle.inviteCode));
    batch.delete(circleRef);
  } else {
    const ownedDeviceIds = devices
      .filter((d) => d.ownerUid === user.uid)
      .map((d) => d.deviceId);

    batch.update(circleRef, {
      memberUids: arrayRemove(user.uid),
      ...(ownedDeviceIds.length > 0
        ? { deviceIds: arrayRemove(...ownedDeviceIds) }
        : {}),
      updatedAt: serverTimestamp(),
    });

    for (const devId of ownedDeviceIds) {
      batch.delete(doc(db, 'circles', circle.circleId, 'members', devId));
      const pushRef = doc(
        db,
        'circles',
        circle.circleId,
        'pushSubscriptions',
        devId
      );
      const pushSnap = await getDoc(pushRef).catch(() => null);
      if (pushSnap?.exists()) {
        batch.delete(pushRef);
      }
    }
  }

  batch.update(userRef, {
    circleId: '',
    updatedAt: serverTimestamp(),
  });

  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `circles/${circle.circleId}`);
  }
}

export async function updateDeviceTelemetry(params: {
  circleId: string;
  deviceId: string;
  lat: number;
  lng: number;
  accuracy: number;
  batteryLevel: number;
  isCharging: boolean;
  speedKmh: number;
  movementState: MovementState;
  addressLabel: string;
  sharingEnabled: boolean;
}): Promise<void> {
  const path = `circles/${params.circleId}/members/${params.deviceId}`;
  try {
    await updateDoc(doc(db, 'circles', params.circleId, 'members', params.deviceId), {
      lat: clampNumber(params.lat, -90, 90),
      lng: clampNumber(params.lng, -180, 180),
      accuracy: clampNumber(params.accuracy, 0, 100000),
      batteryLevel: clampNumber(params.batteryLevel, 0, 100),
      isCharging: params.isCharging,
      speedKmh: clampNumber(params.speedKmh, 0, 500),
      movementState: params.movementState,
      addressLabel: sanitizeText(params.addressLabel, BLUEPRINT_LIMITS.ADDRESS_LABEL_MAX, ''),
      sharingEnabled: params.sharingEnabled,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function updateDeviceProfile(params: {
  circleId: string;
  deviceId: string;
  displayName: string;
  roleLabel: string;
  deviceName: string;
  avatarColor: string;
  phoneNumber?: string;
}): Promise<void> {
  const path = `circles/${params.circleId}/members/${params.deviceId}`;
  const cleanPhone = sanitizePhoneNumber(params.phoneNumber ?? '');
  try {
    await updateDoc(doc(db, 'circles', params.circleId, 'members', params.deviceId), {
      displayName: sanitizeText(params.displayName, BLUEPRINT_LIMITS.DISPLAY_NAME_MAX, 'Familiar'),
      roleLabel: sanitizeText(params.roleLabel, BLUEPRINT_LIMITS.ROLE_LABEL_MAX, 'Membro'),
      deviceName: sanitizeText(params.deviceName, BLUEPRINT_LIMITS.DEVICE_NAME_MAX, 'Celular'),
      avatarColor: /^#[0-9A-Fa-f]{6}$/.test(params.avatarColor)
        ? params.avatarColor
        : '#1D4ED8',
      phoneNumber: cleanPhone,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function addSimulatedDevice(params: {
  user: User;
  circle: FamilyCircle;
  displayName: string;
  roleLabel: string;
  deviceName: string;
  avatarColor: string;
  coords: LatLngLiteral;
}): Promise<string> {
  if (params.circle.deviceIds.length >= BLUEPRINT_LIMITS.MAX_DEVICES) {
    throw new Error('Limite máximo de 20 aparelhos no círculo atingido.');
  }
  const deviceId = generateSafeId('sim');
  const batch = writeBatch(db);

  batch.update(doc(db, 'circles', params.circle.circleId), {
    deviceIds: arrayUnion(deviceId),
    updatedAt: serverTimestamp(),
  });

  batch.set(doc(db, 'circles', params.circle.circleId, 'members', deviceId), {
    deviceId,
    circleId: params.circle.circleId,
    ownerUid: params.user.uid,
    joinedWithCode: params.circle.inviteCode,
    displayName: sanitizeText(params.displayName, BLUEPRINT_LIMITS.DISPLAY_NAME_MAX, 'Aparelho Teste'),
    roleLabel: sanitizeText(params.roleLabel, BLUEPRINT_LIMITS.ROLE_LABEL_MAX, 'Dispositivo Teste'),
    deviceName: sanitizeText(params.deviceName, BLUEPRINT_LIMITS.DEVICE_NAME_MAX, 'Celular Simulado'),
    avatarColor: /^#[0-9A-Fa-f]{6}$/.test(params.avatarColor) ? params.avatarColor : '#B45309',
    isSimulated: true,
    sharingEnabled: true,
    lat: clampNumber(params.coords.lat, -90, 90),
    lng: clampNumber(params.coords.lng, -180, 180),
    accuracy: 12,
    batteryLevel: 76,
    isCharging: false,
    speedKmh: 0,
    movementState: 'stationary',
    addressLabel: 'Modo simulação para teste multi-aparelho',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  try {
    await batch.commit();
    return deviceId;
  } catch (error) {
    handleFirestoreError(
      error,
      OperationType.WRITE,
      `circles/${params.circle.circleId}/members/${deviceId}`
    );
  }
}

export async function removeDeviceFromCircle(params: {
  circleId: string;
  deviceId: string;
}): Promise<void> {
  const batch = writeBatch(db);
  batch.update(doc(db, 'circles', params.circleId), {
    deviceIds: arrayRemove(params.deviceId),
    updatedAt: serverTimestamp(),
  });
  batch.delete(doc(db, 'circles', params.circleId, 'members', params.deviceId));
  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(
      error,
      OperationType.DELETE,
      `circles/${params.circleId}/members/${params.deviceId}`
    );
  }
}

export async function createSafeZone(params: {
  user: User;
  circle: FamilyCircle;
  name: string;
  category: SafeZoneCategory;
  lat: number;
  lng: number;
  radiusMeters: number;
  color: string;
}): Promise<string> {
  if (params.circle.safeZoneIds.length >= BLUEPRINT_LIMITS.MAX_SAFE_ZONES) {
    throw new Error('Limite máximo de 20 zonas seguras atingido.');
  }
  const zoneId = generateSafeId('zn');
  const batch = writeBatch(db);

  batch.update(doc(db, 'circles', params.circle.circleId), {
    safeZoneIds: arrayUnion(zoneId),
    updatedAt: serverTimestamp(),
  });

  batch.set(doc(db, 'circles', params.circle.circleId, 'safeZones', zoneId), {
    zoneId,
    circleId: params.circle.circleId,
    createdByUid: params.user.uid,
    name: sanitizeText(params.name, BLUEPRINT_LIMITS.SAFE_ZONE_NAME_MAX, 'Zona Segura'),
    category: params.category,
    lat: clampNumber(params.lat, -90, 90),
    lng: clampNumber(params.lng, -180, 180),
    radiusMeters: clampNumber(params.radiusMeters, 50, 5000),
    color: /^#[0-9A-Fa-f]{6}$/.test(params.color) ? params.color : '#0F766E',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  try {
    await batch.commit();
    return zoneId;
  } catch (error) {
    handleFirestoreError(
      error,
      OperationType.CREATE,
      `circles/${params.circle.circleId}/safeZones/${zoneId}`
    );
  }
}

export async function deleteSafeZone(params: {
  circleId: string;
  zoneId: string;
}): Promise<void> {
  const batch = writeBatch(db);
  batch.update(doc(db, 'circles', params.circleId), {
    safeZoneIds: arrayRemove(params.zoneId),
    updatedAt: serverTimestamp(),
  });
  batch.delete(doc(db, 'circles', params.circleId, 'safeZones', params.zoneId));
  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(
      error,
      OperationType.DELETE,
      `circles/${params.circleId}/safeZones/${params.zoneId}`
    );
  }
}

function getFirestoreCommitUrl(): string {
  return `https://firestore.googleapis.com/v1/projects/${firebaseConfig.projectId}/databases/${firebaseConfig.firestoreDatabaseId}/documents:commit`;
}

function getFirestoreDocName(relativePath: string): string {
  return `projects/${firebaseConfig.projectId}/databases/${firebaseConfig.firestoreDatabaseId}/documents/${relativePath}`;
}

async function postFirestoreRestCommit(
  user: User,
  body: Record<string, unknown>,
  timeoutMs = 6500
): Promise<{ ok: boolean; status: number; errorText?: string }> {
  const execute = async (forceRefresh: boolean) => {
    const idToken = await user.getIdToken(forceRefresh);
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(getFirestoreCommitUrl(), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json; charset=UTF-8',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      const errorText = res.ok ? undefined : await res.text().catch(() => '');
      return { ok: res.ok, status: res.status, errorText };
    } finally {
      window.clearTimeout(timer);
    }
  };

  const first = await execute(false);
  if (first.status === 401) {
    return execute(true);
  }
  return first;
}

async function signalCircleLastCheckIn(
  user: User,
  circleId: string,
  markerId: string
): Promise<void> {
  const cleanMarker = markerId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 128);
  if (!cleanMarker) return;
  const circlePath = `circles/${circleId}`;
  try {
    if (typeof navigator === 'undefined' || navigator.onLine !== false) {
      const res = await postFirestoreRestCommit(user, {
        writes: [
          {
            update: {
              name: getFirestoreDocName(circlePath),
              fields: {
                lastCheckInId: { stringValue: cleanMarker },
              },
            },
            currentDocument: { exists: true },
            updateMask: {
              fieldPaths: ['lastCheckInId'],
            },
            updateTransforms: [
              {
                fieldPath: 'lastCheckInAt',
                setToServerValue: 'REQUEST_TIME',
              },
              {
                fieldPath: 'updatedAt',
                setToServerValue: 'REQUEST_TIME',
              },
            ],
          },
        ],
      });
      if (res.ok) return;
    }
    await updateDoc(doc(db, 'circles', circleId), {
      lastCheckInId: cleanMarker,
      lastCheckInAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch {
    // Non-blocking background sync marker
  }
}

export async function createFamilyCheckIn(params: {
  user: User;
  circle: FamilyCircle;
  device: FamilyDevice;
  type: CheckInType;
  message: string;
  targetDeviceId?: string;
  extraMemberUids?: string[];
}): Promise<string> {
  const checkInId = generateReverseTimeId('chk');
  const path = `circles/${params.circle.circleId}/checkIns/${checkInId}`;
  const cleanMemberName = sanitizeText(
    params.device.displayName,
    BLUEPRINT_LIMITS.DISPLAY_NAME_MAX,
    'Familiar'
  );
  const cleanDeviceName = sanitizeText(
    params.device.deviceName,
    BLUEPRINT_LIMITS.DEVICE_NAME_MAX,
    'Celular'
  );
  const cleanMessage = sanitizeText(
    params.message,
    BLUEPRINT_LIMITS.CHECKIN_MESSAGE_MAX,
    'Check-in registrado'
  );
  const cleanTargetDeviceId =
    params.targetDeviceId && /^[a-zA-Z0-9_-]{1,128}$/.test(params.targetDeviceId)
      ? params.targetDeviceId
      : undefined;
  const lat = clampNumber(params.device.lat, -90, 90);
  const lng = clampNumber(params.device.lng, -180, 180);

  const memberUids = Array.from(
    new Set(
      [
        params.user.uid,
        ...(params.circle.memberUids ?? []),
        ...(params.extraMemberUids ?? []),
      ].filter(Boolean)
    )
  ).slice(0, BLUEPRINT_LIMITS.MAX_MEMBERS);

  const restFields: Record<string, unknown> = {
    checkInId: { stringValue: checkInId },
    circleId: { stringValue: params.circle.circleId },
    authorUid: { stringValue: params.user.uid },
    deviceId: { stringValue: params.device.deviceId },
    memberName: { stringValue: cleanMemberName },
    deviceName: { stringValue: cleanDeviceName },
    type: { stringValue: params.type },
    message: { stringValue: cleanMessage },
    lat: { doubleValue: lat },
    lng: { doubleValue: lng },
    circleMemberUids: {
      arrayValue: {
        values: memberUids.map((uid) => ({ stringValue: uid })),
      },
    },
  };
  if (cleanTargetDeviceId) {
    restFields.targetDeviceId = { stringValue: cleanTargetDeviceId };
  }

  let deliveredViaRest = false;
  if (typeof navigator === 'undefined' || navigator.onLine !== false) {
    try {
      const restRes = await postFirestoreRestCommit(params.user, {
        writes: [
          {
            update: {
              name: getFirestoreDocName(path),
              fields: restFields,
            },
            currentDocument: { exists: false },
            updateTransforms: [
              {
                fieldPath: 'createdAt',
                setToServerValue: 'REQUEST_TIME',
              },
            ],
          },
        ],
      });
      if (restRes.ok) {
        deliveredViaRest = true;
      } else if (restRes.status === 400 || restRes.status === 403) {
        handleFirestoreError(
          new Error(
            restRes.errorText || `Firestore HTTP ${restRes.status}`
          ),
          OperationType.CREATE,
          path
        );
      }
    } catch (restErr) {
      // If handleFirestoreError already formatted a FirestoreErrorInfo error, rethrow it
      if (
        restErr instanceof Error &&
        restErr.message.startsWith('{"error":')
      ) {
        throw restErr;
      }
      // Network/timeout errors fall through cleanly to Firestore SDK write below
    }
  }

  if (!deliveredViaRest) {
    try {
      await setDoc(doc(db, 'circles', params.circle.circleId, 'checkIns', checkInId), {
        checkInId,
        circleId: params.circle.circleId,
        authorUid: params.user.uid,
        deviceId: params.device.deviceId,
        memberName: cleanMemberName,
        deviceName: cleanDeviceName,
        type: params.type,
        ...(cleanTargetDeviceId ? { targetDeviceId: cleanTargetDeviceId } : {}),
        message: cleanMessage,
        lat,
        lng,
        circleMemberUids: memberUids,
        createdAt: serverTimestamp(),
      });
    } catch (error) {
      const existingSnap = await getDoc(
        doc(db, 'circles', params.circle.circleId, 'checkIns', checkInId)
      ).catch(() => null);
      if (!existingSnap?.exists()) {
        handleFirestoreError(error, OperationType.CREATE, path);
      }
    }
  }

  await Promise.race([
    signalCircleLastCheckIn(params.user, params.circle.circleId, checkInId),
    new Promise<void>((resolve) => window.setTimeout(resolve, 2000)),
  ]);
  void dispatchCircleWebPush({
    user: params.user,
    circle: params.circle,
    senderDeviceId: params.device.deviceId,
    targetDeviceId: cleanTargetDeviceId,
    checkInId,
    kind: params.type,
    memberName: cleanMemberName,
    deviceName: cleanDeviceName,
    message: cleanMessage,
    lat,
    lng,
  });
  return checkInId;
}

export async function upsertPushSubscription(params: {
  user: User;
  circleId: string;
  deviceId: string;
  endpoint: string;
  p256dh: string;
  auth: string;
}): Promise<void> {
  const path = `circles/${params.circleId}/pushSubscriptions/${params.deviceId}`;
  const ref = doc(
    db,
    'circles',
    params.circleId,
    'pushSubscriptions',
    params.deviceId
  );
  try {
    const existing = await getDoc(ref);
    if (existing.exists()) {
      const data = existing.data() as PushSubscriptionDoc;
      if (
        data.endpoint === params.endpoint &&
        data.p256dh === params.p256dh &&
        data.auth === params.auth
      ) {
        return;
      }
      await updateDoc(ref, {
        endpoint: params.endpoint.slice(0, 1024),
        p256dh: params.p256dh.slice(0, 256),
        auth: params.auth.slice(0, 128),
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(ref, {
        deviceId: params.deviceId,
        circleId: params.circleId,
        ownerUid: params.user.uid,
        endpoint: params.endpoint.slice(0, 1024),
        p256dh: params.p256dh.slice(0, 256),
        auth: params.auth.slice(0, 128),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

async function dispatchCircleWebPush(params: {
  user: User;
  circle: FamilyCircle;
  senderDeviceId: string;
  targetDeviceId?: string;
  checkInId: string;
  kind: CheckInType;
  memberName: string;
  deviceName: string;
  message: string;
  lat: number;
  lng: number;
}): Promise<void> {
  const targetDeviceIds = params.targetDeviceId
    ? params.circle.deviceIds.filter(
        (id) =>
          id === params.targetDeviceId &&
          id !== params.senderDeviceId &&
          id !== params.user.uid
      )
    : params.circle.deviceIds.filter(
        (id) => id && id !== params.senderDeviceId && id !== params.user.uid
      );
  if (targetDeviceIds.length === 0) return;

  try {
    const snaps = await Promise.all(
      targetDeviceIds.map((id) =>
        getDoc(
          doc(db, 'circles', params.circle.circleId, 'pushSubscriptions', id)
        ).catch(() => null)
      )
    );

    const subscriptions = snaps
      .filter((s): s is NonNullable<typeof s> => Boolean(s && s.exists()))
      .map((s) => s.data() as PushSubscriptionDoc)
      .map((d) => ({
        endpoint: d.endpoint,
        p256dh: d.p256dh,
        auth: d.auth,
      }));

    if (subscriptions.length === 0) return;

    const idToken = await params.user.getIdToken();
    await fetch('/api/push/notify', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({
        kind: params.kind,
        checkInId: params.checkInId,
        deviceId: params.senderDeviceId,
        memberName: params.memberName,
        deviceName: params.deviceName,
        message: params.message,
        lat: params.lat,
        lng: params.lng,
        subscriptions,
      }),
    });
  } catch {
    // Non-blocking background push dispatch
  }
}

export async function acknowledgeDistressAlert(params: {
  circleId: string;
  checkInId: string;
  user: User;
  memberName: string;
}): Promise<void> {
  const path = `circles/${params.circleId}/checkIns/${params.checkInId}`;
  const cleanName = sanitizeText(
    params.memberName,
    BLUEPRINT_LIMITS.DISPLAY_NAME_MAX,
    'Familiar'
  );

  if (typeof navigator === 'undefined' || navigator.onLine !== false) {
    try {
      const restRes = await postFirestoreRestCommit(params.user, {
        writes: [
          {
            update: {
              name: getFirestoreDocName(path),
              fields: {
                acknowledgedByUid: { stringValue: params.user.uid },
                acknowledgedByName: { stringValue: cleanName },
              },
            },
            currentDocument: { exists: true },
            updateMask: {
              fieldPaths: ['acknowledgedByUid', 'acknowledgedByName'],
            },
            updateTransforms: [
              {
                fieldPath: 'acknowledgedAt',
                setToServerValue: 'REQUEST_TIME',
              },
            ],
          },
        ],
      });
      if (restRes.ok) {
        await Promise.race([
          signalCircleLastCheckIn(
            params.user,
            params.circleId,
            `ack_${params.checkInId}`
          ),
          new Promise<void>((resolve) => window.setTimeout(resolve, 1500)),
        ]);
        return;
      }
      if (restRes.status === 400 || restRes.status === 403) {
        handleFirestoreError(
          new Error(restRes.errorText || `Firestore HTTP ${restRes.status}`),
          OperationType.UPDATE,
          path
        );
      }
    } catch (restErr) {
      if (
        restErr instanceof Error &&
        restErr.message.startsWith('{"error":')
      ) {
        throw restErr;
      }
    }
  }

  try {
    await updateDoc(
      doc(db, 'circles', params.circleId, 'checkIns', params.checkInId),
      {
        acknowledgedByUid: params.user.uid,
        acknowledgedByName: cleanName,
        acknowledgedAt: serverTimestamp(),
      }
    );
    await Promise.race([
      signalCircleLastCheckIn(
        params.user,
        params.circleId,
        `ack_${params.checkInId}`
      ),
      new Promise<void>((resolve) => window.setTimeout(resolve, 1500)),
    ]);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function recordCircleMapLoad(
  circle: FamilyCircle,
  dateKey: string
): Promise<void> {
  if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(dateKey)) return;
  try {
    const circleRef = doc(db, 'circles', circle.circleId);
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(circleRef);
      if (!snap.exists()) return;
      const data = snap.data() as Partial<FamilyCircle>;
      const sameDay =
        data.mapUsageDate === dateKey && typeof data.mapUsageCount === 'number';
      tx.update(circleRef, {
        mapUsageDate: dateKey,
        mapUsageCount: sameDay ? (data.mapUsageCount as number) + 1 : 1,
        updatedAt: serverTimestamp(),
      });
    });
  } catch (error) {
    console.warn('Não foi possível registrar contador diário do mapa:', error);
  }
}

export async function recordCircleMapQuotaHit(
  circle: FamilyCircle,
  dateKey: string
): Promise<void> {
  if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(dateKey)) return;
  if (circle.mapQuotaHitDate === dateKey) return;
  try {
    await updateDoc(doc(db, 'circles', circle.circleId), {
      mapQuotaHitDate: dateKey,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    console.warn('Não foi possível registrar limite diário do mapa:', error);
  }
}
