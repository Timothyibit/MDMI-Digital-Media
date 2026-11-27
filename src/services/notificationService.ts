/**
 * Notification service supporting real device notification popups,
 * reverent audio chimes, multi-platform detection (Web, Android, iOS),
 * service worker registration, and backend device synchronization.
 */

import { LocalNotifications } from '@capacitor/local-notifications';
import { PushNotifications } from '@capacitor/push-notifications';
import { Capacitor } from '@capacitor/core';

export type PlatformType = 'web' | 'android' | 'ios';

/** Detect user device / OS platform */
export function detectPlatform(): PlatformType {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return 'web';
  }

  const userAgent = navigator.userAgent || (navigator as any).vendor || (window as any).opera || '';

  // iOS detection (iPhone, iPad, iPod, or iPad on iOS 13+ with desktop UA)
  const isIOS =
    /iPad|iPhone|iPod/.test(userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

  if (isIOS) return 'ios';

  // Android detection
  if (/android/i.test(userAgent)) return 'android';

  return 'web';
}

/** Check if running as installed standalone PWA */
export function isStandalonePWA(): boolean {
  if (typeof window === 'undefined') return false;
  return (
    window.matchMedia('(display-mode: standalone)').matches ||
    (window.navigator as any).standalone === true
  );
}

/** Check whether sound / chime is enabled in user preferences */
export function isNotificationSoundEnabled(): boolean {
  if (typeof window === 'undefined') return true;
  return localStorage.getItem('mdmi_notif_sound_enabled') !== 'false';
}

/** Set notification sound preference and update Android channels */
export function setNotificationSoundEnabled(enabled: boolean): void {
  if (typeof window === 'undefined') return;
  localStorage.setItem('mdmi_notif_sound_enabled', String(enabled));
  ensureNotificationChannels().catch(() => {});
}

// Track last time chime played to prevent spam / rapid repeating chimes
let lastChimeTimestamp = 0;

// Synthesize a gentle, reverent temple bell / chime when a spiritual notification arrives
export function playNotificationSound(force = false) {
  if (!force && !isNotificationSoundEnabled()) {
    return;
  }

  const nowMs = Date.now();
  // Prevent chime spam: minimum 3.5 seconds between chimes
  if (!force && nowMs - lastChimeTimestamp < 3500) {
    return;
  }
  lastChimeTimestamp = nowMs;

  try {
    const AudioContextClass = window.AudioContext || (window as any).webkitAudioContext;
    if (!AudioContextClass) return;
    const ctx = new AudioContextClass();
    const now = ctx.currentTime;

    // Harmonious dual bell tones (F#5 & C#6)
    const freqs = [739.99, 1108.73];
    freqs.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();

      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + idx * 0.08);

      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.exponentialRampToValueAtTime(0.12, now + 0.02 + idx * 0.08);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 1.2 + idx * 0.08);

      osc.connect(gain);
      gain.connect(ctx.destination);

      osc.start(now + idx * 0.08);
      osc.stop(now + 1.4 + idx * 0.08);
    });
  } catch {
    // AudioContext blocked or not supported
  }
}

/** Ensure both audible and silent notification channels are initialized on native Android (Local & FCM Push) */
export async function ensureNotificationChannels(): Promise<void> {
  if (typeof window === 'undefined' || !Capacitor.isNativePlatform()) {
    return;
  }
  try {
    // 1. Audible Channel for Local Notifications (Importance 5 = High Priority)
    await LocalNotifications.createChannel({
      id: 'mdmi_channel',
      name: 'MDMI Devotionals (Audible)',
      description: 'Daily devotional alerts and ministry announcements with sound and vibration',
      importance: 5,
      visibility: 1,
      vibration: true,
      lights: true,
      lightColor: '#5E72E4',
    }).catch(() => {});

    // 2. Audible Channel for Native FCM Push Notifications (High Priority, Sound, Vibration)
    await PushNotifications.createChannel({
      id: 'mdmi_channel',
      name: 'MDMI Devotionals (Audible)',
      description: 'Daily devotional alerts and ministry announcements with sound and vibration',
      importance: 5,
      visibility: 1,
      sound: 'default',
      vibration: true,
      lights: true,
      lightColor: '#5E72E4',
    }).catch(() => {});

    // 3. Silent Channel for Local Notifications
    await LocalNotifications.createChannel({
      id: 'mdmi_channel_silent',
      name: 'MDMI Devotionals (Silent)',
      description: 'Quiet devotional alerts without chime or vibration',
      importance: 3,
      visibility: 1,
      vibration: false,
      sound: undefined,
    }).catch(() => {});

    // 4. Silent Channel for Native FCM Push Notifications
    await PushNotifications.createChannel({
      id: 'mdmi_channel_silent',
      name: 'MDMI Devotionals (Silent)',
      description: 'Quiet devotional alerts without chime or vibration',
      importance: 3,
      visibility: 1,
      sound: undefined,
      vibration: false,
    }).catch(() => {});
  } catch (e) {
    console.warn('Channel creation notice:', e);
  }
}

/** Register service worker for Web & Android/iOS background push */
export async function registerServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) {
    return null;
  }

  try {
    const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
    return reg;
  } catch (err) {
    console.info('Service Worker registration note:', err);
    return null;
  }
}

/** Returns the live backend API base URL when running in native Capacitor on Android */
export function getApiBaseUrl(): string {
  if (typeof window !== 'undefined' && Capacitor.isNativePlatform()) {
    const configured = (import.meta as any)?.env?.VITE_API_BASE_URL;
    if (configured && typeof configured === 'string' && configured.trim()) {
      return configured.trim().replace(/\/+$/, '');
    }
    return 'https://mdmi-devotionals-tjtech.ai.studio';
  }
  return '';
}

/** Fetch wrapper with timeout so slow or bad mobile networks fail fast instead of hanging */
export async function fetchWithTimeout(
  url: string,
  options: RequestInit = {},
  timeoutMs = 8000
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      ...options,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

export interface DeviceUserMetadata {
  userGroup?: string;
  emailVerified?: boolean;
  isAdmin?: boolean;
}

/** Sync device notification state and registration with backend server */
export async function syncDeviceRegistration(
  permission: NotificationPermission,
  userId?: string,
  token?: string,
  userMeta?: DeviceUserMetadata
): Promise<{ success: boolean; data?: any }> {
  try {
    const platform = detectPlatform();
    let deviceId = localStorage.getItem('mdmi_device_id');
    if (!deviceId) {
      deviceId = `dev_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      localStorage.setItem('mdmi_device_id', deviceId);
    }

    const savedToken = token || localStorage.getItem('mdmi_fcm_token') || undefined;
    const savedGroup =
      userMeta?.userGroup || localStorage.getItem('mdmi_user_notif_group') || 'all';

    // 1. Record directly in Firestore device_tokens collection for permanent cloud persistence
    try {
      const { db, auth, doc, setDoc, serverTimestamp } = await import('../lib/firebase');
      const resolvedUid = userId || auth.currentUser?.uid || undefined;
      const docPayload: Record<string, any> = {
        deviceId,
        platform,
        permission,
        userGroup: savedGroup,
        userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : '',
        updatedAt: serverTimestamp(),
      };
      if (savedToken) {
        docPayload.token = savedToken;
      }
      if (resolvedUid) {
        docPayload.userId = resolvedUid;
      }
      if (typeof userMeta?.emailVerified === 'boolean') {
        docPayload.emailVerified = userMeta.emailVerified;
      }
      if (typeof userMeta?.isAdmin === 'boolean') {
        docPayload.isAdmin = userMeta.isAdmin;
      }
      await setDoc(doc(db, 'device_tokens', deviceId), docPayload, { merge: true });
    } catch (dbErr) {
      console.info('Firestore device token write notice:', dbErr);
    }

    // 2. Sync to backend API endpoint (using Cloud Run URL on mobile)
    const baseUrl = getApiBaseUrl();
    const res = await fetchWithTimeout(
      `${baseUrl}/api/notifications/register`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          platform,
          permission,
          deviceId,
          token: savedToken,
          userId: userId || undefined,
          userGroup: savedGroup,
          emailVerified: userMeta?.emailVerified,
          isAdmin: userMeta?.isAdmin,
          userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : '',
        }),
      },
      8000
    );

    if (!res.ok) throw new Error('Registration HTTP status ' + res.status);
    const data = await res.json();
    return { success: true, data };
  } catch (err: any) {
    console.warn('Backend notification sync notice:', err?.message || err);
    return { success: false };
  }
}

/** Initialize Google Firebase Cloud Messaging (FCM) Push Notifications for closed-app delivery */
export async function initPushNotifications(
  onNotificationTapped?: (data: any) => void
): Promise<void> {
  if (typeof window === 'undefined' || !Capacitor.isNativePlatform()) {
    return;
  }

  try {
    await ensureNotificationChannels();

    // 1. Remove stale listeners to prevent duplicate triggers
    await PushNotifications.removeAllListeners().catch(() => {});
    await LocalNotifications.removeAllListeners().catch(() => {});

    // 2. Attach ALL listeners BEFORE calling register() so no events are dropped
    PushNotifications.addListener('registration', (token) => {
      console.info('Native FCM push token registered successfully:', token.value);
      localStorage.setItem('mdmi_fcm_token', token.value);
      syncDeviceRegistration('granted', undefined, token.value).catch(() => {});
    });

    PushNotifications.addListener('registrationError', (err) => {
      console.warn('Native FCM push registration error:', err.error);
    });

    // Handle incoming push notification when app is open or minimized
    PushNotifications.addListener('pushNotificationReceived', (notification) => {
      console.info('Push notification received in foreground/minimized:', notification.title);
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('mdmi:notification-received', { detail: notification }));
      }
    });

    // Handle user tapping on push notification (including when app was closed/killed)
    PushNotifications.addListener('pushNotificationActionPerformed', (action) => {
      console.info('Push notification action performed:', action.notification?.data);
      const data = action.notification?.data || {};
      if (onNotificationTapped) {
        onNotificationTapped(data);
      }
      if (typeof window !== 'undefined') {
        window.postMessage({ type: 'MDMI_NOTIFICATION_CLICKED', data }, '*');
      }
    });

    // Handle user tapping on scheduled hardware alarm / timer notification
    LocalNotifications.addListener('localNotificationActionPerformed', (action) => {
      console.info('Local alarm action performed:', action.notification?.extra);
      const data = action.notification?.extra || {};
      if (onNotificationTapped) {
        onNotificationTapped(data);
      }
      if (typeof window !== 'undefined') {
        window.postMessage({ type: 'MDMI_NOTIFICATION_CLICKED', data }, '*');
      }
    });

    // 3. Immediately sync already-cached token if device has registered previously
    const existingToken = localStorage.getItem('mdmi_fcm_token');
    if (existingToken) {
      syncDeviceRegistration('granted', undefined, existingToken).catch(() => {});
    }

    // 4. Check permissions silently; only prompt once on initial install if 'prompt'
    let permStatus = await PushNotifications.checkPermissions();
    const alreadyPrompted = localStorage.getItem('mdmi_push_perm_prompted') === 'true';
    if (permStatus.receive === 'prompt' && !alreadyPrompted) {
      localStorage.setItem('mdmi_push_perm_prompted', 'true');
      permStatus = await PushNotifications.requestPermissions().catch(() => permStatus);
    }
    if (permStatus.receive === 'granted') {
      await PushNotifications.register();
    }
  } catch (err) {
    console.warn('Native Push Notifications init notice:', err);
  }
}

let pushRegisterPromise: Promise<boolean> | null = null;

/** Ensure native Android FCM token registration runs whenever notifications are allowed */
export async function ensureNativePushRegistered(
  userId?: string,
  userMeta?: DeviceUserMetadata
): Promise<boolean> {
  if (typeof window === 'undefined' || !Capacitor.isNativePlatform()) {
    return false;
  }
  if (pushRegisterPromise) {
    return pushRegisterPromise;
  }
  pushRegisterPromise = (async () => {
    try {
      await ensureNotificationChannels();
      let permStatus = await PushNotifications.checkPermissions();
      if (permStatus.receive !== 'granted') {
        permStatus = await PushNotifications.requestPermissions().catch(() => permStatus);
      }
      if (permStatus.receive === 'granted') {
        await PushNotifications.register();
        const cached = localStorage.getItem('mdmi_fcm_token');
        if (cached) {
          syncDeviceRegistration('granted', userId, cached, userMeta).catch(() => {});
        }
        return true;
      }
      return false;
    } catch (err) {
      console.warn('ensureNativePushRegistered notice:', err);
      return false;
    } finally {
      pushRegisterPromise = null;
    }
  })();
  return pushRegisterPromise;
}

/** Trigger backend test push notification */
export async function triggerBackendTestPush(
  title?: string,
  body?: string
): Promise<{ success: boolean; message?: string }> {
  try {
    const platform = detectPlatform();
    const baseUrl = getApiBaseUrl();
    const res = await fetchWithTimeout(
      `${baseUrl}/api/notifications/test-push`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          platform,
          title: title || 'Daily Devotional Ready',
          body: body || 'Today’s meditation from The Master’s Discipleship Ministries is published.',
        }),
      },
      8000
    );

    if (!res.ok) throw new Error('Test push failed');
    const data = await res.json();
    return { success: true, message: data.message };
  } catch (err: any) {
    return { success: false, message: err?.message || 'Error triggering test' };
  }
}

/** Sync a schedule / timer / auto rule to the backend server */
export async function syncScheduleToBackend(schedule: any): Promise<boolean> {
  try {
    const baseUrl = getApiBaseUrl();
    const res = await fetchWithTimeout(
      `${baseUrl}/api/notifications/schedules`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(schedule),
      },
      8000
    );
    return res.ok;
  } catch {
    return false;
  }
}

/** Delete a schedule from backend server */
export async function deleteScheduleFromBackend(id: string): Promise<boolean> {
  try {
    const baseUrl = getApiBaseUrl();
    const res = await fetchWithTimeout(
      `${baseUrl}/api/notifications/schedules/${id}`,
      {
        method: 'DELETE',
      },
      8000
    );
    return res.ok;
  } catch {
    return false;
  }
}

/** Clear test notifications on backend server */
export async function clearBackendTestNotifications(): Promise<{ success: boolean; removedCount?: number }> {
  try {
    const baseUrl = getApiBaseUrl();
    const res = await fetchWithTimeout(
      `${baseUrl}/api/notifications/clear-tests`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      },
      8000
    );
    if (!res.ok) return { success: false };
    const data = await res.json();
    return { success: true, removedCount: data.removedCount };
  } catch {
    return { success: false };
  }
}

export async function checkAndSyncNotificationPermission(
  userId?: string,
  userMeta?: DeviceUserMetadata
): Promise<NotificationPermission> {
  // If running as native Capacitor Android
  if (typeof window !== 'undefined' && Capacitor.isNativePlatform()) {
    try {
      const res = await LocalNotifications.checkPermissions();
      if (res.display === 'granted') {
        localStorage.setItem('mdmi_notification_permission', 'granted');
        await ensureNotificationChannels();
        if (!localStorage.getItem('mdmi_fcm_token')) {
          ensureNativePushRegistered(userId, userMeta).catch(() => {});
        }
        syncDeviceRegistration('granted', userId, undefined, userMeta).catch(() => {});
        return 'granted';
      }
      if (res.display === 'denied') {
        localStorage.setItem('mdmi_notification_permission', 'denied');
        return 'denied';
      }
      // 'prompt' or 'prompt-with-rationale' -> treat as 'default' (ready to ask), NEVER 'denied'
      localStorage.setItem('mdmi_notification_permission', 'default');
      return 'default';
    } catch (e) {
      console.warn('Native check permissions note:', e);
    }
  }

  // Web check
  if (typeof window !== 'undefined' && 'Notification' in window) {
    if (Notification.permission === 'granted') {
      localStorage.setItem('mdmi_notification_permission', 'granted');
      syncDeviceRegistration('granted', userId, undefined, userMeta).catch(() => {});
      return 'granted';
    }
    return Notification.permission;
  }

  const stored = typeof window !== 'undefined' ? localStorage.getItem('mdmi_notification_permission') : null;
  if (stored === 'granted') return 'granted';
  if (stored === 'denied') return 'denied';
  return 'default';
}

export async function requestDeviceNotificationPermission(userId?: string): Promise<NotificationPermission> {
  // 1. If running as a native Android APK via Capacitor
  if (typeof window !== 'undefined' && Capacitor.isNativePlatform()) {
    try {
      const res = await LocalNotifications.requestPermissions();
      const granted = res.display === 'granted';
      const perm: NotificationPermission = granted ? 'granted' : 'denied';

      if (granted) {
        localStorage.setItem('mdmi_notification_permission', 'granted');
        await ensureNotificationChannels();

        // Register FCM Push token right when user grants notification permission
        ensureNativePushRegistered(userId).catch(() => {});

        const savedReminder =
          localStorage.getItem('mdmi_notification_reminder_time') ||
          localStorage.getItem('mdmi_daily_reminder_time') ||
          '07:00';
        scheduleNativeDailyReminder(savedReminder).catch(() => {});
      } else {
        localStorage.setItem('mdmi_notification_permission', 'denied');
      }

      await syncDeviceRegistration(perm, userId);
      return perm;
    } catch (nativeErr) {
      console.warn('Native notification permission notice:', nativeErr);
    }
  }

  // 2. Browser Web Push Notification fallback
  if (typeof window === 'undefined' || !('Notification' in window)) {
    const platform = detectPlatform();
    if (platform === 'ios') {
      console.info('iOS requires Add to Home Screen for background Web Push');
    }
    return 'denied';
  }

  try {
    const permission = await Notification.requestPermission();
    if (permission === 'granted') {
      localStorage.setItem('mdmi_notification_permission', 'granted');
    } else {
      localStorage.setItem('mdmi_notification_permission', permission);
    }
    // Register SW
    await registerServiceWorker();
    // Sync to backend
    await syncDeviceRegistration(permission, userId);
    return permission;
  } catch (err) {
    console.warn('Notification permission request notice:', err);
    return 'denied';
  }
}

export function getDeviceNotificationPermission(): NotificationPermission {
  if (typeof window === 'undefined') {
    return 'denied';
  }
  // Check persisted state first (vital for native Android WebView where window.Notification may be absent)
  const stored = localStorage.getItem('mdmi_notification_permission');
  if (stored === 'granted') {
    return 'granted';
  }
  if (!('Notification' in window)) {
    return stored === 'denied' ? 'denied' : 'default';
  }
  return Notification.permission;
}

export async function showDeviceNotification(
  title: string,
  options: {
    body: string;
    icon?: string;
    tag?: string;
    data?: any;
    playSound?: boolean;
    onClick?: () => void;
  }
): Promise<boolean> {
  const soundOn = isNotificationSoundEnabled();

  // Play audible chime only if sound is enabled AND this is not an automated background retry
  if (options.playSound !== false && soundOn) {
    playNotificationSound();
  }

  const payloadData = {
    ...(options.data || {}),
    id: options.tag || options.data?.id || `notif_${Date.now()}`,
    notificationId: options.tag || options.data?.id || `notif_${Date.now()}`,
    devotionalId: options.data?.devotionalId || null,
    type: options.data?.type || 'broadcast',
    title,
    body: options.body,
    createdBy: options.data?.createdBy || 'Ministry Overseer',
  };

  // 1. Native Android notification banner via Capacitor LocalNotifications (silent check — never loop permission prompt)
  if (typeof window !== 'undefined' && Capacitor.isNativePlatform()) {
    try {
      const perm = await LocalNotifications.checkPermissions();
      if (perm.display !== 'granted') {
        return false;
      }

      await ensureNotificationChannels();

      await LocalNotifications.schedule({
        notifications: [
          {
            id: Math.floor(Math.random() * 1000000) + 1,
            title,
            body: options.body,
            channelId: soundOn ? 'mdmi_channel' : 'mdmi_channel_silent',
            smallIcon: 'ic_stat_mdmi_logo',
            iconColor: '#5E72E4',
            sound: undefined,
            isExactNotification: false,
            isExactMandatory: false,
            extra: payloadData,
            schedule: {
              at: new Date(Date.now() - 500),
              allowWhileIdle: true,
            },
          },
        ],
      });
      return true;
    } catch (nativeErr) {
      console.warn('Native notification schedule notice:', nativeErr);
      return false;
    }
  }

  // 2. Web Push / Window Notification
  if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted') {
    try {
      if ('serviceWorker' in navigator && navigator.serviceWorker.controller) {
        const reg = await navigator.serviceWorker.ready;
        await reg.showNotification(title, {
          body: options.body,
          icon: options.icon || '/logo.svg',
          badge: '/logo.svg',
          tag: options.tag || 'mdmi-daily',
          silent: !soundOn,
          data: payloadData,
        });
        return true;
      } else {
        createWindowNotification(title, {
          ...options,
          data: payloadData,
        });
        return true;
      }
    } catch (err) {
      console.warn('System notification launch notice:', err);
      return false;
    }
  }

  return false;
}

function createWindowNotification(
  title: string,
  options: {
    body: string;
    icon?: string;
    tag?: string;
    data?: any;
    onClick?: () => void;
  }
) {
  try {
    const soundOn = isNotificationSoundEnabled();
    const notif = new Notification(title, {
      body: options.body,
      icon: options.icon || '/logo.svg',
      tag: options.tag || 'mdmi-daily',
      silent: !soundOn,
      data: options.data,
    });

    notif.onclick = () => {
      window.focus();
      if (options.onClick) {
        options.onClick();
      } else if (options.data) {
        window.postMessage({
          type: 'MDMI_NOTIFICATION_CLICKED',
          data: options.data,
        }, '*');
      }
      notif.close();
    };
  } catch (err) {
    console.warn('Window notification fallback notice:', err);
  }
}

/**
 * Diagnostic helper to test end-to-end device notification delivery
 * and provide actionable instructions if the device OS blocks alerts.
 */
export async function testDeviceNotificationDelivery(): Promise<{
  success: boolean;
  message: string;
  diagnostic?: string;
}> {
  const perm = getDeviceNotificationPermission();
  const platform = detectPlatform();

  if (perm !== 'granted') {
    if (Capacitor.isNativePlatform()) {
      return {
        success: false,
        message: 'Notification permission is blocked on this Android phone.',
        diagnostic: 'To fix: Open your Phone Settings → Apps → MDMI Devotionals → Notifications → Turn ON, then return here.',
      };
    }
    return {
      success: false,
      message: 'Browser notification permission is not enabled.',
      diagnostic: 'Please tap "Allow Notifications" when prompted by your browser or tap the lock icon in the address bar.',
    };
  }

  const delivered = await showDeviceNotification("Test Alert • The Master's Ministry 🕊️", {
    body: "Your device is verified and ready! You will receive daily devotional broadcasts immediately.",
    tag: "test_delivery_verify",
  });

  if (delivered) {
    return {
      success: true,
      message: 'Notification delivered successfully to your device with chime!',
    };
  }

  return {
    success: false,
    message: 'Delivery was not completed by the operating system.',
    diagnostic: 'Device may be in strict Do Not Disturb mode or battery optimization is restricting background notifications.',
  };
}

/**
 * Schedules a daily recurring notification directly with Android's native AlarmManager / LocalNotifications.
 * This guarantees the morning devotional alert fires even when the app is completely closed or device is in sleep/Doze mode.
 */
export async function scheduleNativeDailyReminder(
  timeStr: string = '07:00',
  title: string = "Daily Devotional Ready 📖",
  body: string = "Start your morning with spiritual reflection from The Master's Discipleship Ministries."
): Promise<boolean> {
  if (typeof window === 'undefined' || !Capacitor.isNativePlatform()) {
    return false;
  }

  try {
    const parts = (timeStr || '07:00').split(':');
    const hour = parseInt(parts[0], 10) || 7;
    const minute = parseInt(parts[1], 10) || 0;

    // Check permission silently — never loop Android prompt from background schedulers
    const perm = await LocalNotifications.checkPermissions();
    if (perm.display !== 'granted') {
      return false;
    }

    await ensureNotificationChannels();

    // Cancel existing reminder alarm ID 1001
    await LocalNotifications.cancel({ notifications: [{ id: 1001 }] }).catch(() => {});

    const soundOn = isNotificationSoundEnabled();

    // Schedule inexact recurring daily reminder (Play Store compliant: no USE_EXACT_ALARM / exact alarm screen loop)
    await LocalNotifications.schedule({
      notifications: [
        {
          id: 1001,
          title,
          body,
          channelId: soundOn ? 'mdmi_channel' : 'mdmi_channel_silent',
          isExactNotification: false,
          isExactMandatory: false,
          schedule: {
            on: {
              hour,
              minute,
            },
            repeats: true,
            allowWhileIdle: true,
          },
          smallIcon: 'ic_stat_mdmi_logo',
          sound: undefined,
        },
      ],
    });

    console.info(`Native daily reminder registered for ${hour}:${String(minute).padStart(2, '0')}`);
    return true;
  } catch (err) {
    console.warn('Native daily reminder scheduling notice:', err);
    return false;
  }
}

/** Deterministically generates a stable 32-bit positive integer ID for Capacitor LocalNotifications */
export function getNumericNotificationId(strId: string): number {
  let hash = 0;
  for (let i = 0; i < strId.length; i++) {
    hash = (hash << 5) - hash + strId.charCodeAt(i);
    hash |= 0;
  }
  return (Math.abs(hash) % 1999900000) + 2000;
}

/**
 * Schedules a one-off inexact timer notification via Capacitor LocalNotifications.
 * Uses isExactNotification: false so Android never opens the "Alarms & reminders" screen.
 */
export async function scheduleNativeTimer(
  scheduleId: string,
  title: string,
  body: string,
  triggerDate: Date,
  extra?: any
): Promise<boolean> {
  if (typeof window === 'undefined' || !Capacitor.isNativePlatform()) {
    return false;
  }
  try {
    const perm = await LocalNotifications.checkPermissions();
    if (perm.display !== 'granted') {
      return false;
    }

    const numId = getNumericNotificationId(scheduleId);
    await ensureNotificationChannels();

    // Cancel any previous notification with this numeric ID
    await LocalNotifications.cancel({ notifications: [{ id: numId }] }).catch(() => {});

    // If trigger date is in the past, do not schedule
    if (triggerDate.getTime() <= Date.now() + 1000) {
      return false;
    }

    const soundOn = isNotificationSoundEnabled();

    await LocalNotifications.schedule({
      notifications: [
        {
          id: numId,
          title,
          body,
          channelId: soundOn ? 'mdmi_channel' : 'mdmi_channel_silent',
          isExactNotification: false,
          isExactMandatory: false,
          schedule: {
            at: triggerDate,
            allowWhileIdle: true,
          },
          smallIcon: 'ic_stat_mdmi_logo',
          iconColor: '#5E72E4',
          extra: {
            ...(extra || {}),
            scheduleId,
            id: scheduleId,
            notificationId: scheduleId,
          },
        },
      ],
    });

    console.info(`Native timer notification registered [ID ${numId}] for ${triggerDate.toISOString()}`);
    return true;
  } catch (err) {
    console.warn('Native timer scheduling notice:', err);
    return false;
  }
}

/**
 * Schedules a recurring inexact notification via Capacitor LocalNotifications.
 * Uses isExactNotification: false so Android never opens "Alarms & reminders".
 */
export async function scheduleNativeRecurring(
  scheduleId: string,
  title: string,
  body: string,
  recurrence: {
    frequency: 'daily' | 'weekly' | 'hourly' | 'custom_hours';
    timeOfDay?: string;
    daysOfWeek?: number[];
    intervalHours?: number;
  },
  extra?: any
): Promise<boolean> {
  if (typeof window === 'undefined' || !Capacitor.isNativePlatform()) {
    return false;
  }
  try {
    const perm = await LocalNotifications.checkPermissions();
    if (perm.display !== 'granted') {
      return false;
    }

    const numId = getNumericNotificationId(scheduleId);
    await ensureNotificationChannels();
    await LocalNotifications.cancel({ notifications: [{ id: numId }] }).catch(() => {});

    const soundOn = isNotificationSoundEnabled();
    const [targetH, targetM] = (recurrence.timeOfDay || '07:00').split(':').map((s) => parseInt(s, 10));
    const hour = isNaN(targetH) ? 7 : targetH;
    const minute = isNaN(targetM) ? 0 : targetM;

    if (recurrence.frequency === 'daily') {
      await LocalNotifications.schedule({
        notifications: [
          {
            id: numId,
            title,
            body,
            channelId: soundOn ? 'mdmi_channel' : 'mdmi_channel_silent',
            isExactNotification: false,
            isExactMandatory: false,
            schedule: {
              on: { hour, minute },
              repeats: true,
              allowWhileIdle: true,
            },
            smallIcon: 'ic_stat_mdmi_logo',
            iconColor: '#5E72E4',
            extra: {
              ...(extra || {}),
              scheduleId,
              id: scheduleId,
              notificationId: scheduleId,
            },
          },
        ],
      });
      return true;
    }

    if (recurrence.frequency === 'weekly') {
      const days = recurrence.daysOfWeek && recurrence.daysOfWeek.length > 0 ? recurrence.daysOfWeek : [0];
      const notifs = days.map((dayOfWeek, idx) => {
        const capWeekday = (dayOfWeek % 7) + 1;
        return {
          id: numId + idx,
          title,
          body,
          channelId: soundOn ? 'mdmi_channel' : 'mdmi_channel_silent',
          isExactNotification: false,
          isExactMandatory: false,
          schedule: {
            on: { weekday: capWeekday, hour, minute },
            repeats: true,
            allowWhileIdle: true,
          },
          smallIcon: 'ic_stat_mdmi_logo',
          iconColor: '#5E72E4',
          extra: {
            ...(extra || {}),
            scheduleId,
            id: scheduleId,
            notificationId: scheduleId,
          },
        };
      });

      await LocalNotifications.schedule({ notifications: notifs });
      return true;
    }

    if (recurrence.frequency === 'hourly') {
      await LocalNotifications.schedule({
        notifications: [
          {
            id: numId,
            title,
            body,
            channelId: soundOn ? 'mdmi_channel' : 'mdmi_channel_silent',
            isExactNotification: false,
            isExactMandatory: false,
            schedule: {
              every: 'hour',
              allowWhileIdle: true,
            },
            smallIcon: 'ic_stat_mdmi_logo',
            iconColor: '#5E72E4',
            extra: {
              ...(extra || {}),
              scheduleId,
              id: scheduleId,
              notificationId: scheduleId,
            },
          },
        ],
      });
      return true;
    }

    // custom_hours: schedule next occurrence using exact intervalHours (without invalid repeats: true)
    const hours = Math.max(1, Number(recurrence.intervalHours) || 4);
    const nextDate = new Date(Date.now() + hours * 3600 * 1000);

    await LocalNotifications.schedule({
      notifications: [
        {
          id: numId,
          title,
          body,
          channelId: soundOn ? 'mdmi_channel' : 'mdmi_channel_silent',
          isExactNotification: false,
          isExactMandatory: false,
          schedule: {
            at: nextDate,
            allowWhileIdle: true,
          },
          smallIcon: 'ic_stat_mdmi_logo',
          iconColor: '#5E72E4',
          extra: {
            ...(extra || {}),
            scheduleId,
            id: scheduleId,
            notificationId: scheduleId,
          },
        },
      ],
    });
    return true;
  } catch (err) {
    console.warn('Native recurring schedule notice:', err);
    return false;
  }
}

/** Cancels a native scheduled notification */
export async function cancelNativeSchedule(scheduleId: string): Promise<boolean> {
  if (typeof window === 'undefined' || !Capacitor.isNativePlatform()) {
    return false;
  }
  try {
    const numId = getNumericNotificationId(scheduleId);
    const idsToCancel = [numId, numId + 1, numId + 2, numId + 3, numId + 4, numId + 5, numId + 6, numId + 7];
    await LocalNotifications.cancel({
      notifications: idsToCancel.map((id) => ({ id })),
    }).catch(() => {});
    return true;
  } catch {
    return false;
  }
}

/**
 * Synchronizes active schedules and automatic ministry rules into Capacitor LocalNotifications
 * ONLY when notification permission is already granted (never forces prompts or exact alarms).
 */
export async function syncAllSchedulesToNative(
  schedules: any[],
  defaultAutoRules?: any[]
): Promise<void> {
  if (typeof window === 'undefined' || !Capacitor.isNativePlatform()) {
    return;
  }

  try {
    const perm = await LocalNotifications.checkPermissions();
    if (perm.display !== 'granted') {
      return;
    }

    await ensureNotificationChannels();

    // 1. Process active schedules
    for (const item of schedules) {
      if (!item || !item.enabled || item.status === 'paused' || item.status === 'completed') {
        continue;
      }

      if (item.triggerType === 'timer' && item.scheduledAt) {
        const triggerDate = new Date(item.scheduledAt);
        if (triggerDate.getTime() > Date.now()) {
          await scheduleNativeTimer(item.id, item.title, item.body, triggerDate, {
            scheduleId: item.id,
            devotionalId: item.devotionalId,
            type: item.type,
          }).catch(() => {});
        }
      } else if (item.triggerType === 'recurring' && item.recurrence) {
        await scheduleNativeRecurring(item.id, item.title, item.body, item.recurrence, {
          scheduleId: item.id,
          devotionalId: item.devotionalId,
          type: item.type,
        }).catch(() => {});
      } else if (item.triggerType === 'auto_event' && item.recurrence) {
        await scheduleNativeRecurring(item.id, item.title, item.body, item.recurrence, {
          scheduleId: item.id,
          type: item.type,
          autoEventType: item.autoEventType,
        }).catch(() => {});
      }
    }

    // 2. Process default automatic rules only if NOT already represented in schedules
    if (defaultAutoRules && defaultAutoRules.length > 0) {
      for (const rule of defaultAutoRules) {
        if (!rule.recurrence) continue;
        const ruleId = `auto_rule_${rule.autoEventType || rule.type}`;
        const existing = schedules.find(
          (s) => s.autoEventType === rule.autoEventType || s.id === ruleId
        );
        if (existing) continue;

        await scheduleNativeRecurring(ruleId, rule.title, rule.body, rule.recurrence, {
          scheduleId: ruleId,
          type: rule.type,
          autoEventType: rule.autoEventType,
        }).catch(() => {});
      }
    }
  } catch (err) {
    console.warn('syncAllSchedulesToNative error:', err);
  }
}


