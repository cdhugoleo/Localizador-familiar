import { Timestamp } from 'firebase/firestore';

export type MovementState = 'moving' | 'stationary' | 'paused';
export type SafeZoneCategory = 'home' | 'school' | 'work' | 'other';
export type CheckInType =
  | 'checkin'
  | 'attention'
  | 'zone_entry'
  | 'zone_exit'
  | 'location_request';

export const BLUEPRINT_LIMITS = {
  DISPLAY_NAME_MAX: 50,
  USER_NAME_MAX: 80,
  CIRCLE_NAME_MAX: 60,
  ROLE_LABEL_MAX: 30,
  DEVICE_NAME_MAX: 50,
  ADDRESS_LABEL_MAX: 140,
  SAFE_ZONE_NAME_MAX: 50,
  CHECKIN_MESSAGE_MAX: 160,
  PHONE_NUMBER_MAX: 20,
  MAX_MEMBERS: 15,
  MAX_DEVICES: 20,
  MAX_SAFE_ZONES: 20,
} as const;

export interface UserProfile {
  uid: string;
  displayName: string;
  email: string;
  circleId: string;
  consentGrantedAt?: Timestamp | null;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

export interface FamilyCircle {
  circleId: string;
  name: string;
  inviteCode: string;
  ownerId: string;
  memberUids: string[];
  deviceIds: string[];
  safeZoneIds: string[];
  mapUsageDate?: string;
  mapUsageCount?: number;
  mapQuotaHitDate?: string;
  lastCheckInId?: string;
  lastCheckInAt?: Timestamp;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

export interface CircleInvite {
  inviteCode: string;
  circleId: string;
  circleName: string;
  ownerId: string;
  createdAt: Timestamp;
}

export interface FamilyDevice {
  deviceId: string;
  circleId: string;
  ownerUid: string;
  joinedWithCode: string;
  displayName: string;
  roleLabel: string;
  deviceName: string;
  avatarColor: string;
  phoneNumber?: string;
  isSimulated: boolean;
  sharingEnabled: boolean;
  lat: number;
  lng: number;
  accuracy: number;
  batteryLevel: number;
  isCharging: boolean;
  speedKmh: number;
  movementState: MovementState;
  addressLabel: string;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

export interface SafeZone {
  zoneId: string;
  circleId: string;
  createdByUid: string;
  name: string;
  category: SafeZoneCategory;
  lat: number;
  lng: number;
  radiusMeters: number;
  color: string;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

export interface FamilyCheckIn {
  checkInId: string;
  circleId: string;
  authorUid: string;
  deviceId: string;
  memberName: string;
  deviceName: string;
  type: CheckInType;
  targetDeviceId?: string;
  message: string;
  lat: number;
  lng: number;
  circleMemberUids: string[];
  createdAt: Timestamp;
  acknowledgedByUid?: string;
  acknowledgedByName?: string;
  acknowledgedAt?: Timestamp;
}

export interface PushSubscriptionDoc {
  deviceId: string;
  circleId: string;
  ownerUid: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

export interface LatLngLiteral {
  lat: number;
  lng: number;
}
