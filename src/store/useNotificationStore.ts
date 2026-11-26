import { create } from 'zustand';
import {
  AppNotification,
  NotificationSchedule,
  NotificationRecurrenceRule,
  AutoNotificationEventType,
  NotificationAudienceGroup,
  UserProfile,
} from '../types';
import {
  db,
  collection,
  doc,
  query,
  orderBy,
  limit,
  onSnapshot,
  setDoc,
  deleteDoc,
  getDocs,
  serverTimestamp,
} from '../lib/firebase';
import {
  showDeviceNotification,
  requestDeviceNotificationPermission,
  getDeviceNotificationPermission,
  detectPlatform,
  PlatformType,
  syncDeviceRegistration,
  registerServiceWorker,
  playNotificationSound,
  syncScheduleToBackend,
  deleteScheduleFromBackend,
  clearBackendTestNotifications,
  scheduleNativeDailyReminder,
  scheduleNativeTimer,
  scheduleNativeRecurring,
  cancelNativeSchedule,
  syncAllSchedulesToNative,
  checkAndSyncNotificationPermission,
  testDeviceNotificationDelivery,
  setNotificationSoundEnabled,
  getApiBaseUrl,
  fetchWithTimeout,
} from '../services/notificationService';
export {
  playNotificationSound,
  isNotificationSoundEnabled,
  setNotificationSoundEnabled,
} from '../services/notificationService';
import {
  computeNextRecurrence,
  DEFAULT_AUTOMATIC_RULES,
  interpolateNotificationTemplate,
} from '../services/notificationSchedulerEngine';

export interface NotificationStoreState {
  notifications: AppNotification[];
  allGlobalBroadcasts: AppNotification[];
  schedules: NotificationSchedule[];
  archivedIds: string[];
  deletedIds: string[];
  readIds: string[];
  resolvedActions: Record<string, string>;
  unreadCount: number;
  isOpen: boolean;
  permission: NotificationPermission;
  platform: PlatformType;
  isLoading: boolean;
  soundEnabled: boolean;
  autoReadOnOpen: boolean;
  dailyReminderTime: string;
  categoryPreferences: {
    devotional: boolean;
    prayer: boolean;
    fellowship: boolean;
    broadcast: boolean;
  };
  selectedNotificationDetail: AppNotification | null;
  activeUid: string;
  userGroups: string[];
  outgoingQueueCount: number;

  initializeNotifications: () => () => void;
  bindUserContext: (profile: UserProfile | null) => void;
  flushOutgoingQueue: () => Promise<number>;

  openDrawer: () => void;
  closeDrawer: () => void;
  toggleSoundEnabled: (val?: boolean) => void;
  toggleAutoReadOnOpen: (val?: boolean) => void;
  setDailyReminderTime: (time: string) => void;
  toggleCategoryPreference: (
    category: 'devotional' | 'prayer' | 'fellowship' | 'broadcast',
    val?: boolean
  ) => void;
  openNotificationDetail: (notif: AppNotification | string) => void;
  closeNotificationDetail: () => void;
  clearArchivedNotifications: () => void;
  archiveAllRead: () => void;
  restoreAllArchived: () => void;
  requestPermission: () => Promise<NotificationPermission>;
  markAsRead: (id: string, read?: boolean) => void;
  markAllAsRead: () => void;
  archiveNotification: (id: string, archived: boolean) => void;
  resolveAction: (id: string, actionId: string, resolvedLabel: string) => void;
  triggerTestNotification: () => Promise<void>;
  clearTestNotifications: () => Promise<{ success: boolean; clearedCount: number }>;
  maxStoredAmount: number;
  setMaxStoredAmount: (max: number) => void;
  pruneOldNotifications: (
    customLimit?: number
  ) => Promise<{ success: boolean; prunedCount: number; preservedCount: number }>;
  deleteNotification: (id: string) => Promise<{ success: boolean }>;
  adminDeleteBroadcast: (id: string) => Promise<{ success: boolean }>;
  clearAllBroadcastHistory: () => Promise<{ success: boolean; clearedCount: number }>;
  broadcastNotification: (
    data: Omit<AppNotification, 'id' | 'createdAt'> & { id?: string }
  ) => Promise<{ success: boolean; queuedOffline?: boolean; error?: string }>;
  addPersonalNotification: (
    uid: string,
    data: Omit<AppNotification, 'id' | 'createdAt'> & { id?: string }
  ) => Promise<{ success: boolean }>;

  // Guaranteed Device Notification Delivery & Diagnostics
  pendingDeliveriesCount: number;
  showTroubleshooterModal: boolean;
  setShowTroubleshooterModal: (show: boolean) => void;
  checkAndSyncPermissions: () => Promise<NotificationPermission>;
  retryPendingDeliveries: () => Promise<{ delivered: number; remaining: number }>;
  testDeviceDelivery: () => Promise<{ success: boolean; message: string; diagnostic?: string }>;

  // Schedulers, Timers & Automatic Notification Actions
  addTimerTrigger: (data: {
    title: string;
    body: string;
    type?: AppNotification['type'];
    delayMinutes: number;
    scheduledAt?: string;
    devotionalId?: string;
    targetGroup?: NotificationAudienceGroup;
    targetUserIds?: string[];
    ttlHours?: number;
    createdBy?: string;
  }) => Promise<{ success: boolean; id?: string }>;

  addRecurringSchedule: (data: {
    title: string;
    body: string;
    type?: AppNotification['type'];
    recurrence: NotificationRecurrenceRule;
    devotionalId?: string;
    targetGroup?: NotificationAudienceGroup;
    targetUserIds?: string[];
    ttlHours?: number;
    createdBy?: string;
  }) => Promise<{ success: boolean; id?: string }>;

  addAutomaticRule: (data: {
    title: string;
    body: string;
    autoEventType: AutoNotificationEventType | string;
    type?: AppNotification['type'];
    timeOfDay?: string;
    enabled?: boolean;
    targetGroup?: NotificationAudienceGroup;
    ttlHours?: number;
    createdBy?: string;
  }) => Promise<{ success: boolean; id?: string }>;

  updateSchedule: (id: string, updates: Partial<NotificationSchedule>) => Promise<{ success: boolean }>;
  deleteSchedule: (id: string) => Promise<{ success: boolean }>;
  toggleScheduleEnabled: (id: string, enabled: boolean) => Promise<{ success: boolean }>;
  fireScheduleNow: (id: string) => Promise<{ success: boolean }>;
  triggerAutoNotification: (
    eventType: AutoNotificationEventType | string,
    context?: {
      title?: string;
      scripture?: string;
      streak?: number;
      name?: string;
      devotionalId?: string;
      uid?: string;
    }
  ) => Promise<{ success: boolean }>;
}

const STORAGE_KEY_READ_IDS_BASE = 'mdmi_read_notification_ids';
const STORAGE_KEY_ARCHIVED_IDS_BASE = 'mdmi_archived_notification_ids';
const STORAGE_KEY_DELETED_IDS_BASE = 'mdmi_deleted_notification_ids';
const STORAGE_KEY_RESOLVED_ACTIONS_BASE = 'mdmi_notification_resolved_actions';
const STORAGE_KEY_JOIN_WATERMARK_BASE = 'mdmi_notif_join_watermark';
const STORAGE_KEY_DORMANCY_CUTOFF_BASE = 'mdmi_notif_dormancy_cutoff';
const STORAGE_KEY_LAST_ACTIVE_BASE = 'mdmi_notif_last_active_at';
const STORAGE_KEY_PERSONAL_CACHE_BASE = 'mdmi_personal_notifications_cache';

const STORAGE_KEY_SCHEDULES = 'mdmi_notification_schedules_cache';
const STORAGE_KEY_SOUND_ENABLED = 'mdmi_notif_sound_enabled';
const STORAGE_KEY_AUTOREAD = 'mdmi_notif_autoread';
const STORAGE_KEY_REMINDER_TIME = 'mdmi_notif_reminder_time';
const STORAGE_KEY_CATEGORIES = 'mdmi_notif_categories';
const STORAGE_KEY_NOTIFICATIONS_CACHE = 'mdmi_notifications_cache';
const STORAGE_KEY_MAX_AMOUNT = 'mdmi_notification_max_amount';
const STORAGE_KEY_DELIVERED_IDS = 'mdmi_delivered_notif_ids';
const STORAGE_KEY_PENDING_QUEUE = 'mdmi_pending_delivery_queue';
const STORAGE_KEY_OUTGOING_BROADCASTS = 'mdmi_outgoing_broadcasts';
const STORAGE_KEY_FIRST_INSTALLED_AT = 'mdmi_first_installed_at';

export const DEFAULT_MAX_NOTIFICATIONS = 30;
const MAX_POPUP_ALERT_AGE_HOURS = 24;
const DORMANCY_THRESHOLD_MS = 24 * 60 * 60 * 1000;

function scopedKey(base: string, uid: string): string {
  return `${base}_u_${uid || 'guest'}`;
}

export function getOrSetFirstInstalledAt(): number {
  if (typeof window === 'undefined') return Date.now();
  try {
    const raw = localStorage.getItem(STORAGE_KEY_FIRST_INSTALLED_AT);
    if (raw) {
      const parsed = parseInt(raw, 10);
      if (!isNaN(parsed) && parsed > 0) return parsed;
    }
    const now = Date.now();
    localStorage.setItem(STORAGE_KEY_FIRST_INSTALLED_AT, now.toString());
    return now;
  } catch {
    return Date.now();
  }
}

function getStoredNumber(key: string): number | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const n = parseInt(raw, 10);
    return isNaN(n) || n <= 0 ? null : n;
  } catch {
    return null;
  }
}

function saveStoredNumber(key: string, val: number) {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(key, String(val));
  } catch {}
}

export interface PendingBroadcastDelivery {
  id: string;
  title: string;
  body: string;
  devotionalId?: string;
  type?: AppNotification['type'];
  createdAt: string;
  attempts: number;
  lastAttemptAt?: number;
}

interface OutgoingBroadcastItem {
  id: string;
  collectionPath: string;
  payload: Record<string, any>;
  serverPayload: Record<string, any>;
  createdAt: string;
}

function getStoredArray(key: string): string[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(key);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveStoredArray(key: string, items: string[]) {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(key, JSON.stringify(items));
  } catch {}
}

function getStoredRecord(key: string): Record<string, string> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = localStorage.getItem(key);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function saveStoredRecord(key: string, data: Record<string, string>) {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(key, JSON.stringify(data));
  } catch {}
}

function getStoredBoolean(key: string, defaultValue: boolean): boolean {
  if (typeof window === 'undefined') return defaultValue;
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return defaultValue;
    return raw === 'true';
  } catch {
    return defaultValue;
  }
}

function getStoredString(key: string, defaultValue: string): string {
  if (typeof window === 'undefined') return defaultValue;
  try {
    return localStorage.getItem(key) || defaultValue;
  } catch {
    return defaultValue;
  }
}

function getStoredMaxAmount(): number {
  const n = getStoredNumber(STORAGE_KEY_MAX_AMOUNT);
  return n ? Math.max(5, Math.min(200, n)) : DEFAULT_MAX_NOTIFICATIONS;
}

function getStoredCategories(): {
  devotional: boolean;
  prayer: boolean;
  fellowship: boolean;
  broadcast: boolean;
} {
  if (typeof window === 'undefined') {
    return { devotional: true, prayer: true, fellowship: true, broadcast: true };
  }
  try {
    const raw = localStorage.getItem(STORAGE_KEY_CATEGORIES);
    if (raw) return JSON.parse(raw);
  } catch {}
  return { devotional: true, prayer: true, fellowship: true, broadcast: true };
}

function getStoredSchedules(): NotificationSchedule[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(STORAGE_KEY_SCHEDULES);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveStoredSchedules(schedules: NotificationSchedule[]) {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(STORAGE_KEY_SCHEDULES, JSON.stringify(schedules));
  } catch {}
}

function getStoredNotifications(): AppNotification[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(STORAGE_KEY_NOTIFICATIONS_CACHE);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.filter((item) => item && item.id && !isTestNotificationItem(item));
    }
  } catch {}
  return [];
}

function saveStoredNotifications(notifications: AppNotification[], key = STORAGE_KEY_NOTIFICATIONS_CACHE) {
  if (typeof window === 'undefined') return;
  try {
    const clean = notifications.filter((item) => item && item.id && !isTestNotificationItem(item));
    localStorage.setItem(key, JSON.stringify(clean));
  } catch {}
}

function getOutgoingQueue(): OutgoingBroadcastItem[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(STORAGE_KEY_OUTGOING_BROADCASTS);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveOutgoingQueue(items: OutgoingBroadcastItem[]) {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(STORAGE_KEY_OUTGOING_BROADCASTS, JSON.stringify(items.slice(-50)));
  } catch {}
}

export function getStoredDeliveredIds(): Set<string> {
  return new Set(getStoredArray(STORAGE_KEY_DELIVERED_IDS));
}

export function recordDeliveredId(id: string) {
  if (!id) return;
  const current = getStoredArray(STORAGE_KEY_DELIVERED_IDS);
  if (!current.includes(id)) {
    const next = [...current, id];
    saveStoredArray(STORAGE_KEY_DELIVERED_IDS, next.slice(-250));
  }
}

export function getStoredPendingQueue(): PendingBroadcastDelivery[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(STORAGE_KEY_PENDING_QUEUE);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveStoredPendingQueue(queue: PendingBroadcastDelivery[]) {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(STORAGE_KEY_PENDING_QUEUE, JSON.stringify(queue));
  } catch {}
}

export async function flushPendingDeliveries(): Promise<{ delivered: number; remaining: number }> {
  const queue = getStoredPendingQueue();
  if (queue.length === 0) {
    return { delivered: 0, remaining: 0 };
  }

  const deliveredIds = getStoredDeliveredIds();
  const nextQueue: PendingBroadcastDelivery[] = [];
  let deliveredCount = 0;
  const now = Date.now();

  for (const item of queue) {
    if (deliveredIds.has(item.id)) {
      continue;
    }

    const itemCreatedTime = new Date(item.createdAt).getTime();
    if (now - itemCreatedTime > MAX_POPUP_ALERT_AGE_HOURS * 60 * 60 * 1000) {
      recordDeliveredId(item.id);
      continue;
    }

    try {
      const success = await showDeviceNotification(item.title, {
        body: item.body,
        tag: item.id,
        data: {
          id: item.id,
          notificationId: item.id,
          devotionalId: item.devotionalId,
          type: item.type || 'broadcast',
          title: item.title,
          body: item.body,
        },
        playSound: false,
      });

      if (success) {
        recordDeliveredId(item.id);
        deliveredCount++;
      } else {
        nextQueue.push({
          ...item,
          attempts: (item.attempts || 0) + 1,
          lastAttemptAt: now,
        });
      }
    } catch {
      nextQueue.push({
        ...item,
        attempts: (item.attempts || 0) + 1,
        lastAttemptAt: now,
      });
    }
  }

  saveStoredPendingQueue(nextQueue);
  return { delivered: deliveredCount, remaining: nextQueue.length };
}

export function deduplicateNotifications(items: AppNotification[]): AppNotification[] {
  const seenId = new Set<string>();
  const result: AppNotification[] = [];

  for (const n of items) {
    if (!n || !n.id || seenId.has(n.id)) continue;
    if (isTestNotificationItem(n)) continue;
    seenId.add(n.id);
    result.push(n);
  }

  return result;
}

export function deduplicateSchedules(items: NotificationSchedule[]): NotificationSchedule[] {
  const seen = new Set<string>();
  return items.filter((s) => {
    if (!s || !s.id || seen.has(s.id)) return false;
    seen.add(s.id);
    return true;
  });
}

export function isTestNotificationItem(n: AppNotification): boolean {
  if (!n || !n.id) return false;
  const idLower = (n.id || '').toLowerCase();
  const titleLower = (n.title || '').toLowerCase();
  const bodyLower = (n.body || '').toLowerCase();
  return (
    idLower.startsWith('test-') ||
    idLower.startsWith('test_') ||
    idLower.startsWith('mock-') ||
    titleLower.startsWith('test ') ||
    titleLower.startsWith('[test]') ||
    titleLower.startsWith('(test)') ||
    titleLower === 'test' ||
    titleLower.includes('test notification') ||
    bodyLower.includes('testing delivery verification')
  );
}

/** Race any Firestore write against a timeout so UI never hangs indefinitely on slow networks */
async function withNetworkTimeout<T>(promise: Promise<T>, ms = 6000): Promise<{ ok: boolean; value?: T }> {
  try {
    const val = await Promise.race([
      promise,
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('network_timeout')), ms)),
    ]);
    return { ok: true, value: val };
  } catch {
    return { ok: false };
  }
}

/** Derive individual group memberships for a disciple */
export function computeUserGroups(profile: UserProfile | null): string[] {
  const groups = new Set<string>(['all']);
  if (!profile) return Array.from(groups);

  if (profile.emailVerified) {
    groups.add('verified');
  } else if (!profile.isAnonymous) {
    groups.add('unverified');
  }

  if (profile.role === 'admin') {
    groups.add('admins');
  }

  const createdMs = profile.createdAt ? Date.parse(profile.createdAt) : NaN;
  if (!isNaN(createdMs) && Date.now() - createdMs <= 14 * 24 * 60 * 60 * 1000) {
    groups.add('new_disciples');
  }

  if ((profile.streakCount || 0) >= 3 || (profile.completedDevotionalsCount || 0) >= 1) {
    groups.add('active_readers');
  }

  if (profile.notificationGroup && profile.notificationGroup !== 'all') {
    groups.add(profile.notificationGroup);
  }

  return Array.from(groups);
}

function isCategoryAllowed(
  type: AppNotification['type'],
  prefs: { devotional: boolean; prayer: boolean; fellowship: boolean; broadcast: boolean }
): boolean {
  if (type === 'devotional' || type === 'daily' || type === 'study') return prefs.devotional !== false;
  if (type === 'prayer') return prefs.prayer !== false;
  if (type === 'fellowship' || type === 'comment') return prefs.fellowship !== false;
  return prefs.broadcast !== false;
}

// Module-level store caches & subscription handles
let rawGlobalBroadcastsCache: AppNotification[] = [];
let rawPersonalNotificationsCache: AppNotification[] = [];
let currentUserContext: UserProfile | null = null;
let currentJoinWatermarkMs = getOrSetFirstInstalledAt() - 5 * 60 * 1000;
let currentDormancyCutoffMs = 0;

let personalSubUnsub: (() => void) | null = null;
let metaSubUnsub: (() => void) | null = null;
let notifStorageListenerAttached = false;
let globalTickerInterval: any = null;
let metaSyncTimer: any = null;

export const useNotificationStore = create<NotificationStoreState>((set, get) => {
  const recomputeUserInbox = () => {
    const uid = get().activeUid || 'guest';
    const userGroups = get().userGroups || ['all'];
    const readSet = new Set(get().readIds);
    const archivedSet = new Set(get().archivedIds);
    const deletedSet = new Set(get().deletedIds);
    const catPrefs = get().categoryPreferences;
    const now = Date.now();

    const matchesUser = (n: AppNotification, isPersonalItem: boolean): boolean => {
      if (!n || !n.id || isTestNotificationItem(n)) return false;
      if (deletedSet.has(n.id)) return false;

      // Expiration filter
      if (n.expiresAt) {
        const expMs = Date.parse(n.expiresAt);
        if (!isNaN(expMs) && expMs <= now) return false;
      }

      if (isPersonalItem || n.isPersonal || n.targetUserId === uid) {
        if (n.targetUserId && n.targetUserId !== uid) return false;
        return true;
      }

      // Specific user targeting filter
      if (n.targetUserIds && n.targetUserIds.length > 0 && !n.targetUserIds.includes(uid)) {
        return false;
      }

      // Individual audience group targeting filter
      const grp = n.targetGroup || 'all';
      if (grp !== 'all' && grp !== 'personal' && !userGroups.includes(grp)) {
        return false;
      }

      // Category opt-out filter
      if (!isCategoryAllowed(n.type, catPrefs)) {
        return false;
      }

      const createdMs = Date.parse(n.createdAt);
      const isAlreadyRead = readSet.has(n.id) || Boolean(n.read);

      // New user rule: exclude notifications created before the user joined/installed
      if (!isNaN(createdMs) && createdMs < currentJoinWatermarkMs) {
        return false;
      }

      // Dormant/inactive user rule: exclude UNREAD broadcasts from before dormancy cutoff (older than 24h while inactive)
      if (!isAlreadyRead && currentDormancyCutoffMs > 0 && !isNaN(createdMs) && createdMs < currentDormancyCutoffMs) {
        return false;
      }

      return true;
    };

    const filteredPersonal = rawPersonalNotificationsCache
      .filter((n) => matchesUser(n, true))
      .map((n) => ({
        ...n,
        isPersonal: true,
        read: readSet.has(n.id) || Boolean(n.read),
      }));

    const filteredGlobal = rawGlobalBroadcastsCache
      .filter((n) => matchesUser(n, false))
      .map((n) => ({
        ...n,
        read: readSet.has(n.id),
      }));

    const combined = deduplicateNotifications([...filteredPersonal, ...filteredGlobal]);
    combined.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

    const maxAmount = Math.max(get().maxStoredAmount || DEFAULT_MAX_NOTIFICATIONS, 100);
    const sliced = combined.slice(0, maxAmount);
    saveStoredNotifications(sliced, scopedKey(STORAGE_KEY_NOTIFICATIONS_CACHE, uid));

    const unread = sliced.filter((n) => !n.read && !archivedSet.has(n.id)).length;
    set({
      notifications: sliced,
      unreadCount: unread,
      allGlobalBroadcasts: deduplicateNotifications(rawGlobalBroadcastsCache).sort(
        (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
      ),
    });
  };

  const persistUserMetaToFirestore = (uid: string) => {
    if (!uid || uid === 'guest' || uid.startsWith('guest_')) return;
    if (metaSyncTimer) clearTimeout(metaSyncTimer);
    metaSyncTimer = setTimeout(() => {
      const state = get();
      const metaRef = doc(db, 'users', uid, 'notificationMeta', 'state');
      setDoc(
        metaRef,
        {
          readIds: state.readIds.slice(-300),
          archivedIds: state.archivedIds.slice(-300),
          deletedIds: state.deletedIds.slice(-300),
          resolvedActions: state.resolvedActions,
          userGroup: state.userGroups[state.userGroups.length - 1] || 'all',
          joinWatermarkAt: new Date(currentJoinWatermarkMs).toISOString(),
          dormancyClearedBeforeAt:
            currentDormancyCutoffMs > 0 ? new Date(currentDormancyCutoffMs).toISOString() : null,
          lastActiveAt: new Date().toISOString(),
          updatedAt: serverTimestamp(),
        },
        { merge: true }
      ).catch(() => {});
    }, 350);
  };

  if (typeof window !== 'undefined' && !notifStorageListenerAttached) {
    notifStorageListenerAttached = true;
    window.addEventListener('storage', (e) => {
      const uid = get().activeUid || 'guest';
      if (e.key === scopedKey(STORAGE_KEY_READ_IDS_BASE, uid) && e.newValue) {
        try {
          const parsed = JSON.parse(e.newValue);
          if (Array.isArray(parsed)) {
            set({ readIds: parsed });
            recomputeUserInbox();
          }
        } catch {}
      } else if (e.key === scopedKey(STORAGE_KEY_ARCHIVED_IDS_BASE, uid) && e.newValue) {
        try {
          const parsed = JSON.parse(e.newValue);
          if (Array.isArray(parsed)) {
            set({ archivedIds: parsed });
            recomputeUserInbox();
          }
        } catch {}
      } else if (e.key === scopedKey(STORAGE_KEY_DELETED_IDS_BASE, uid) && e.newValue) {
        try {
          const parsed = JSON.parse(e.newValue);
          if (Array.isArray(parsed)) {
            set({ deletedIds: parsed });
            recomputeUserInbox();
          }
        } catch {}
      } else if (e.key === STORAGE_KEY_CATEGORIES && e.newValue) {
        try {
          const parsed = JSON.parse(e.newValue);
          if (parsed && typeof parsed === 'object') {
            set({ categoryPreferences: parsed });
            recomputeUserInbox();
          }
        } catch {}
      }
    });
  }

  const initialUid = 'guest';
  const initialReadArr = getStoredArray(scopedKey(STORAGE_KEY_READ_IDS_BASE, initialUid));
  const initialArchivedArr = getStoredArray(scopedKey(STORAGE_KEY_ARCHIVED_IDS_BASE, initialUid));
  const initialDeletedArr = getStoredArray(scopedKey(STORAGE_KEY_DELETED_IDS_BASE, initialUid));
  const initialCached = getStoredNotifications();

  return {
    notifications: initialCached,
    allGlobalBroadcasts: initialCached,
    schedules: getStoredSchedules(),
    archivedIds: initialArchivedArr,
    deletedIds: initialDeletedArr,
    readIds: initialReadArr,
    resolvedActions: getStoredRecord(scopedKey(STORAGE_KEY_RESOLVED_ACTIONS_BASE, initialUid)),
    unreadCount: 0,
    isOpen: false,
    permission: getDeviceNotificationPermission(),
    platform: detectPlatform(),
    isLoading: false,
    soundEnabled: getStoredBoolean(STORAGE_KEY_SOUND_ENABLED, true),
    autoReadOnOpen: getStoredBoolean(STORAGE_KEY_AUTOREAD, false),
    dailyReminderTime: getStoredString(STORAGE_KEY_REMINDER_TIME, '07:00'),
    categoryPreferences: getStoredCategories(),
    selectedNotificationDetail: null,
    activeUid: initialUid,
    userGroups: ['all'],
    outgoingQueueCount: getOutgoingQueue().length,
    maxStoredAmount: getStoredMaxAmount(),
    pendingDeliveriesCount: getStoredPendingQueue().length,
    showTroubleshooterModal: false,
    setShowTroubleshooterModal: (show: boolean) => set({ showTroubleshooterModal: show }),

    bindUserContext: (profile: UserProfile | null) => {
      const uid = profile?.uid || 'guest';
      const groups = computeUserGroups(profile);
      currentUserContext = profile;

      const primaryGroup =
        profile?.notificationGroup ||
        (profile?.role === 'admin'
          ? 'admins'
          : profile?.emailVerified
          ? 'verified'
          : 'all');
      if (typeof window !== 'undefined') {
        try {
          localStorage.setItem('mdmi_user_notif_group', primaryGroup);
        } catch {}
      }

      const now = Date.now();
      const firstInstalled = getOrSetFirstInstalledAt();
      const userCreatedMs = profile?.createdAt ? Date.parse(profile.createdAt) : NaN;
      const storedWatermark = getStoredNumber(scopedKey(STORAGE_KEY_JOIN_WATERMARK_BASE, uid));
      const baseWatermark = !isNaN(userCreatedMs)
        ? Math.max(userCreatedMs, firstInstalled) - 5 * 60 * 1000
        : firstInstalled - 5 * 60 * 1000;
      currentJoinWatermarkMs = storedWatermark
        ? Math.max(storedWatermark, !isNaN(userCreatedMs) ? userCreatedMs - 5 * 60 * 1000 : storedWatermark)
        : baseWatermark;
      saveStoredNumber(scopedKey(STORAGE_KEY_JOIN_WATERMARK_BASE, uid), currentJoinWatermarkMs);

      // Compute dormancy cutoff BEFORE overwriting lastActiveAt
      const prevLastActive =
        getStoredNumber(scopedKey(STORAGE_KEY_LAST_ACTIVE_BASE, uid)) ||
        (profile?.lastActiveAt ? Date.parse(profile.lastActiveAt) : null);
      const existingDormancy = getStoredNumber(scopedKey(STORAGE_KEY_DORMANCY_CUTOFF_BASE, uid)) || 0;

      if (prevLastActive && !isNaN(prevLastActive) && now - prevLastActive > DORMANCY_THRESHOLD_MS) {
        currentDormancyCutoffMs = Math.max(existingDormancy, now - DORMANCY_THRESHOLD_MS);
        saveStoredNumber(scopedKey(STORAGE_KEY_DORMANCY_CUTOFF_BASE, uid), currentDormancyCutoffMs);
      } else {
        currentDormancyCutoffMs = existingDormancy;
      }
      saveStoredNumber(scopedKey(STORAGE_KEY_LAST_ACTIVE_BASE, uid), now);

      const readIds = getStoredArray(scopedKey(STORAGE_KEY_READ_IDS_BASE, uid));
      const archivedIds = getStoredArray(scopedKey(STORAGE_KEY_ARCHIVED_IDS_BASE, uid));
      const deletedIds = getStoredArray(scopedKey(STORAGE_KEY_DELETED_IDS_BASE, uid));
      const resolvedActions = getStoredRecord(scopedKey(STORAGE_KEY_RESOLVED_ACTIONS_BASE, uid));

      try {
        const cachedPersonalRaw = localStorage.getItem(scopedKey(STORAGE_KEY_PERSONAL_CACHE_BASE, uid));
        rawPersonalNotificationsCache = cachedPersonalRaw ? JSON.parse(cachedPersonalRaw) : [];
      } catch {
        rawPersonalNotificationsCache = [];
      }

      set({
        activeUid: uid,
        userGroups: groups,
        readIds,
        archivedIds,
        deletedIds,
        resolvedActions,
      });

      recomputeUserInbox();

      // Re-attach user-specific Firestore subcollection listeners for authenticated users
      if (personalSubUnsub) {
        personalSubUnsub();
        personalSubUnsub = null;
      }
      if (metaSubUnsub) {
        metaSubUnsub();
        metaSubUnsub = null;
      }

      if (profile && !profile.isAnonymous && uid !== 'guest' && !uid.startsWith('guest_')) {
        try {
          personalSubUnsub = onSnapshot(
            query(
              collection(db, 'users', uid, 'notifications'),
              orderBy('createdAt', 'desc'),
              limit(50)
            ),
            (snap) => {
              rawPersonalNotificationsCache = snap.docs.map((d) => {
                const data = d.data();
                return {
                  id: d.id,
                  title: interpolateNotificationTemplate(data.title || ''),
                  body: interpolateNotificationTemplate(data.body || ''),
                  type: data.type || 'broadcast',
                  devotionalId: data.devotionalId,
                  createdBy: data.createdBy || 'Ministry Overseer',
                  createdAt: data.createdAt?.toDate
                    ? data.createdAt.toDate().toISOString()
                    : data.createdAt || new Date().toISOString(),
                  read: Boolean(data.read),
                  targetGroup: 'personal',
                  targetUserId: uid,
                  expiresAt: data.expiresAt || null,
                  isPersonal: true,
                };
              });
              try {
                localStorage.setItem(
                  scopedKey(STORAGE_KEY_PERSONAL_CACHE_BASE, uid),
                  JSON.stringify(rawPersonalNotificationsCache)
                );
              } catch {}
              recomputeUserInbox();
            },
            () => {}
          );
        } catch {}

        try {
          metaSubUnsub = onSnapshot(
            doc(db, 'users', uid, 'notificationMeta', 'state'),
            (docSnap) => {
              if (!docSnap.exists()) return;
              const data = docSnap.data();
              const mergedRead = Array.from(
                new Set([...get().readIds, ...(Array.isArray(data.readIds) ? data.readIds : [])])
              );
              const mergedArchived = Array.from(
                new Set([
                  ...get().archivedIds,
                  ...(Array.isArray(data.archivedIds) ? data.archivedIds : []),
                ])
              );
              const mergedDeleted = Array.from(
                new Set([
                  ...get().deletedIds,
                  ...(Array.isArray(data.deletedIds) ? data.deletedIds : []),
                ])
              );
              const mergedResolved = {
                ...(data.resolvedActions || {}),
                ...get().resolvedActions,
              };

              if (data.joinWatermarkAt) {
                const wm = Date.parse(data.joinWatermarkAt);
                if (!isNaN(wm) && wm > currentJoinWatermarkMs) {
                  currentJoinWatermarkMs = wm;
                  saveStoredNumber(scopedKey(STORAGE_KEY_JOIN_WATERMARK_BASE, uid), wm);
                }
              }
              if (data.dormancyClearedBeforeAt) {
                const dc = Date.parse(data.dormancyClearedBeforeAt);
                if (!isNaN(dc) && dc > currentDormancyCutoffMs) {
                  currentDormancyCutoffMs = dc;
                  saveStoredNumber(scopedKey(STORAGE_KEY_DORMANCY_CUTOFF_BASE, uid), dc);
                }
              }

              saveStoredArray(scopedKey(STORAGE_KEY_READ_IDS_BASE, uid), mergedRead);
              saveStoredArray(scopedKey(STORAGE_KEY_ARCHIVED_IDS_BASE, uid), mergedArchived);
              saveStoredArray(scopedKey(STORAGE_KEY_DELETED_IDS_BASE, uid), mergedDeleted);
              saveStoredRecord(scopedKey(STORAGE_KEY_RESOLVED_ACTIONS_BASE, uid), mergedResolved);

              set({
                readIds: mergedRead,
                archivedIds: mergedArchived,
                deletedIds: mergedDeleted,
                resolvedActions: mergedResolved,
              });
              recomputeUserInbox();
            },
            () => {}
          );
        } catch {}

        // Update device token metadata cleanly if permission already granted
        const perm = get().permission;
        if (perm === 'granted') {
          syncDeviceRegistration('granted', uid, undefined, {
            userGroup: primaryGroup,
            emailVerified: Boolean(profile.emailVerified),
            isAdmin: profile.role === 'admin',
          }).catch(() => {});
        }
      }
    },

    flushOutgoingQueue: async () => {
      const queue = getOutgoingQueue();
      if (queue.length === 0) return 0;

      const remaining: OutgoingBroadcastItem[] = [];
      let flushed = 0;

      for (const entry of queue) {
        const parts = entry.collectionPath.split('/');
        const targetRef =
          parts.length === 3
            ? doc(db, parts[0], parts[1], parts[2], entry.id)
            : doc(db, entry.collectionPath, entry.id);

        const fsRes = await withNetworkTimeout(
          setDoc(targetRef, { ...entry.payload, createdAt: serverTimestamp() }, { merge: true }),
          6000
        );
        const baseUrl = getApiBaseUrl();
        const apiOk = await fetchWithTimeout(
          `${baseUrl}/api/notifications/broadcast`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: entry.id, ...entry.serverPayload }),
          },
          7000
        )
          .then((r) => r.ok)
          .catch(() => false);

        if (fsRes.ok || apiOk) {
          flushed++;
        } else {
          remaining.push(entry);
        }
      }

      saveOutgoingQueue(remaining);
      set({ outgoingQueueCount: remaining.length });
      return flushed;
    },

    checkAndSyncPermissions: async () => {
      const uid = get().activeUid;
      const profile = currentUserContext;
      const perm = await checkAndSyncNotificationPermission(
        uid !== 'guest' ? uid : undefined,
        profile
          ? {
              userGroup: profile.notificationGroup || (profile.role === 'admin' ? 'admins' : 'all'),
              emailVerified: Boolean(profile.emailVerified),
              isAdmin: profile.role === 'admin',
            }
          : undefined
      );
      set({ permission: perm });
      if (perm === 'granted') {
        const res = await flushPendingDeliveries();
        set({ pendingDeliveriesCount: res.remaining });
      }
      return perm;
    },

    retryPendingDeliveries: async () => {
      await get().flushOutgoingQueue().catch(() => {});
      const res = await flushPendingDeliveries();
      set({ pendingDeliveriesCount: res.remaining });
      return res;
    },

    testDeviceDelivery: async () => {
      const res = await testDeviceNotificationDelivery();
      if (!res.success && res.diagnostic) {
        set({ showTroubleshooterModal: true });
      }
      return res;
    },

    setMaxStoredAmount: (max: number) => {
      const val = Math.max(5, Math.min(200, max));
      saveStoredNumber(STORAGE_KEY_MAX_AMOUNT, val);
      set({ maxStoredAmount: val });
      get().pruneOldNotifications(val);
    },

    openDrawer: () => set({ isOpen: true }),
    closeDrawer: () => set({ isOpen: false }),

    toggleCategoryPreference: (category, val) => {
      const current = get().categoryPreferences;
      const nextVal = val !== undefined ? val : !current[category];
      const updated = { ...current, [category]: nextVal };
      try {
        localStorage.setItem(STORAGE_KEY_CATEGORIES, JSON.stringify(updated));
      } catch {}
      set({ categoryPreferences: updated });
      recomputeUserInbox();
    },

    openNotificationDetail: (notifOrId) => {
      if (!notifOrId) return;
      if (typeof notifOrId === 'string') {
        const found = get().notifications.find((n) => n.id === notifOrId) || null;
        set({ selectedNotificationDetail: found });
        if (found) get().markAsRead(found.id, true);
      } else {
        set({ selectedNotificationDetail: notifOrId });
        if (notifOrId?.id) get().markAsRead(notifOrId.id, true);
      }
    },

    closeNotificationDetail: () => set({ selectedNotificationDetail: null }),

    archiveAllRead: () => {
      const uid = get().activeUid || 'guest';
      const readSet = new Set(get().readIds);
      const readVisible = get()
        .notifications.filter((n) => n.read || readSet.has(n.id))
        .map((n) => n.id);
      const nextArchived = Array.from(new Set([...get().archivedIds, ...readVisible]));
      saveStoredArray(scopedKey(STORAGE_KEY_ARCHIVED_IDS_BASE, uid), nextArchived);
      set({ archivedIds: nextArchived });
      recomputeUserInbox();
      persistUserMetaToFirestore(uid);
    },

    restoreAllArchived: () => {
      const uid = get().activeUid || 'guest';
      saveStoredArray(scopedKey(STORAGE_KEY_ARCHIVED_IDS_BASE, uid), []);
      set({ archivedIds: [] });
      recomputeUserInbox();
      persistUserMetaToFirestore(uid);
    },

    toggleSoundEnabled: (val) => {
      const next = val !== undefined ? val : !get().soundEnabled;
      try {
        localStorage.setItem(STORAGE_KEY_SOUND_ENABLED, String(next));
      } catch {}
      setNotificationSoundEnabled(next);
      set({ soundEnabled: next });
      if (next) playNotificationSound(true);
    },

    toggleAutoReadOnOpen: (val) => {
      const next = val !== undefined ? val : !get().autoReadOnOpen;
      try {
        localStorage.setItem(STORAGE_KEY_AUTOREAD, String(next));
      } catch {}
      set({ autoReadOnOpen: next });
    },

    setDailyReminderTime: (time) => {
      try {
        localStorage.setItem(STORAGE_KEY_REMINDER_TIME, time);
        scheduleNativeDailyReminder(time).catch(() => {});
      } catch {}
      set({ dailyReminderTime: time });
    },

    clearArchivedNotifications: () => {
      const uid = get().activeUid || 'guest';
      const archivedSet = new Set(get().archivedIds);
      const nextDeleted = Array.from(new Set([...get().deletedIds, ...Array.from(archivedSet)]));
      saveStoredArray(scopedKey(STORAGE_KEY_DELETED_IDS_BASE, uid), nextDeleted);
      saveStoredArray(scopedKey(STORAGE_KEY_ARCHIVED_IDS_BASE, uid), []);
      set({ archivedIds: [], deletedIds: nextDeleted });
      recomputeUserInbox();
      persistUserMetaToFirestore(uid);
    },

    requestPermission: async () => {
      const uid = get().activeUid;
      const perm = await requestDeviceNotificationPermission(uid !== 'guest' ? uid : undefined);
      set({ permission: perm });
      if (perm === 'granted') {
        showDeviceNotification('Notifications Enabled', {
          body: "You'll receive daily devotional alerts and ministry announcements.",
        });
        playNotificationSound();
        const res = await flushPendingDeliveries();
        set({ pendingDeliveriesCount: res.remaining });
      } else if (perm === 'denied') {
        set({ showTroubleshooterModal: true });
      }
      return perm;
    },

    // Individual-only read state (NEVER mutates shared global /notifications docs)
    markAsRead: (id: string, read = true) => {
      const uid = get().activeUid || 'guest';
      const currentRead = get().readIds;
      const nextRead = read
        ? Array.from(new Set([...currentRead, id]))
        : currentRead.filter((item) => item !== id);
      saveStoredArray(scopedKey(STORAGE_KEY_READ_IDS_BASE, uid), nextRead);
      set({ readIds: nextRead });
      recomputeUserInbox();
      persistUserMetaToFirestore(uid);

      if (
        uid !== 'guest' &&
        !uid.startsWith('guest_') &&
        rawPersonalNotificationsCache.some((p) => p.id === id)
      ) {
        setDoc(doc(db, 'users', uid, 'notifications', id), { read }, { merge: true }).catch(() => {});
      }
    },

    markAllAsRead: () => {
      const uid = get().activeUid || 'guest';
      const visibleIds = get().notifications.map((n) => n.id);
      const nextRead = Array.from(new Set([...get().readIds, ...visibleIds]));
      saveStoredArray(scopedKey(STORAGE_KEY_READ_IDS_BASE, uid), nextRead);
      set({ readIds: nextRead });
      recomputeUserInbox();
      persistUserMetaToFirestore(uid);

      if (uid !== 'guest' && !uid.startsWith('guest_')) {
        rawPersonalNotificationsCache.forEach((p) => {
          setDoc(doc(db, 'users', uid, 'notifications', p.id), { read: true }, { merge: true }).catch(
            () => {}
          );
        });
      }
    },

    // Individual-only inbox pruning (hides excess old alerts locally for this user without deleting global docs)
    pruneOldNotifications: async (customLimit?: number) => {
      const uid = get().activeUid || 'guest';
      const max = customLimit || get().maxStoredAmount || DEFAULT_MAX_NOTIFICATIONS;
      const current = [...get().notifications].sort(
        (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
      );
      if (current.length <= max) {
        return { success: true, prunedCount: 0, preservedCount: current.length };
      }

      const toHide = current.slice(max);
      const hideIds = toHide.map((d) => d.id);
      const nextDeleted = Array.from(new Set([...get().deletedIds, ...hideIds]));
      saveStoredArray(scopedKey(STORAGE_KEY_DELETED_IDS_BASE, uid), nextDeleted);
      set({ deletedIds: nextDeleted });
      recomputeUserInbox();
      persistUserMetaToFirestore(uid);

      return {
        success: true,
        prunedCount: toHide.length,
        preservedCount: current.length - toHide.length,
      };
    },

    archiveNotification: (id: string, archived: boolean) => {
      const uid = get().activeUid || 'guest';
      const currentArchived = get().archivedIds;
      const next = archived
        ? Array.from(new Set([...currentArchived, id]))
        : currentArchived.filter((item) => item !== id);
      saveStoredArray(scopedKey(STORAGE_KEY_ARCHIVED_IDS_BASE, uid), next);
      set({ archivedIds: next });
      recomputeUserInbox();
      persistUserMetaToFirestore(uid);
    },

    resolveAction: (id: string, _actionId: string, resolvedLabel: string) => {
      const uid = get().activeUid || 'guest';
      const records = { ...get().resolvedActions, [id]: resolvedLabel };
      saveStoredRecord(scopedKey(STORAGE_KEY_RESOLVED_ACTIONS_BASE, uid), records);
      set({ resolvedActions: records });
      persistUserMetaToFirestore(uid);
    },

    triggerTestNotification: async () => {
      playNotificationSound();
    },

    clearTestNotifications: async () => {
      const uid = get().activeUid || 'guest';
      const testIds = new Set<string>();
      get().notifications.forEach((n) => {
        if (isTestNotificationItem(n)) testIds.add(n.id);
      });

      const nextDeleted = Array.from(new Set([...get().deletedIds, ...Array.from(testIds)]));
      saveStoredArray(scopedKey(STORAGE_KEY_DELETED_IDS_BASE, uid), nextDeleted);
      set({ deletedIds: nextDeleted });
      recomputeUserInbox();
      persistUserMetaToFirestore(uid);

      clearBackendTestNotifications().catch(() => {});
      return { success: true, clearedCount: testIds.size };
    },

    // Individual delete: removes personal notifications OR hides global broadcasts strictly for this user
    deleteNotification: async (id: string) => {
      const uid = get().activeUid || 'guest';
      const isPersonal = rawPersonalNotificationsCache.some((p) => p.id === id);
      if (isPersonal && uid !== 'guest' && !uid.startsWith('guest_')) {
        deleteDoc(doc(db, 'users', uid, 'notifications', id)).catch(() => {});
        rawPersonalNotificationsCache = rawPersonalNotificationsCache.filter((p) => p.id !== id);
      }

      const nextDeleted = Array.from(new Set([...get().deletedIds, id]));
      saveStoredArray(scopedKey(STORAGE_KEY_DELETED_IDS_BASE, uid), nextDeleted);
      set({ deletedIds: nextDeleted });
      recomputeUserInbox();
      persistUserMetaToFirestore(uid);

      return { success: true };
    },

    // Admin delete: deletes a global broadcast from /notifications
    adminDeleteBroadcast: async (id: string) => {
      try {
        rawGlobalBroadcastsCache = rawGlobalBroadcastsCache.filter((n) => n.id !== id);
        recomputeUserInbox();
        await withNetworkTimeout(deleteDoc(doc(db, 'notifications', id)), 6000);
        return { success: true };
      } catch {
        return { success: false };
      }
    },

    clearAllBroadcastHistory: async () => {
      const globals = [...rawGlobalBroadcastsCache];
      rawGlobalBroadcastsCache = [];
      recomputeUserInbox();

      try {
        const snap = await getDocs(collection(db, 'notifications'));
        await Promise.all(
          snap.docs.map((d) => deleteDoc(doc(db, 'notifications', d.id)).catch(() => {}))
        );
      } catch {}

      await Promise.all(
        globals.map((n) => deleteDoc(doc(db, 'notifications', n.id)).catch(() => {}))
      );
      await clearBackendTestNotifications().catch(() => {});
      return { success: true, clearedCount: Math.max(globals.length, 1) };
    },

    addPersonalNotification: async (uid, data) => {
      if (!uid || uid === 'guest' || uid.startsWith('guest_')) {
        return { success: false };
      }
      const id = data.id || `pers_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const formattedTitle = interpolateNotificationTemplate(data.title);
      const formattedBody = interpolateNotificationTemplate(data.body);
      const nowIso = new Date().toISOString();
      const ttlHours = data.ttlHours || 72;
      const expiresAt =
        data.expiresAt || new Date(Date.now() + ttlHours * 3600 * 1000).toISOString();

      const newNotif: AppNotification = {
        ...data,
        id,
        title: formattedTitle,
        body: formattedBody,
        targetGroup: 'personal',
        targetUserId: uid,
        isPersonal: true,
        expiresAt,
        createdAt: nowIso,
        read: false,
      };

      rawPersonalNotificationsCache = deduplicateNotifications([
        newNotif,
        ...rawPersonalNotificationsCache,
      ]);
      recomputeUserInbox();
      recordDeliveredId(id);

      showDeviceNotification(formattedTitle, {
        body: formattedBody,
        tag: id,
        data: { id, notificationId: id, devotionalId: data.devotionalId || null, type: data.type },
        playSound: true,
      });

      const payload = {
        title: formattedTitle,
        body: formattedBody,
        type: data.type || 'broadcast',
        devotionalId: data.devotionalId || null,
        createdBy: data.createdBy || 'MDMI Ministry',
        targetGroup: 'personal',
        targetUserId: uid,
        expiresAt,
        isPersonal: true,
        read: false,
        createdAt: serverTimestamp(),
      };

      const fsRes = await withNetworkTimeout(
        setDoc(doc(db, 'users', uid, 'notifications', id), payload, { merge: true }),
        6000
      );

      if (!fsRes.ok) {
        const q = getOutgoingQueue();
        q.push({
          id,
          collectionPath: `users/${uid}/notifications`,
          payload,
          serverPayload: { ...payload, targetUserId: uid },
          createdAt: nowIso,
        });
        saveOutgoingQueue(q);
        set({ outgoingQueueCount: q.length });
      }

      return { success: true };
    },

    broadcastNotification: async (data) => {
      const formattedTitle = interpolateNotificationTemplate(data.title);
      const formattedBody = interpolateNotificationTemplate(data.body);
      const nowIso = new Date().toISOString();
      const targetGroup: NotificationAudienceGroup = data.targetGroup || 'all';
      const ttlHours = data.ttlHours !== undefined ? data.ttlHours : 72;
      const expiresAt =
        data.expiresAt !== undefined
          ? data.expiresAt
          : ttlHours && ttlHours > 0
          ? new Date(Date.now() + ttlHours * 3600 * 1000).toISOString()
          : null;

      const docId =
        data.id || `bcast_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      recordDeliveredId(docId);

      // Personal dispatch if targetUserId is given
      if (data.targetUserId) {
        return get().addPersonalNotification(data.targetUserId, {
          ...data,
          id: docId,
          title: formattedTitle,
          body: formattedBody,
        });
      }

      const newNotif: AppNotification = {
        ...data,
        id: docId,
        title: formattedTitle,
        body: formattedBody,
        type: data.type || 'broadcast',
        devotionalId: data.devotionalId || undefined,
        createdBy: data.createdBy || 'Ministry Overseer',
        targetGroup,
        targetUserIds: data.targetUserIds,
        expiresAt,
        ttlHours,
        createdAt: nowIso,
        read: false,
      };

      // Optimistic local inbox update so slow networks never stall UI
      rawGlobalBroadcastsCache = deduplicateNotifications([newNotif, ...rawGlobalBroadcastsCache]);
      recomputeUserInbox();

      // Local device alert + chime if current user belongs to audience
      const myGroups = get().userGroups || ['all'];
      if (targetGroup === 'all' || myGroups.includes(targetGroup)) {
        showDeviceNotification(formattedTitle, {
          body: formattedBody,
          tag: docId,
          data: {
            id: docId,
            notificationId: docId,
            devotionalId: data.devotionalId || null,
            type: data.type || 'broadcast',
            title: formattedTitle,
            body: formattedBody,
            createdBy: data.createdBy || 'Ministry Overseer',
          },
          playSound: true,
        });
      }

      const firestorePayload: Record<string, any> = {
        title: formattedTitle,
        body: formattedBody,
        type: data.type || 'broadcast',
        devotionalId: data.devotionalId || null,
        createdBy: data.createdBy || 'Ministry Overseer',
        targetGroup,
        targetUserIds: data.targetUserIds || null,
        expiresAt,
        ttlHours: ttlHours || null,
        sourceScheduleId: data.sourceScheduleId || null,
        createdAt: serverTimestamp(),
      };

      const serverPayload = {
        id: docId,
        title: formattedTitle,
        body: formattedBody,
        type: data.type || 'broadcast',
        devotionalId: data.devotionalId || null,
        createdBy: data.createdBy || 'Ministry Overseer',
        targetGroup,
        targetUserIds: data.targetUserIds,
        expiresAt,
        ttlHours,
      };

      // Bounded write to Firestore & backend API (prevents "Dispatching..." hang on slow networks)
      const [fsRes, apiRes] = await Promise.all([
        withNetworkTimeout(
          setDoc(doc(db, 'notifications', docId), firestorePayload, { merge: false }),
          6000
        ),
        fetchWithTimeout(
          `${getApiBaseUrl()}/api/notifications/broadcast`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(serverPayload),
          },
          8000
        )
          .then((r) => ({ ok: r.ok }))
          .catch(() => ({ ok: false })),
      ]);

      if (!fsRes.ok && !apiRes.ok) {
        const q = getOutgoingQueue();
        q.push({
          id: docId,
          collectionPath: 'notifications',
          payload: firestorePayload,
          serverPayload,
          createdAt: nowIso,
        });
        saveOutgoingQueue(q);
        set({ outgoingQueueCount: q.length });
        return { success: true, queuedOffline: true };
      }

      return { success: true };
    },

    // -------------------------------------------------------------
    // Notification Schedulers: Timer Triggers, Recurring & Auto Rules
    // -------------------------------------------------------------
    addTimerTrigger: async (data) => {
      try {
        const scheduledMoment = data.scheduledAt
          ? new Date(data.scheduledAt)
          : new Date(Date.now() + Math.max(1, data.delayMinutes) * 60 * 1000);
        const assignedId = `timer_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

        const fullSchedule: NotificationSchedule = {
          id: assignedId,
          title: data.title,
          body: data.body,
          type: data.type || 'broadcast',
          triggerType: 'timer',
          status: 'active',
          enabled: true,
          delayMinutes: data.delayMinutes,
          scheduledAt: scheduledMoment.toISOString(),
          devotionalId: data.devotionalId || null,
          targetGroup: data.targetGroup || 'all',
          targetUserIds: data.targetUserIds,
          ttlHours: data.ttlHours || 24,
          triggerCount: 0,
          createdAt: new Date().toISOString(),
          createdBy: data.createdBy || 'Ministry Overseer',
        };

        set((state) => {
          const updated = deduplicateSchedules([fullSchedule, ...state.schedules]);
          saveStoredSchedules(updated);
          return { schedules: updated };
        });

        await Promise.allSettled([
          withNetworkTimeout(
            setDoc(doc(db, 'notificationSchedules', assignedId), {
              ...fullSchedule,
              createdAt: serverTimestamp(),
            }),
            6000
          ),
          syncScheduleToBackend(fullSchedule),
          scheduleNativeTimer(assignedId, data.title, data.body, scheduledMoment, {
            devotionalId: data.devotionalId,
            type: data.type || 'broadcast',
          }),
        ]);

        return { success: true, id: assignedId };
      } catch (err) {
        console.warn('Error adding timer trigger:', err);
        return { success: false };
      }
    },

    addRecurringSchedule: async (data) => {
      try {
        const nextTrigger = computeNextRecurrence(data.recurrence, new Date());
        const assignedId = `recurring_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

        const fullSchedule: NotificationSchedule = {
          id: assignedId,
          title: data.title,
          body: data.body,
          type: data.type || 'daily',
          triggerType: 'recurring',
          status: 'active',
          enabled: true,
          recurrence: data.recurrence,
          nextTriggerAt: nextTrigger.toISOString(),
          devotionalId: data.devotionalId || null,
          targetGroup: data.targetGroup || 'all',
          targetUserIds: data.targetUserIds,
          ttlHours: data.ttlHours || 24,
          triggerCount: 0,
          createdAt: new Date().toISOString(),
          createdBy: data.createdBy || 'Ministry Overseer',
        };

        set((state) => {
          const updated = deduplicateSchedules([fullSchedule, ...state.schedules]);
          saveStoredSchedules(updated);
          return { schedules: updated };
        });

        await Promise.allSettled([
          withNetworkTimeout(
            setDoc(doc(db, 'notificationSchedules', assignedId), {
              ...fullSchedule,
              createdAt: serverTimestamp(),
            }),
            6000
          ),
          syncScheduleToBackend(fullSchedule),
          scheduleNativeRecurring(assignedId, data.title, data.body, data.recurrence, {
            devotionalId: data.devotionalId,
            type: data.type || 'daily',
          }),
        ]);

        return { success: true, id: assignedId };
      } catch (err) {
        console.warn('Error adding recurring schedule:', err);
        return { success: false };
      }
    },

    addAutomaticRule: async (data) => {
      try {
        const assignedId = `custom_auto_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        const recurrence: NotificationRecurrenceRule | undefined = data.timeOfDay
          ? { frequency: 'daily', timeOfDay: data.timeOfDay, timezone: 'user_local' }
          : undefined;
        const nextTriggerAt = recurrence
          ? computeNextRecurrence(recurrence, new Date()).toISOString()
          : null;

        const fullSchedule: NotificationSchedule = {
          id: assignedId,
          title: data.title,
          body: data.body,
          type: data.type || 'devotional',
          triggerType: 'auto_event',
          status: data.enabled !== false ? 'active' : 'paused',
          enabled: data.enabled !== false,
          autoEventType: data.autoEventType,
          recurrence,
          nextTriggerAt,
          devotionalId: null,
          targetGroup: data.targetGroup || 'all',
          ttlHours: data.ttlHours || 24,
          triggerCount: 0,
          createdAt: new Date().toISOString(),
          createdBy: data.createdBy || 'Ministry Overseer',
        };

        set((state) => {
          const updated = deduplicateSchedules([fullSchedule, ...state.schedules]);
          saveStoredSchedules(updated);
          return { schedules: updated };
        });

        await Promise.allSettled([
          withNetworkTimeout(
            setDoc(doc(db, 'notificationSchedules', assignedId), {
              ...fullSchedule,
              createdAt: serverTimestamp(),
            }),
            6000
          ),
          syncScheduleToBackend(fullSchedule),
          ...(recurrence && fullSchedule.enabled
            ? [
                scheduleNativeRecurring(assignedId, data.title, data.body, recurrence, {
                  type: data.type || 'devotional',
                  autoEventType: data.autoEventType,
                }),
              ]
            : []),
        ]);

        return { success: true, id: assignedId };
      } catch (err) {
        console.warn('Error adding automatic notification rule:', err);
        return { success: false };
      }
    },

    updateSchedule: async (id, updates) => {
      try {
        set((state) => {
          const updated = state.schedules.map((s) => (s.id === id ? { ...s, ...updates } : s));
          saveStoredSchedules(updated);
          return { schedules: updated };
        });

        withNetworkTimeout(
          setDoc(doc(db, 'notificationSchedules', id), updates, { merge: true }),
          6000
        ).catch(() => {});

        fetchWithTimeout(
          `${getApiBaseUrl()}/api/notifications/schedules/${encodeURIComponent(id)}`,
          {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(updates),
          },
          7000
        ).catch(() => {});

        if (updates.enabled === false || updates.status === 'paused' || updates.status === 'completed') {
          cancelNativeSchedule(id).catch(() => {});
        } else {
          const schedule = get().schedules.find((s) => s.id === id);
          if (schedule && schedule.enabled && schedule.status === 'active' && schedule.title) {
            if (schedule.triggerType === 'timer' && schedule.scheduledAt) {
              scheduleNativeTimer(id, schedule.title, schedule.body || '', new Date(schedule.scheduledAt), {
                devotionalId: schedule.devotionalId,
                type: schedule.type,
              }).catch(() => {});
            } else if (schedule.recurrence) {
              scheduleNativeRecurring(id, schedule.title, schedule.body || '', schedule.recurrence, {
                devotionalId: schedule.devotionalId,
                type: schedule.type,
              }).catch(() => {});
            }
          }
        }

        return { success: true };
      } catch {
        return { success: false };
      }
    },

    deleteSchedule: async (id) => {
      try {
        set((state) => {
          const updated = state.schedules.filter((s) => s.id !== id);
          saveStoredSchedules(updated);
          return { schedules: updated };
        });

        await Promise.allSettled([
          withNetworkTimeout(deleteDoc(doc(db, 'notificationSchedules', id)), 6000),
          cancelNativeSchedule(id),
          deleteScheduleFromBackend(id),
        ]);

        return { success: true };
      } catch {
        return { success: false };
      }
    },

    toggleScheduleEnabled: async (id, enabled) => {
      const current = get().schedules.find((s) => s.id === id);
      if (!current) return { success: false };

      if (!enabled) {
        await cancelNativeSchedule(id).catch(() => {});
      }

      const updates: Partial<NotificationSchedule> = {
        enabled,
        status: enabled ? 'active' : 'paused',
      };

      if (enabled && current.recurrence) {
        updates.nextTriggerAt = computeNextRecurrence(current.recurrence, new Date()).toISOString();
      }

      return get().updateSchedule(id, updates);
    },

    fireScheduleNow: async (id) => {
      const item = get().schedules.find((s) => s.id === id);
      if (!item) return { success: false };

      const nowIso = new Date().toISOString();
      const updates: Partial<NotificationSchedule> = {
        lastTriggeredAt: nowIso,
        triggerCount: (item.triggerCount || 0) + 1,
      };
      if (item.triggerType === 'timer') {
        updates.status = 'completed';
      } else if (item.recurrence) {
        updates.nextTriggerAt = computeNextRecurrence(item.recurrence, new Date()).toISOString();
      }

      await get().broadcastNotification({
        title: item.title,
        body: item.body,
        type: item.type,
        devotionalId: item.devotionalId || undefined,
        targetGroup: item.targetGroup || 'all',
        targetUserIds: item.targetUserIds,
        ttlHours: item.ttlHours || 24,
        sourceScheduleId: item.id,
        createdBy: `${item.createdBy} (Manual Trigger)`,
      });

      await get().updateSchedule(id, updates);
      return { success: true };
    },

    triggerAutoNotification: async (eventType, context) => {
      const { schedules, broadcastNotification, addPersonalNotification, updateSchedule } = get();
      let matchingRule = schedules.find(
        (s) => s.triggerType === 'auto_event' && s.autoEventType === eventType
      );

      // Respect explicitly disabled rule
      if (matchingRule && !matchingRule.enabled) {
        return { success: false };
      }

      // Fallback to built-in rule template if schedules haven't loaded or for streak_milestone
      if (!matchingRule) {
        const defaultTemplate = DEFAULT_AUTOMATIC_RULES.find(
          (r) => r.autoEventType === eventType
        );
        if (defaultTemplate) {
          matchingRule = {
            ...defaultTemplate,
            id: `preset_auto_${eventType}`,
            createdAt: new Date().toISOString(),
          };
        } else if (eventType === 'streak_milestone') {
          matchingRule = {
            id: 'preset_auto_streak_milestone',
            title: '{streak}-Day Devotional Streak Milestone!',
            body: 'Praise God, {name}! You have walked faithfully in daily scripture meditation for {streak} consecutive days.',
            type: 'daily',
            triggerType: 'auto_event',
            autoEventType: 'streak_milestone',
            status: 'active',
            enabled: true,
            triggerCount: 0,
            createdAt: new Date().toISOString(),
            createdBy: 'MDMI Ministry Auto-Engine',
          };
        }
      }

      if (!matchingRule) return { success: false };

      const formattedTitle = interpolateNotificationTemplate(matchingRule.title, context);
      const formattedBody = interpolateNotificationTemplate(matchingRule.body, context);

      // Personal event (e.g. streak milestone for a specific user)
      if (context?.uid) {
        await addPersonalNotification(context.uid, {
          title: formattedTitle,
          body: formattedBody,
          type: matchingRule.type,
          devotionalId: context.devotionalId || matchingRule.devotionalId || undefined,
          createdBy: 'MDMI Ministry Auto-Engine',
        });
        return { success: true };
      }

      await broadcastNotification({
        title: formattedTitle,
        body: formattedBody,
        type: matchingRule.type,
        devotionalId: context?.devotionalId || matchingRule.devotionalId || undefined,
        targetGroup: matchingRule.targetGroup || 'all',
        ttlHours: matchingRule.ttlHours || 24,
        sourceScheduleId: matchingRule.id,
        createdBy: 'MDMI Ministry Auto-Engine',
      });

      if (schedules.some((s) => s.id === matchingRule!.id)) {
        const updates: Partial<NotificationSchedule> = {
          lastTriggeredAt: new Date().toISOString(),
          triggerCount: (matchingRule.triggerCount || 0) + 1,
        };
        if (matchingRule.recurrence) {
          updates.nextTriggerAt = computeNextRecurrence(
            matchingRule.recurrence,
            new Date()
          ).toISOString();
        }
        await updateSchedule(matchingRule.id, updates);
      }

      return { success: true };
    },

    initializeNotifications: () => {
      registerServiceWorker().catch(() => {});

      get().checkAndSyncPermissions().catch(() => {});

      const handleVisibilityChange = () => {
        if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
          get().checkAndSyncPermissions().catch(() => {});
        }
      };
      if (typeof document !== 'undefined') {
        document.addEventListener('visibilitychange', handleVisibilityChange);
      }

      set({
        permission: getDeviceNotificationPermission(),
        platform: detectPlatform(),
        resolvedActions: getStoredRecord(
          scopedKey(STORAGE_KEY_RESOLVED_ACTIONS_BASE, get().activeUid || 'guest')
        ),
        pendingDeliveriesCount: getStoredPendingQueue().length,
        outgoingQueueCount: getOutgoingQueue().length,
      });

      syncAllSchedulesToNative(get().schedules, DEFAULT_AUTOMATIC_RULES).catch(() => {});
      get().flushOutgoingQueue().catch(() => {});

      // 1. Attach Firestore realtime listener for Global Broadcasts
      let unsubNotifications = () => {};
      try {
        const q = query(
          collection(db, 'notifications'),
          orderBy('createdAt', 'desc'),
          limit(60)
        );

        unsubNotifications = onSnapshot(
          q,
          (snapshot) => {
            const remote: AppNotification[] = snapshot.docs.map((docSnap) => {
              const data = docSnap.data();
              const createdAt = data.createdAt?.toDate
                ? data.createdAt.toDate().toISOString()
                : data.createdAt || new Date().toISOString();
              return {
                id: docSnap.id,
                title: interpolateNotificationTemplate(data.title || ''),
                body: interpolateNotificationTemplate(data.body || ''),
                type: data.type || 'broadcast',
                devotionalId: data.devotionalId,
                createdBy: data.createdBy || 'Ministry Overseer',
                createdAt,
                targetGroup: data.targetGroup || 'all',
                targetUserIds: Array.isArray(data.targetUserIds) ? data.targetUserIds : undefined,
                targetUserId: data.targetUserId,
                expiresAt: data.expiresAt || null,
                ttlHours: data.ttlHours,
                sourceScheduleId: data.sourceScheduleId,
              };
            });

            rawGlobalBroadcastsCache = deduplicateNotifications(remote);
            recomputeUserInbox();

            // Queue hardware popup banners ONLY for fresh, non-expired notifications relevant to this user
            const visibleList = get().notifications;
            const deliveredSet = getStoredDeliveredIds();
            const maxAlertAgeMs = MAX_POPUP_ALERT_AGE_HOURS * 60 * 60 * 1000;
            const nowTime = Date.now();
            const queue = getStoredPendingQueue();
            let queueChanged = false;

            for (const n of visibleList) {
              if (!n || !n.id || isTestNotificationItem(n) || n.read) continue;
              if (deliveredSet.has(n.id)) continue;

              const createdTime = new Date(n.createdAt).getTime();
              if (
                createdTime < currentJoinWatermarkMs ||
                nowTime - createdTime > maxAlertAgeMs ||
                (currentDormancyCutoffMs > 0 && createdTime < currentDormancyCutoffMs)
              ) {
                recordDeliveredId(n.id);
                continue;
              }

              if (!queue.some((item) => item.id === n.id)) {
                queue.push({
                  id: n.id,
                  title: n.title,
                  body: n.body,
                  devotionalId: n.devotionalId,
                  type: n.type,
                  createdAt: n.createdAt,
                  attempts: 0,
                });
                queueChanged = true;
              }
            }

            saveStoredNumber(scopedKey(STORAGE_KEY_LAST_ACTIVE_BASE, get().activeUid || 'guest'), nowTime);

            if (queueChanged) {
              saveStoredPendingQueue(queue);
              set({ pendingDeliveriesCount: queue.length });
            }

            flushPendingDeliveries().then(({ remaining }) => {
              set({ pendingDeliveriesCount: remaining });
            });
          },
          (err) => {
            console.info('Notifications snapshot listener note:', err);
          }
        );
      } catch (err) {
        console.info('Using local notifications mode:', err);
      }

      // 2. Attach Firestore realtime listener for Notification Schedules
      let unsubSchedules = () => {};
      try {
        unsubSchedules = onSnapshot(
          collection(db, 'notificationSchedules'),
          (snapshot) => {
            if (!snapshot.empty) {
              const list: NotificationSchedule[] = snapshot.docs.map((d) => {
                const data = d.data();
                return {
                  id: d.id,
                  title: data.title,
                  body: data.body,
                  type: data.type || 'broadcast',
                  triggerType: data.triggerType || 'timer',
                  status: data.status || 'active',
                  enabled: data.enabled !== false,
                  scheduledAt: data.scheduledAt || null,
                  delayMinutes: data.delayMinutes || undefined,
                  recurrence: data.recurrence || undefined,
                  autoEventType: data.autoEventType || undefined,
                  devotionalId: data.devotionalId || null,
                  targetGroup: data.targetGroup || 'all',
                  targetUserIds: Array.isArray(data.targetUserIds) ? data.targetUserIds : undefined,
                  ttlHours: data.ttlHours,
                  lastTriggeredAt: data.lastTriggeredAt || null,
                  nextTriggerAt: data.nextTriggerAt || null,
                  triggerCount: data.triggerCount || 0,
                  createdAt: data.createdAt?.toDate
                    ? data.createdAt.toDate().toISOString()
                    : data.createdAt || new Date().toISOString(),
                  createdBy: data.createdBy || 'Ministry Overseer',
                };
              });

              const deduped = deduplicateSchedules(list);
              saveStoredSchedules(deduped);
              set({ schedules: deduped });
              syncAllSchedulesToNative(deduped, DEFAULT_AUTOMATIC_RULES).catch(() => {});
            } else {
              const seedSchedules: NotificationSchedule[] = DEFAULT_AUTOMATIC_RULES.map((rule, idx) => ({
                ...rule,
                id: `preset_auto_${idx + 1}`,
                createdAt: new Date().toISOString(),
              }));

              seedSchedules.forEach((preset) => {
                setDoc(doc(db, 'notificationSchedules', preset.id), preset, { merge: true }).catch(
                  () => {}
                );
              });

              saveStoredSchedules(seedSchedules);
              set({ schedules: seedSchedules });
              syncAllSchedulesToNative(seedSchedules, DEFAULT_AUTOMATIC_RULES).catch(() => {});
            }
          },
          (err) => {
            console.info('Schedules listener notice:', err);
            const cached = getStoredSchedules();
            if (cached.length > 0) {
              set({ schedules: cached });
              syncAllSchedulesToNative(cached, DEFAULT_AUTOMATIC_RULES).catch(() => {});
            }
          }
        );
      } catch (err) {
        console.info('Using local schedules cache:', err);
        syncAllSchedulesToNative(get().schedules, DEFAULT_AUTOMATIC_RULES).catch(() => {});
      }

      // 3. Background Engine Ticker (runs every 30s; idempotent + admin/grace-window gated to prevent multi-client duplicates)
      if (globalTickerInterval) {
        clearInterval(globalTickerInterval);
        globalTickerInterval = null;
      }

      globalTickerInterval = setInterval(async () => {
        const { schedules, broadcastNotification, updateSchedule, flushOutgoingQueue } = get();
        const now = Date.now();
        const isAdminClient = currentUserContext?.role === 'admin';

        for (const item of schedules) {
          if (!item.enabled || item.status !== 'active') continue;

          // Prevent firing if triggered within the last 55 seconds
          if (item.lastTriggeredAt && now - Date.parse(item.lastTriggeredAt) < 55000) {
            continue;
          }

          // A) Timer Triggers (client acts after 45s grace period so server runner executes first if online, or immediately if admin offline)
          if (item.triggerType === 'timer' && item.scheduledAt) {
            const scheduledTime = new Date(item.scheduledAt).getTime();
            const graceMs = isAdminClient ? 45000 : 120000;
            if (scheduledTime <= now - graceMs) {
              const deterministicId = `sched_${item.id}_timer`;
              await updateSchedule(item.id, {
                status: 'completed',
                lastTriggeredAt: new Date().toISOString(),
                triggerCount: (item.triggerCount || 0) + 1,
              });

              await broadcastNotification({
                id: deterministicId,
                title: item.title,
                body: item.body,
                type: item.type,
                devotionalId: item.devotionalId || undefined,
                targetGroup: item.targetGroup || 'all',
                targetUserIds: item.targetUserIds,
                ttlHours: item.ttlHours || 24,
                sourceScheduleId: item.id,
                createdBy: `${item.createdBy} (Timer Trigger)`,
              });
            }
          }

          // B) Recurring & Auto Event Schedules
          if (
            (item.triggerType === 'recurring' || item.triggerType === 'auto_event') &&
            item.nextTriggerAt &&
            item.recurrence
          ) {
            const nextTime = new Date(item.nextTriggerAt).getTime();
            const graceMs = isAdminClient ? 45000 : 120000;
            if (nextTime <= now - graceMs) {
              const bucket = Math.floor(nextTime / 60000);
              const deterministicId = `sched_${item.id}_${bucket}`;
              const nextIso = computeNextRecurrence(item.recurrence, new Date()).toISOString();

              await updateSchedule(item.id, {
                lastTriggeredAt: new Date().toISOString(),
                nextTriggerAt: nextIso,
                triggerCount: (item.triggerCount || 0) + 1,
              });

              await broadcastNotification({
                id: deterministicId,
                title: item.title,
                body: item.body,
                type: item.type,
                devotionalId: item.devotionalId || undefined,
                targetGroup: item.targetGroup || 'all',
                targetUserIds: item.targetUserIds,
                ttlHours: item.ttlHours || 24,
                sourceScheduleId: item.id,
                createdBy: `${item.createdBy} (Automated Schedule)`,
              });
            }
          }
        }

        // C) Flush any offline-queued outgoing broadcasts & pending device banners
        await flushOutgoingQueue().catch(() => {});
        const currentQueue = getStoredPendingQueue();
        if (currentQueue.length > 0) {
          const res = await flushPendingDeliveries();
          set({ pendingDeliveriesCount: res.remaining });
        }
      }, 30000);

      return () => {
        unsubNotifications();
        unsubSchedules();
        if (personalSubUnsub) {
          personalSubUnsub();
          personalSubUnsub = null;
        }
        if (metaSubUnsub) {
          metaSubUnsub();
          metaSubUnsub = null;
        }
        if (typeof document !== 'undefined') {
          document.removeEventListener('visibilitychange', handleVisibilityChange);
        }
        if (globalTickerInterval) {
          clearInterval(globalTickerInterval);
          globalTickerInterval = null;
        }
      };
    },
  };
});
