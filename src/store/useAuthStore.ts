import { create } from 'zustand';
import { UserProfile, DailyActivityItem, ReadingSessionRecord } from '../types';
import { useJournalStore } from './useJournalStore';
import { useBookmarkStore } from './useBookmarkStore';
import { useDevotionalStore } from './useDevotionalStore';
import { useNotificationStore } from './useNotificationStore';
import { Capacitor, registerPlugin } from '@capacitor/core';
import { diagnosticLogger } from '../services/loggerService';
import firebaseConfig from '../../firebase-applet-config.json';
import {
  auth,
  db,
  googleProvider,
  GoogleAuthProvider,
  signInWithPopup,
  signInWithRedirect,
  getRedirectResult,
  signInWithCredential,
  fbSignInAnonymously,
  linkWithPopup,
  fbSignOut,
  onAuthStateChanged,
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  sendPasswordResetEmail,
  sendEmailVerification,
  applyActionCode,
  updateProfile,
  doc,
  getDoc,
  setDoc,
  updateDoc,
  collection,
  getDocs,
  deleteDoc,
  onSnapshot,
} from '../lib/firebase';

export const BOOTSTRAP_ADMIN_EMAIL = 'ibitoyetimothy5@gmail.com';

const MdmiGoogleAuthPlugin = registerPlugin<{
  signIn: (opts?: { serverClientId?: string }) => Promise<{
    idToken?: string;
    email?: string;
    displayName?: string;
    photoUrl?: string;
  }>;
  getSigningInfo?: () => Promise<{ packageName?: string; sha1?: string; sha256?: string }>;
}>('MdmiGoogleAuth');

interface WeeklySummary {
  days: DailyActivityItem[];
  totalMinutes: number;
  changePercent: number;
  previousWeekMinutes: number;
}

interface AuthState {
  user: UserProfile | null;
  isAdmin: boolean;
  isLoading: boolean;
  error: string | null;
  initialize: () => void;
  signInAnonymously: () => Promise<void>;
  signInWithGoogle: () => Promise<{ success: boolean; error?: string; redirected?: boolean }>;
  registerWithEmail: (
    email: string,
    password: string,
    displayName: string
  ) => Promise<{ success: boolean; error?: string; verificationSent?: boolean }>;
  signInWithEmail: (email: string, password: string) => Promise<{ success: boolean; error?: string }>;
  sendPasswordReset: (email: string) => Promise<{ success: boolean; error?: string }>;
  resendVerificationEmail: () => Promise<{ success: boolean; error?: string }>;
  checkEmailVerification: () => Promise<boolean>;
  linkAccount: (email: string, displayName: string) => Promise<{ success: boolean; error?: string }>;
  signOut: () => Promise<void>;
  toggleAdminRole: () => Promise<void>;
  fetchAllRegisteredUsers: () => Promise<UserProfile[]>;
  promoteUserToAdmin: (targetUid: string) => Promise<{ success: boolean; error?: string }>;
  demoteUserFromAdmin: (targetUid: string, targetEmail?: string | null) => Promise<{ success: boolean; error?: string }>;
  adminVerifyDisciple: (targetUid: string) => Promise<{ success: boolean; error?: string }>;
  recordDevotionalRead: () => Promise<{ streakIncreased: boolean; milestone: number | null }>;
  recordReadingSession: (
    devotionalId: string,
    devotionalTitle: string,
    minutes?: number
  ) => Promise<{ streakIncreased: boolean; milestone: number | null; totalMinutes: number; currentStreak: number }>;
  getWeeklyActivity: () => WeeklySummary;
  updateNotificationSettings: (enabled: boolean, reminderTime: string) => Promise<void>;
  updateUserProfile: (updates: Partial<UserProfile>) => Promise<void>;
}

const STORAGE_KEY_USER = 'mdmi_user_profile';
const STORAGE_KEY_GUEST_ID = 'mdmi_guest_uid';

function withNetworkTimeout<T>(promise: Promise<T>, timeoutMs = 12000, label = 'Network request'): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`${label} timed out on a slow connection. Please try again.`));
    }, timeoutMs);
    promise
      .then((res) => {
        clearTimeout(timer);
        resolve(res);
      })
      .catch((err) => {
        clearTimeout(timer);
        reject(err);
      });
  });
}

function formatLocalDate(d: Date): string {
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function computeAccurateUserMinutes(profile?: Partial<UserProfile> | null): number {
  if (!profile) return 0;
  const logsSum = profile.readingLogs
    ? Object.values(profile.readingLogs).reduce((acc, m) => acc + (typeof m === 'number' && !isNaN(m) ? m : 0), 0)
    : 0;
  const raw = typeof profile.totalMinutesRead === 'number' && !isNaN(profile.totalMinutesRead)
    ? profile.totalMinutesRead
    : 0;
  // Eliminate dummy seed values (65, 68) and return highest valid metric
  const cleanRaw = raw === 65 || raw === 68 ? 0 : raw;
  return Math.max(cleanRaw, logsSum);
}

const createLocalGuest = (): UserProfile => {
  let guestId = localStorage.getItem(STORAGE_KEY_GUEST_ID);
  if (!guestId) {
    guestId = 'guest_' + Math.random().toString(36).substring(2, 10);
    localStorage.setItem(STORAGE_KEY_GUEST_ID, guestId);
  }

  let streak = 0;
  let totalMinutes = 0;
  let completed = 0;
  let readingLogs: Record<string, number> = {};
  let lastReadAt: string | null = null;

  try {
    const cached = localStorage.getItem(STORAGE_KEY_USER);
    if (cached) {
      const parsed = JSON.parse(cached);
      if (typeof parsed.streakCount === 'number' && parsed.streakCount !== 3) streak = parsed.streakCount;
      if (parsed.readingLogs && typeof parsed.readingLogs === 'object') readingLogs = parsed.readingLogs;
      totalMinutes = computeAccurateUserMinutes(parsed);
      if (typeof parsed.completedDevotionalsCount === 'number' && parsed.completedDevotionalsCount !== 5 && parsed.completedDevotionalsCount !== 4) completed = parsed.completedDevotionalsCount;
      if (parsed.lastReadAt) lastReadAt = parsed.lastReadAt;
    }
  } catch {
    // ignore
  }

  return {
    uid: guestId,
    displayName: null,
    email: null,
    isAnonymous: true,
    role: 'user',
    streakCount: streak,
    totalMinutesRead: totalMinutes,
    completedDevotionalsCount: completed,
    readingLogs,
    lastReadAt,
    expoPushToken: null,
    notificationsEnabled: false,
    reminderTime: '07:00',
    createdAt: new Date().toISOString(),
  };
};

let activeUserDocUnsub: (() => void) | null = null;
let authStorageListenerAttached = false;

export const useAuthStore = create<AuthState>((set, get) => {
  const attachUserRealtimeListener = (uid: string) => {
    if (activeUserDocUnsub) {
      activeUserDocUnsub();
      activeUserDocUnsub = null;
    }

    try {
      const userDocRef = doc(db, 'users', uid);
      activeUserDocUnsub = onSnapshot(
        userDocRef,
        (snap: any) => {
          if (snap.exists()) {
            const snapData = snap.data() as UserProfile;
            const current = get().user;
            const isBootstrapEmail =
              (snapData.email || current?.email || '').toLowerCase().trim() ===
              BOOTSTRAP_ADMIN_EMAIL.toLowerCase();
            const effectiveAdmin = snapData.role === 'admin' || isBootstrapEmail;

            const updatedProfile: UserProfile = {
              ...current,
              ...snapData,
              uid,
              totalMinutesRead: computeAccurateUserMinutes(snapData),
              role: effectiveAdmin ? 'admin' : 'user',
            };

            localStorage.setItem(STORAGE_KEY_USER, JSON.stringify(updatedProfile));
            set({
              user: updatedProfile,
              isAdmin: effectiveAdmin,
            });
          }
        },
        (err: any) => {
          console.info('User doc real-time sync notice:', err.message);
        }
      );
    } catch (err) {
      console.warn('User listener setup notice:', err);
    }
  };

  // Cross-tab real-time user storage synchronization
  if (typeof window !== 'undefined' && !authStorageListenerAttached) {
    authStorageListenerAttached = true;
    window.addEventListener('storage', (e) => {
      if (e.key === STORAGE_KEY_USER && e.newValue) {
        try {
          const parsed = JSON.parse(e.newValue) as UserProfile;
          if (parsed && parsed.uid) {
            const isBootstrapEmail =
              parsed.email?.toLowerCase().trim() === BOOTSTRAP_ADMIN_EMAIL.toLowerCase();
            const effectiveAdmin = parsed.role === 'admin' || isBootstrapEmail;
            set({
              user: parsed,
              isAdmin: effectiveAdmin,
            });
            // Also notify dependent stores
            useJournalStore.getState().initializeJournal(parsed.uid);
            useBookmarkStore.getState().initializeBookmarks(parsed.uid);
          }
        } catch {
          // ignore
        }
      }
    });
  }

  return {
  user: null,
  isAdmin: false,
  isLoading: true,
  error: null,

  initialize: () => {
    // 1. Instantly populate with local user state so UI renders with zero layout delay
    try {
      const stored = localStorage.getItem(STORAGE_KEY_USER);
      if (stored) {
        const parsed = JSON.parse(stored) as UserProfile;
        if (!parsed.readingLogs) {
          parsed.readingLogs = {};
        }
        parsed.totalMinutesRead = computeAccurateUserMinutes(parsed);
        if (parsed.completedDevotionalsCount === undefined || parsed.completedDevotionalsCount === 4 || parsed.completedDevotionalsCount === 5) {
          parsed.completedDevotionalsCount = 0;
        }
        if (parsed.streakCount === undefined || parsed.streakCount === 3) {
          parsed.streakCount = Object.keys(parsed.readingLogs).length > 0 ? 1 : 0;
        }

        const isBootstrapEmail =
          parsed.email?.toLowerCase().trim() === BOOTSTRAP_ADMIN_EMAIL.toLowerCase();
        const effectiveAdmin = parsed.role === 'admin' || isBootstrapEmail;

        const initialUser: UserProfile = {
          ...parsed,
          role: effectiveAdmin ? 'admin' : 'user',
        };
        set({
          user: initialUser,
          isAdmin: effectiveAdmin,
          isLoading: false,
        });
        useNotificationStore.getState().bindUserContext(initialUser);
      } else {
        const guest = createLocalGuest();
        localStorage.setItem(STORAGE_KEY_USER, JSON.stringify(guest));
        set({ user: guest, isAdmin: false, isLoading: false });
        useNotificationStore.getState().bindUserContext(guest);
      }
    } catch {
      const guest = createLocalGuest();
      set({ user: guest, isAdmin: false, isLoading: false });
      useNotificationStore.getState().bindUserContext(guest);
    }

    // 2. Check for incoming Firebase Auth action codes in the URL (e.g. Email Verification links)
    if (typeof window !== 'undefined') {
      try {
        const urlParams = new URLSearchParams(window.location.search);
        const mode = urlParams.get('mode');
        const oobCode = urlParams.get('oobCode');

        if (mode === 'verifyEmail' && oobCode) {
          applyActionCode(auth, oobCode)
            .then(async () => {
              console.info('Email verified successfully via email link action code.');
              if (auth.currentUser) {
                await auth.currentUser.reload();
                const currentProfile = get().user;
                if (currentProfile) {
                  const updated = { ...currentProfile, emailVerified: true };
                  localStorage.setItem(STORAGE_KEY_USER, JSON.stringify(updated));
                  set({ user: updated });
                  try {
                    await updateDoc(doc(db, 'users', auth.currentUser.uid), {
                      emailVerified: true,
                    });
                  } catch {
                    // ignore
                  }
                }
              }
              // Clean URL query params so verification doesn't re-trigger
              const cleanUrl = window.location.pathname;
              window.history.replaceState({}, document.title, cleanUrl);
            })
            .catch((codeErr) => {
              console.warn('Notice processing email verification link code:', codeErr);
            });
        }
      } catch (paramErr) {
        console.warn('URL param parse notice:', paramErr);
      }
    }

    // 2b. Check pending Google Sign-In redirect result on mobile web browsers before anonymous sign-in runs
    let redirectCheckPromise: Promise<void> = Promise.resolve();
    if (typeof window !== 'undefined' && !Capacitor.isNativePlatform()) {
      redirectCheckPromise = getRedirectResult(auth)
        .then((res) => {
          if (res?.user) {
            diagnosticLogger.logInfo('Completed Google redirect sign-in on mobile web');
          }
        })
        .catch((redirErr: any) => {
          diagnosticLogger.logWarn('Google redirect result notice:', redirErr?.code || redirErr?.message);
          if (redirErr?.code === 'auth/unauthorized-domain') {
            set({
              error: `Unauthorized domain (${window.location.hostname}). Please add this domain in Firebase Console > Authentication > Authorized domains, or sign in with Email & Password.`,
            });
          } else if (redirErr?.code === 'auth/network-request-failed') {
            set({
              error: 'Slow or offline network during Google sign-in. Please try again when connected.',
            });
          }
        });
    }

    // 3. Attach Firebase Auth listener
    onAuthStateChanged(auth, async (fbUser) => {
      if (fbUser) {
        try {
          const userEmail = (fbUser.email || '').toLowerCase().trim();
          const isBootstrapAdmin = userEmail === BOOTSTRAP_ADMIN_EMAIL.toLowerCase();

          // Check if explicit authorization exists in /admins/{uid}
          let hasAdminDoc = false;
          try {
            const adminDocSnap = await getDoc(doc(db, 'admins', fbUser.uid));
            if (adminDocSnap.exists()) {
              hasAdminDoc = true;
            }
          } catch {
            // ignore
          }

          // If bootstrapped admin, guarantee doc in /admins/{uid}
          if (isBootstrapAdmin && !hasAdminDoc) {
            try {
              await setDoc(doc(db, 'admins', fbUser.uid), {
                uid: fbUser.uid,
                email: fbUser.email,
                role: 'admin',
                promotedAt: new Date().toISOString(),
                promotedBy: 'system_bootstrap',
              });
              hasAdminDoc = true;
            } catch (adminErr) {
              console.warn('Admin record write notice:', adminErr);
            }
          }

          // GUEST SESSIONS: If anonymous, do NOT create or fetch document in Firestore 'users' collection!
          // Guest users operate locally so they are NOT added to the disciples roster.
          if (fbUser.isAnonymous) {
            const guestProfile: UserProfile = {
              uid: fbUser.uid,
              displayName: null,
              email: null,
              emailVerified: false,
              isAnonymous: true,
              role: 'user',
              streakCount: 0,
              totalMinutesRead: 0,
              completedDevotionalsCount: 0,
              readingLogs: {},
              lastReadAt: null,
              expoPushToken: null,
              notificationsEnabled: false,
              reminderTime: '07:00',
              createdAt: new Date().toISOString(),
            };
            localStorage.setItem(STORAGE_KEY_USER, JSON.stringify(guestProfile));
            set({
              user: guestProfile,
              isAdmin: false,
              isLoading: false,
              error: null,
            });
            useNotificationStore.getState().bindUserContext(guestProfile);
            return;
          }

          const userDocRef = doc(db, 'users', fbUser.uid);
          const userDocSnap = await getDoc(userDocRef);

          if (userDocSnap.exists()) {
            const data = userDocSnap.data() as UserProfile;
            const isDocAdmin = data.role === 'admin';
            const finalRole: 'user' | 'admin' =
              isBootstrapAdmin || hasAdminDoc || isDocAdmin ? 'admin' : 'user';

            const updatedProfile: UserProfile = {
              ...data,
              uid: fbUser.uid,
              displayName: data.displayName || fbUser.displayName,
              email: fbUser.email || data.email,
              emailVerified: fbUser.emailVerified,
              photoUrl: data.photoUrl || fbUser.photoURL || null,
              bannerUrl: data.bannerUrl || null,
              role: finalRole,
              isAnonymous: false,
              streakCount: data.streakCount ?? 0,
              readingLogs: data.readingLogs || {},
              totalMinutesRead: data.totalMinutesRead ?? 0,
              completedDevotionalsCount: data.completedDevotionalsCount ?? 0,
              lastReadAt: data.lastReadAt || null,
            };

            // If role needed to be synchronized to admin in Firestore
            if (finalRole === 'admin' && data.role !== 'admin') {
              try {
                await updateDoc(userDocRef, { role: 'admin' });
              } catch {
                // ignore
              }
            }

            localStorage.setItem(STORAGE_KEY_USER, JSON.stringify(updatedProfile));
            set({
              user: updatedProfile,
              isAdmin: finalRole === 'admin',
              isLoading: false,
              error: null,
            });

            // Auto-refresh journals, bookmarks, and attach real-time user profile listener for other sessions
            attachUserRealtimeListener(fbUser.uid);
            useJournalStore.getState().initializeJournal(fbUser.uid);
            useBookmarkStore.getState().initializeBookmarks(fbUser.uid);
            useNotificationStore.getState().bindUserContext(updatedProfile);
          } else {
            const finalRole: 'user' | 'admin' = isBootstrapAdmin ? 'admin' : 'user';
            const newProfile: UserProfile = {
              uid: fbUser.uid,
              displayName: fbUser.displayName || 'Devoted Disciple',
              email: fbUser.email || null,
              emailVerified: fbUser.emailVerified,
              photoUrl: fbUser.photoURL || null,
              bannerUrl: null,
              isAnonymous: false,
              role: finalRole,
              streakCount: 0,
              totalMinutesRead: 0,
              completedDevotionalsCount: 0,
              readingLogs: {},
              lastReadAt: null,
              expoPushToken: null,
              notificationsEnabled: false,
              reminderTime: '07:00',
              createdAt: new Date().toISOString(),
            };

            try {
              await setDoc(userDocRef, newProfile);
            } catch (writeErr) {
              console.warn('User profile initial write notice:', writeErr);
            }

            localStorage.setItem(STORAGE_KEY_USER, JSON.stringify(newProfile));
            set({
              user: newProfile,
              isAdmin: finalRole === 'admin',
              isLoading: false,
              error: null,
            });

            // Auto-refresh journals, bookmarks, and attach real-time user profile listener for other sessions
            attachUserRealtimeListener(fbUser.uid);
            useJournalStore.getState().initializeJournal(fbUser.uid);
            useBookmarkStore.getState().initializeBookmarks(fbUser.uid);
            useNotificationStore.getState().bindUserContext(newProfile);
          }
        } catch (err) {
          console.warn('Firestore user fetch notice (using cached state):', err);
          set({ isLoading: false });
        }
      } else {
        await redirectCheckPromise;
        if (auth.currentUser) return;
        // Attempt anonymous sign-in in the background
        try {
          await fbSignInAnonymously(auth);
        } catch (anonErr: any) {
          console.info('Operating with local guest session.');
          const guest = get().user || createLocalGuest();
          set({ user: guest, isLoading: false });
          useNotificationStore.getState().bindUserContext(guest);
        }
      }
    });
  },

  signInAnonymously: async () => {
    try {
      await fbSignInAnonymously(auth);
    } catch {
      const guest = createLocalGuest();
      set({ user: guest, isAdmin: false });
    }
  },

  signInWithGoogle: async () => {
    if (get().isLoading && get().user && !get().user?.isAnonymous) {
      return { success: true };
    }
    set({ isLoading: true, error: null });

    try {
      let fbUser: any;

      const isNative =
        typeof window !== 'undefined' &&
        (Capacitor.isNativePlatform() ||
          Capacitor.getPlatform() === 'android' ||
          Capacitor.getPlatform() === 'ios' ||
          window.location.protocol === 'capacitor:');

      const webClientId =
        firebaseConfig.oAuthClientId ||
        '266035394687-ds6c2dv728ndnn3s32umvqo9uoptc2km.apps.googleusercontent.com';

      if (isNative) {
        let idToken: string | undefined;

        // 1. Prefer native MdmiGoogleAuth plugin on Android (avoids scopes JSONArray crash & blocking tokeninfo HTTP call)
        try {
          const nativeResult = await MdmiGoogleAuthPlugin.signIn({ serverClientId: webClientId });
          idToken = nativeResult?.idToken;
        } catch (mdmiPluginErr: any) {
          const errCode = String(mdmiPluginErr?.code || '');
          const errMsg = String(mdmiPluginErr?.message || '').toLowerCase();
          const isUnimplemented =
            errCode === 'UNIMPLEMENTED' ||
            errMsg.includes('not implemented') ||
            errMsg.includes('unimplemented');

          if (!isUnimplemented) {
            throw mdmiPluginErr;
          }

          // 2. Fallback to @codetrix-studio/capacitor-google-auth (iOS or older APK binary) with awaited initialize + string scopes
          const { GoogleAuth } = await import('@codetrix-studio/capacitor-google-auth');
          await GoogleAuth.initialize({
            clientId: webClientId,
            serverClientId: webClientId,
            scopes: 'profile,email',
            grantOfflineAccess: false,
          } as any);
          const googleUser = await GoogleAuth.signIn();
          idToken = googleUser?.authentication?.idToken || (googleUser as any)?.idToken;
        }

        if (!idToken) {
          throw new Error('Google Sign-In failed to retrieve an authentication token.');
        }

        const credential = GoogleAuthProvider.credential(idToken);
        const userCredential = await withNetworkTimeout(
          signInWithCredential(auth, credential),
          20000,
          'Google account verification'
        );
        fbUser = userCredential.user;
      } else {
        try {
          const credential = await signInWithPopup(auth, googleProvider);
          fbUser = credential.user;
        } catch (popupErr: any) {
          const code = popupErr?.code || '';
          const isInIframe = typeof window !== 'undefined' && window.self !== window.top;
          const canRedirectFallback =
            !isInIframe &&
            (code === 'auth/popup-blocked' ||
              code === 'auth/operation-not-supported-in-this-environment' ||
              code === 'auth/cancelled-popup-request');

          if (canRedirectFallback) {
            diagnosticLogger.logWarn('Mobile popup blocked/unsupported; switching to Google redirect flow:', code);
            await signInWithRedirect(auth, googleProvider);
            return { success: true, redirected: true };
          }
          throw popupErr;
        }
      }

      const userEmail = (fbUser.email || '').toLowerCase().trim();
      const isBootstrapAdmin = userEmail === BOOTSTRAP_ADMIN_EMAIL.toLowerCase();

      // Check /admins/{uid}
      let hasAdminDoc = false;
      try {
        const adminDocSnap = await getDoc(doc(db, 'admins', fbUser.uid));
        if (adminDocSnap.exists()) {
          hasAdminDoc = true;
        }
      } catch {
        // ignore
      }

      if (isBootstrapAdmin && !hasAdminDoc) {
        try {
          await setDoc(doc(db, 'admins', fbUser.uid), {
            uid: fbUser.uid,
            email: fbUser.email,
            role: 'admin',
            promotedAt: new Date().toISOString(),
            promotedBy: 'system_bootstrap',
          });
          hasAdminDoc = true;
        } catch (err) {
          console.warn('Admin record write notice:', err);
        }
      }

      const userDocRef = doc(db, 'users', fbUser.uid);
      const prev = get().user;

      let profile: UserProfile;
      try {
        const userDocSnap = await getDoc(userDocRef);

        if (userDocSnap.exists()) {
          const snapData = userDocSnap.data() as UserProfile;
          const isDocAdmin = snapData.role === 'admin';
          const finalRole: 'user' | 'admin' =
            isBootstrapAdmin || hasAdminDoc || isDocAdmin ? 'admin' : 'user';

          // Merge previous guest reading activity so disciple never loses their progress
          const mergedLogs = { ...(snapData.readingLogs || {}) };
          if (prev?.readingLogs) {
            Object.entries(prev.readingLogs).forEach(([date, mins]) => {
              mergedLogs[date] = Math.max(mergedLogs[date] || 0, mins);
            });
          }

          const streak = Math.max(snapData.streakCount ?? 0, prev?.streakCount ?? 0);
          const completed = Math.max(snapData.completedDevotionalsCount ?? 0, prev?.completedDevotionalsCount ?? 0);
          const totalMinutes = computeAccurateUserMinutes({
            totalMinutesRead: Math.max(snapData.totalMinutesRead ?? 0, prev?.totalMinutesRead ?? 0),
            readingLogs: mergedLogs,
          });

          profile = {
            ...snapData,
            displayName: fbUser.displayName || snapData.displayName || 'Devoted Disciple',
            email: fbUser.email || snapData.email,
            photoUrl: fbUser.photoURL || snapData.photoUrl || null,
            role: finalRole,
            isAnonymous: false,
            streakCount: streak,
            readingLogs: mergedLogs,
            totalMinutesRead: totalMinutes,
            completedDevotionalsCount: completed,
            lastReadAt: snapData.lastReadAt || prev?.lastReadAt || null,
          };

          await updateDoc(userDocRef, {
            displayName: profile.displayName,
            email: profile.email,
            photoUrl: profile.photoUrl,
            role: finalRole,
            isAnonymous: false,
            streakCount: profile.streakCount,
            readingLogs: profile.readingLogs,
            totalMinutesRead: profile.totalMinutesRead,
            completedDevotionalsCount: profile.completedDevotionalsCount,
          });
        } else {
          const finalRole: 'user' | 'admin' = isBootstrapAdmin ? 'admin' : 'user';
          const mergedLogs = { ...(prev?.readingLogs || {}) };
          const totalMinutes = computeAccurateUserMinutes({
            totalMinutesRead: prev?.totalMinutesRead ?? 0,
            readingLogs: mergedLogs,
          });

          profile = {
            uid: fbUser.uid,
            displayName: fbUser.displayName || 'Devoted Disciple',
            email: fbUser.email,
            photoUrl: fbUser.photoURL || null,
            isAnonymous: false,
            role: finalRole,
            streakCount: prev?.streakCount ?? 0,
            totalMinutesRead: totalMinutes,
            completedDevotionalsCount: prev?.completedDevotionalsCount ?? 0,
            readingLogs: mergedLogs,
            lastReadAt: prev?.lastReadAt || null,
            expoPushToken: null,
            notificationsEnabled: false,
            reminderTime: '07:00',
            createdAt: new Date().toISOString(),
          };
          await setDoc(userDocRef, profile);
        }
      } catch {
        const finalRole: 'user' | 'admin' = isBootstrapAdmin ? 'admin' : 'user';
        const mergedLogs = { ...(prev?.readingLogs || {}) };
        const totalMinutes = computeAccurateUserMinutes({
          totalMinutesRead: prev?.totalMinutesRead ?? 0,
          readingLogs: mergedLogs,
        });

        profile = {
          uid: fbUser.uid,
          displayName: fbUser.displayName || 'Devoted Disciple',
          email: fbUser.email,
          photoUrl: fbUser.photoURL || null,
          isAnonymous: false,
          role: finalRole,
          streakCount: prev?.streakCount ?? 0,
          totalMinutesRead: totalMinutes,
          completedDevotionalsCount: prev?.completedDevotionalsCount ?? 0,
          readingLogs: mergedLogs,
          lastReadAt: prev?.lastReadAt || null,
          expoPushToken: null,
          notificationsEnabled: false,
          reminderTime: '07:00',
          createdAt: new Date().toISOString(),
        };
      }

      localStorage.setItem(STORAGE_KEY_USER, JSON.stringify(profile));
      attachUserRealtimeListener(fbUser.uid);
      useJournalStore.getState().initializeJournal(fbUser.uid);
      useBookmarkStore.getState().initializeBookmarks(fbUser.uid);
      useNotificationStore.getState().bindUserContext(profile);

      set({
        user: profile,
        isAdmin: profile.role === 'admin',
        isLoading: false,
        error: null,
      });
      return { success: true };
    } catch (err: any) {
      console.warn('Google Sign-In Notice:', err);
      const errCode = String(err?.code || '');
      const errMsg = String(err?.message || '');
      const lowerMsg = errMsg.toLowerCase();

      diagnosticLogger.logError('Google Sign-In failed on device', {
        code: errCode,
        message: errMsg,
      });

      if (
        lowerMsg.includes('cancel') ||
        lowerMsg.includes('12501') ||
        errCode === '12501' ||
        errCode === 'auth/popup-closed-by-user' ||
        errCode === 'auth/user-cancelled'
      ) {
        set({ isLoading: false, error: null });
        return { success: false, error: 'Sign in was cancelled.' };
      }

      let errorMessage =
        'Unable to complete Google Sign-In right now. Please try again or sign in with your Email & Password below.';

      if (
        errCode === 'auth/network-request-failed' ||
        errCode === '7' ||
        lowerMsg.includes('network') ||
        lowerMsg.includes('timed out') ||
        lowerMsg.includes('status 7')
      ) {
        errorMessage =
          'Network connection is slow or offline. Please check your mobile internet and try again.';
      } else if (errCode === 'auth/popup-blocked' || lowerMsg.includes('popup-blocked')) {
        errorMessage =
          'Your mobile browser blocked the Google sign-in popup. Please allow popups for this site or sign in with Email & Password below.';
      } else if (
        errCode === 'auth/unauthorized-domain' ||
        lowerMsg.includes('unauthorized-domain')
      ) {
        const host = typeof window !== 'undefined' ? window.location.hostname : 'this domain';
        errorMessage = `This domain (${host}) is not authorized for Google Sign-In yet. Please sign in with Email & Password below.`;
      } else if (errCode === 'auth/operation-not-allowed') {
        errorMessage =
          'Google Sign-In is currently disabled in Firebase Authentication. Please sign in with Email & Password below.';
      } else if (errCode === 'auth/account-exists-with-different-credential') {
        errorMessage =
          'An account already exists for this email using a password. Please sign in with your Email & Password below.';
      } else if (
        errCode === '10' ||
        errCode === '12500' ||
        lowerMsg.includes('status 10') ||
        lowerMsg.includes('status 12500') ||
        lowerMsg.includes('developer_error')
      ) {
        const shaMatch = errMsg.match(/SHA-1:\s*([A-Fa-f0-9:]+)/);
        const shaInfo = shaMatch ? ` [SHA-1: ${shaMatch[1]}]` : '';
        errorMessage =
          'Google Sign-In Play Services configuration mismatch on this build (code ' +
          (errCode || '10') +
          ')' +
          shaInfo +
          '. Please update the app or sign in with Email & Password below.';
      } else if (errCode === 'auth/web-storage-unsupported' || errCode === 'auth/operation-not-supported-in-this-environment') {
        errorMessage =
          'This mobile browser restricts Google Sign-In storage or popups. Open in Chrome/Safari or sign in with Email & Password below.';
      }

      set({ isLoading: false, error: errorMessage });
      return { success: false, error: errorMessage };
    }
  },

  registerWithEmail: async (email: string, password: string, displayName: string) => {
    set({ isLoading: true, error: null });
    const cleanEmail = email.trim().toLowerCase();
    const cleanName = displayName.trim() || 'Devoted Disciple';

    try {
      const userCredential = await withNetworkTimeout(
        createUserWithEmailAndPassword(auth, cleanEmail, password),
        14000,
        'Account registration'
      );
      const fbUser = userCredential.user;

      try {
        await updateProfile(fbUser, { displayName: cleanName });
      } catch (profileErr) {
        console.warn('Profile name update notice:', profileErr);
      }

      let verificationSent = false;
      try {
        await withNetworkTimeout(sendEmailVerification(fbUser), 10000, 'Verification email');
        verificationSent = true;
      } catch (verErr) {
        console.warn('Verification email dispatch notice:', verErr);
      }

      const isBootstrapAdmin = cleanEmail === BOOTSTRAP_ADMIN_EMAIL.toLowerCase();
      const finalRole: 'user' | 'admin' = isBootstrapAdmin ? 'admin' : 'user';

      if (isBootstrapAdmin) {
        try {
          await setDoc(doc(db, 'admins', fbUser.uid), {
            uid: fbUser.uid,
            email: cleanEmail,
            role: 'admin',
            promotedAt: new Date().toISOString(),
            promotedBy: 'bootstrap_registration',
          });
        } catch (adminErr) {
          console.warn('Admin record write notice:', adminErr);
        }
      }

      const newProfile: UserProfile = {
        uid: fbUser.uid,
        displayName: cleanName,
        email: cleanEmail,
        emailVerified: fbUser.emailVerified,
        isAnonymous: false,
        role: finalRole,
        streakCount: 0,
        totalMinutesRead: 0,
        completedDevotionalsCount: 0,
        readingLogs: {},
        lastReadAt: null,
        expoPushToken: null,
        notificationsEnabled: false,
        reminderTime: '07:00',
        createdAt: new Date().toISOString(),
      };

      try {
        await withNetworkTimeout(setDoc(doc(db, 'users', fbUser.uid), newProfile), 8000, 'Profile save');
      } catch (firestoreErr) {
        console.warn('Firestore profile registration notice:', firestoreErr);
      }

      localStorage.setItem(STORAGE_KEY_USER, JSON.stringify(newProfile));
      useNotificationStore.getState().bindUserContext(newProfile);
      set({
        user: newProfile,
        isAdmin: finalRole === 'admin',
        isLoading: false,
        error: null,
      });

      return { success: true, verificationSent };
    } catch (err: any) {
      console.warn('Registration error:', err);
      let errorMsg = 'Failed to register account. Please check your details.';
      if (err.code === 'auth/operation-not-allowed') {
        errorMsg = 'Email/Password sign-in is disabled in your Firebase Console. Please open the Firebase Console, go to Authentication > Sign-in method, and enable Email/Password.';
      } else if (err.code === 'auth/email-already-in-use') {
        errorMsg = 'This email is already registered. Please sign in or use Forgot Password.';
      } else if (err.code === 'auth/weak-password') {
        errorMsg = 'Password should be at least 6 characters.';
      } else if (err.code === 'auth/invalid-email') {
        errorMsg = 'Please enter a valid email address.';
      } else if (err.code === 'auth/network-request-failed') {
        errorMsg = 'Network connection is unstable. Please check your internet and try again.';
      } else if (err.message) {
        errorMsg = err.message;
      }
      set({ isLoading: false, error: errorMsg });
      return { success: false, error: errorMsg };
    }
  },

  signInWithEmail: async (email: string, password: string) => {
    set({ isLoading: true, error: null });
    const cleanEmail = email.trim().toLowerCase();

    try {
      const userCredential = await withNetworkTimeout(
        signInWithEmailAndPassword(auth, cleanEmail, password),
        14000,
        'Sign-in'
      );
      const fbUser = userCredential.user;
      const isBootstrapAdmin = cleanEmail === BOOTSTRAP_ADMIN_EMAIL.toLowerCase();

      // Check /admins/{uid}
      let hasAdminDoc = false;
      try {
        const adminDocSnap = await withNetworkTimeout(getDoc(doc(db, 'admins', fbUser.uid)), 6000, 'Admin lookup');
        if (adminDocSnap.exists()) {
          hasAdminDoc = true;
        }
      } catch {
        // ignore
      }

      if (isBootstrapAdmin && !hasAdminDoc) {
        try {
          await setDoc(doc(db, 'admins', fbUser.uid), {
            uid: fbUser.uid,
            email: cleanEmail,
            role: 'admin',
            promotedAt: new Date().toISOString(),
            promotedBy: 'bootstrap_signin',
          });
          hasAdminDoc = true;
        } catch {
          // ignore
        }
      }

      const userDocRef = doc(db, 'users', fbUser.uid);
      let profile: UserProfile;

      try {
        const userDocSnap = await withNetworkTimeout(getDoc(userDocRef), 7000, 'Profile fetch');

        if (userDocSnap.exists()) {
          const snapData = userDocSnap.data() as UserProfile;
          const isDocAdmin = snapData.role === 'admin';
          const finalRole: 'user' | 'admin' =
            isBootstrapAdmin || hasAdminDoc || isDocAdmin ? 'admin' : 'user';

          profile = {
            ...snapData,
            uid: fbUser.uid,
            displayName: fbUser.displayName || snapData.displayName || 'Devoted Disciple',
            email: cleanEmail,
            emailVerified: fbUser.emailVerified,
            role: finalRole,
            isAnonymous: false,
            streakCount: snapData.streakCount ?? 0,
            readingLogs: snapData.readingLogs || {},
            totalMinutesRead: snapData.totalMinutesRead ?? 0,
            completedDevotionalsCount: snapData.completedDevotionalsCount ?? 0,
            lastReadAt: snapData.lastReadAt || null,
          };

          updateDoc(userDocRef, {
            displayName: profile.displayName,
            email: cleanEmail,
            role: finalRole,
            isAnonymous: false,
            emailVerified: fbUser.emailVerified,
          }).catch(() => {});
        } else {
          const finalRole: 'user' | 'admin' = isBootstrapAdmin ? 'admin' : 'user';
          profile = {
            uid: fbUser.uid,
            displayName: fbUser.displayName || 'Devoted Disciple',
            email: cleanEmail,
            emailVerified: fbUser.emailVerified,
            isAnonymous: false,
            role: finalRole,
            streakCount: 0,
            totalMinutesRead: 0,
            completedDevotionalsCount: 0,
            readingLogs: {},
            lastReadAt: null,
            expoPushToken: null,
            notificationsEnabled: false,
            reminderTime: '07:00',
            createdAt: new Date().toISOString(),
          };
          setDoc(userDocRef, profile).catch(() => {});
        }
      } catch {
        const finalRole: 'user' | 'admin' = isBootstrapAdmin ? 'admin' : 'user';
        profile = {
          uid: fbUser.uid,
          displayName: fbUser.displayName || 'Devoted Disciple',
          email: cleanEmail,
          emailVerified: fbUser.emailVerified,
          isAnonymous: false,
          role: finalRole,
          streakCount: 0,
          totalMinutesRead: 0,
          completedDevotionalsCount: 0,
          readingLogs: {},
          lastReadAt: null,
          expoPushToken: null,
          notificationsEnabled: false,
          reminderTime: '07:00',
          createdAt: new Date().toISOString(),
        };
      }

      localStorage.setItem(STORAGE_KEY_USER, JSON.stringify(profile));
      useNotificationStore.getState().bindUserContext(profile);
      set({
        user: profile,
        isAdmin: profile.role === 'admin',
        isLoading: false,
        error: null,
      });

      return { success: true };
    } catch (err: any) {
      console.warn('Sign-in error:', err);
      let errorMsg = 'Failed to sign in. Please verify your credentials.';
      if (err.code === 'auth/operation-not-allowed') {
        errorMsg = 'Email/Password sign-in is disabled in your Firebase Console. Please open the Firebase Console, go to Authentication > Sign-in method, and enable Email/Password.';
      } else if (
        err.code === 'auth/user-not-found' ||
        err.code === 'auth/wrong-password' ||
        err.code === 'auth/invalid-credential'
      ) {
        errorMsg = 'Invalid email or password. Please try again.';
      } else if (err.code === 'auth/invalid-email') {
        errorMsg = 'Please enter a valid email address.';
      } else if (err.code === 'auth/too-many-requests') {
        errorMsg = 'Access temporarily locked due to many failed attempts. Try again later or reset password.';
      } else if (err.code === 'auth/network-request-failed') {
        errorMsg = 'Network connection is unstable or slow. Please check your internet and try again.';
      } else if (err.message) {
        errorMsg = err.message;
      }
      set({ isLoading: false, error: errorMsg });
      return { success: false, error: errorMsg };
    }
  },

  sendPasswordReset: async (email: string) => {
    const cleanEmail = email.trim().toLowerCase();
    if (!cleanEmail || !cleanEmail.includes('@')) {
      return { success: false, error: 'Please enter a valid email address.' };
    }

    try {
      await withNetworkTimeout(sendPasswordResetEmail(auth, cleanEmail), 12000, 'Password reset');
      return { success: true };
    } catch (err: any) {
      console.warn('Password reset error:', err);
      let errorMsg = 'Failed to send password reset email.';
      if (err.code === 'auth/user-not-found') {
        errorMsg = 'No registered disciple found with that email address.';
      } else if (err.code === 'auth/invalid-email') {
        errorMsg = 'Please enter a valid email address.';
      } else if (err.code === 'auth/network-request-failed') {
        errorMsg = 'Slow or offline network. Please try again when connected.';
      } else if (err.message) {
        errorMsg = err.message;
      }
      return { success: false, error: errorMsg };
    }
  },

  resendVerificationEmail: async () => {
    const currentFbUser = auth.currentUser;
    if (!currentFbUser) {
      return { success: false, error: 'No active authenticated user found. Please sign in.' };
    }

    try {
      if (typeof window !== 'undefined') {
        const actionCodeSettings = {
          url: window.location.origin,
          handleCodeInApp: true,
        };
        await withNetworkTimeout(
          sendEmailVerification(currentFbUser, actionCodeSettings),
          12000,
          'Verification email'
        );
      } else {
        await withNetworkTimeout(sendEmailVerification(currentFbUser), 12000, 'Verification email');
      }
      return { success: true };
    } catch (err: any) {
      console.info('Retrying verification email without actionCodeSettings URL:', err);
      try {
        await withNetworkTimeout(sendEmailVerification(currentFbUser), 10000, 'Verification retry');
        return { success: true };
      } catch (fallbackErr: any) {
        console.warn('Resend verification error:', fallbackErr);
        const msg =
          fallbackErr?.code === 'auth/too-many-requests'
            ? 'Please wait 1 minute before requesting another verification link.'
            : fallbackErr?.code === 'auth/network-request-failed'
            ? 'Network connection is weak or offline. Please retry once connected.'
            : fallbackErr?.message ||
              'Failed to dispatch verification email. Please check your network and try again in 1 minute.';
        return {
          success: false,
          error: msg,
        };
      }
    }
  },

  checkEmailVerification: async () => {
    const currentFbUser = auth.currentUser;
    if (!currentFbUser) return false;

    try {
      await withNetworkTimeout(currentFbUser.reload(), 10000, 'Verification check');
      const isVerified = currentFbUser.emailVerified;
      const currentProfile = get().user;
      if (currentProfile && currentProfile.emailVerified !== isVerified) {
        const updated = { ...currentProfile, emailVerified: isVerified };
        localStorage.setItem(STORAGE_KEY_USER, JSON.stringify(updated));
        set({ user: updated });
        useNotificationStore.getState().bindUserContext(updated);
        try {
          await updateDoc(doc(db, 'users', currentFbUser.uid), { emailVerified: isVerified });
        } catch {
          // ignore
        }
      }
      return isVerified;
    } catch {
      return false;
    }
  },

  linkAccount: async (email: string, displayName: string) => {
    const current = get().user;
    if (!current) {
      return { success: false, error: 'No active session found.' };
    }

    const cleanEmail = email.trim().toLowerCase();
    const isBootstrapAdmin = cleanEmail === BOOTSTRAP_ADMIN_EMAIL.toLowerCase();
    const targetRole = isBootstrapAdmin || current.role === 'admin' ? 'admin' : 'user';

    const updatedUser: UserProfile = {
      ...current,
      displayName: displayName.trim() || 'Devoted Disciple',
      email: cleanEmail,
      role: targetRole,
      isAnonymous: false,
    };

    if (auth.currentUser) {
      try {
        const userDocRef = doc(db, 'users', current.uid);
        await setDoc(userDocRef, updatedUser, { merge: true });

        if (targetRole === 'admin') {
          await setDoc(doc(db, 'admins', current.uid), {
            uid: current.uid,
            email: cleanEmail,
            role: 'admin',
            promotedAt: new Date().toISOString(),
            promotedBy: 'account_link',
          });
        }
      } catch (err) {
        console.warn('Firestore link notice:', err);
      }
    }

    localStorage.setItem(STORAGE_KEY_USER, JSON.stringify(updatedUser));
    useNotificationStore.getState().bindUserContext(updatedUser);
    set({ user: updatedUser, isAdmin: targetRole === 'admin' });
    return { success: true };
  },

  signOut: async () => {
    if (activeUserDocUnsub) {
      activeUserDocUnsub();
      activeUserDocUnsub = null;
    }
    try {
      await fbSignOut(auth);
    } catch {
      // ignore
    }
    useJournalStore.getState().resetJournal();
    useBookmarkStore.getState().resetBookmarks();
    const freshGuest = createLocalGuest();
    localStorage.setItem(STORAGE_KEY_USER, JSON.stringify(freshGuest));
    useNotificationStore.getState().bindUserContext(freshGuest);
    set({ user: freshGuest, isAdmin: false });
  },

  // Internal safety toggle (only works for verified administrators or bootstrap)
  toggleAdminRole: async () => {
    const current = get().user;
    if (!current) return;
    
    // Only permit role changes if user is already an admin or matches bootstrap email
    const isBootstrap = current.email?.toLowerCase().trim() === BOOTSTRAP_ADMIN_EMAIL.toLowerCase();
    if (!get().isAdmin && !isBootstrap) {
      console.warn('Unauthorized attempt to elevate to admin role.');
      return;
    }

    const newRole = current.role === 'admin' ? 'user' : 'admin';
    const updated: UserProfile = { ...current, role: newRole };

    if (auth.currentUser) {
      try {
        const userDocRef = doc(db, 'users', current.uid);
        await updateDoc(userDocRef, { role: newRole });
        if (newRole === 'admin') {
          await setDoc(doc(db, 'admins', current.uid), {
            uid: current.uid,
            email: current.email,
            role: 'admin',
            promotedAt: new Date().toISOString(),
          });
        } else {
          await deleteDoc(doc(db, 'admins', current.uid));
        }
      } catch (err) {
        console.warn('Firestore admin role update notice:', err);
      }
    }

    localStorage.setItem(STORAGE_KEY_USER, JSON.stringify(updated));
    set({ user: updated, isAdmin: newRole === 'admin' });
  },

  fetchAllRegisteredUsers: async () => {
    if (!get().isAdmin) {
      return [];
    }
    try {
      const usersColRef = collection(db, 'users');
      const snapshot = await getDocs(usersColRef);
      const userList: UserProfile[] = [];

      snapshot.forEach((docSnap) => {
        const data = docSnap.data() as UserProfile;
        const uid = docSnap.id;
        const email = data.email || null;

        // CRITICAL: Strictly exclude guest / anonymous users from registered disciples list!
        if (data.isAnonymous || !email) {
          return;
        }

        const isBootstrap = email?.toLowerCase() === BOOTSTRAP_ADMIN_EMAIL.toLowerCase();
        const role = isBootstrap ? 'admin' : (data.role || 'user');

        userList.push({
          ...data,
          uid,
          displayName: data.displayName || 'Devoted Disciple',
          email,
          emailVerified: data.emailVerified ?? false,
          isAnonymous: false,
          role,
          streakCount: data.streakCount ?? 0,
          totalMinutesRead: data.totalMinutesRead ?? 0,
          completedDevotionalsCount: data.completedDevotionalsCount ?? 0,
          notificationsEnabled: data.notificationsEnabled ?? false,
          reminderTime: data.reminderTime || '07:00',
          createdAt: data.createdAt || new Date().toISOString(),
        });
      });

      // If current user is registered (not guest), ensure their latest state is synchronized
      const current = get().user;
      if (current && !current.isAnonymous && current.email) {
        const idx = userList.findIndex((u) => u.uid === current.uid);
        if (idx >= 0) {
          userList[idx] = { ...userList[idx], ...current };
        } else {
          userList.unshift(current);
        }
      }

      return userList;
    } catch (err: any) {
      console.warn('Notice fetching registered users from Firestore:', err);
      const current = get().user;
      return current && !current.isAnonymous && current.email ? [current] : [];
    }
  },

  promoteUserToAdmin: async (targetUid: string) => {
    if (!get().isAdmin) {
      return { success: false, error: 'Only authorized ministry overseers can promote users.' };
    }

    try {
      const targetUserRef = doc(db, 'users', targetUid);
      await updateDoc(targetUserRef, { role: 'admin' });

      // Record in /admins/{targetUid}
      const adminDocRef = doc(db, 'admins', targetUid);
      await setDoc(adminDocRef, {
        uid: targetUid,
        role: 'admin',
        promotedAt: new Date().toISOString(),
        promotedBy: get().user?.email || get().user?.uid || 'overseer',
      });

      // If promoting self
      if (get().user?.uid === targetUid) {
        const updated = { ...get().user!, role: 'admin' as const };
        localStorage.setItem(STORAGE_KEY_USER, JSON.stringify(updated));
        set({ user: updated, isAdmin: true });
      }

      return { success: true };
    } catch (err: any) {
      console.error('Error promoting user to admin:', err);
      return { success: false, error: err.message || 'Failed to promote user to admin.' };
    }
  },

  demoteUserFromAdmin: async (targetUid: string, targetEmail?: string | null) => {
    if (!get().isAdmin) {
      return { success: false, error: 'Only authorized ministry overseers can modify admin roles.' };
    }

    // Safety guard: cannot demote primary overseer
    if (
      targetEmail?.toLowerCase() === BOOTSTRAP_ADMIN_EMAIL.toLowerCase() ||
      targetUid === BOOTSTRAP_ADMIN_EMAIL
    ) {
      return { success: false, error: 'The primary ministry overseer cannot be demoted.' };
    }

    // Safety guard: cannot demote self
    if (get().user?.uid === targetUid) {
      return { success: false, error: 'You cannot demote yourself from the admin console.' };
    }

    try {
      const targetUserRef = doc(db, 'users', targetUid);
      await updateDoc(targetUserRef, { role: 'user' });

      try {
        const adminDocRef = doc(db, 'admins', targetUid);
        await deleteDoc(adminDocRef);
      } catch {
        // ignore if not found
      }

      return { success: true };
    } catch (err: any) {
      console.error('Error demoting user from admin:', err);
      return { success: false, error: err.message || 'Failed to revoke admin privileges.' };
    }
  },

  adminVerifyDisciple: async (targetUid: string) => {
    if (!get().isAdmin) {
      return { success: false, error: 'Only authorized ministry overseers can verify disciples.' };
    }
    try {
      const targetUserRef = doc(db, 'users', targetUid);
      await updateDoc(targetUserRef, { emailVerified: true });
      if (get().user?.uid === targetUid) {
        const updated = { ...get().user!, emailVerified: true };
        localStorage.setItem(STORAGE_KEY_USER, JSON.stringify(updated));
        set({ user: updated });
      }
      return { success: true };
    } catch (err: any) {
      console.error('Error verifying disciple:', err);
      return { success: false, error: err.message || 'Failed to verify disciple.' };
    }
  },

  recordReadingSession: async (devotionalId: string, devotionalTitle: string, minutes = 5) => {
    const current = get().user;
    if (!current) {
      return { streakIncreased: false, milestone: null, totalMinutes: 0, currentStreak: 0 };
    }

    const now = new Date();
    const todayStr = formatLocalDate(now);
    const last = current.lastReadAt ? new Date(current.lastReadAt) : null;

    let streakCount = current.streakCount || 0;
    let streakIncreased = false;

    if (!last || streakCount === 0) {
      streakCount = 1;
      streakIncreased = true;
    } else {
      const yesterday = new Date();
      yesterday.setDate(now.getDate() - 1);
      const yesterdayStr = formatLocalDate(yesterday);
      const lastStr = formatLocalDate(last);

      if (lastStr === todayStr) {
        streakIncreased = false;
      } else if (lastStr === yesterdayStr) {
        streakCount += 1;
        streakIncreased = true;
      } else {
        streakCount = 1;
        streakIncreased = true;
      }
    }

    let milestone: number | null = null;
    if (streakCount === 7 || streakCount === 30 || streakCount === 100) {
      milestone = streakCount;
    }

    const currentLogs = { ...(current.readingLogs || {}) };
    currentLogs[todayStr] = (currentLogs[todayStr] || 0) + minutes;

    const totalMinutes = (current.totalMinutesRead || 0) + minutes;
    const completedCount = (current.completedDevotionalsCount || 0) + 1;

    const updatedUser: UserProfile = {
      ...current,
      streakCount,
      totalMinutesRead: totalMinutes,
      completedDevotionalsCount: completedCount,
      readingLogs: currentLogs,
      lastReadAt: now.toISOString(),
    };

    localStorage.setItem(STORAGE_KEY_USER, JSON.stringify(updatedUser));
    set({ user: updatedUser });

    // Trigger personal streak milestone alert in user's isolated inbox
    if (milestone) {
      useNotificationStore.getState().triggerAutoNotification('streak_milestone', {
        streak: milestone,
        name: current.displayName || 'Disciple',
        uid: current.uid,
      }).catch(() => {});
    }

    // Persist to Firestore
    if (auth.currentUser && auth.currentUser.uid === current.uid) {
      try {
        const userDocRef = doc(db, 'users', current.uid);
        await updateDoc(userDocRef, {
          streakCount,
          totalMinutesRead: totalMinutes,
          completedDevotionalsCount: completedCount,
          readingLogs: currentLogs,
          lastReadAt: now.toISOString(),
        });

        // Record session into readingHistory subcollection
        const sessionLogRef = doc(collection(db, 'users', current.uid, 'readingHistory'));
        await setDoc(sessionLogRef, {
          devotionalId,
          devotionalTitle,
          minutes,
          date: todayStr,
          timestamp: now.toISOString(),
        });
      } catch (err) {
        console.info('Reading session saved locally:', err);
      }
    }

    return {
      streakIncreased,
      milestone,
      totalMinutes,
      currentStreak: streakCount,
    };
  },

  recordDevotionalRead: async () => {
    const res = await get().recordReadingSession('daily-devotional', 'Today Scripture', 5);
    return { streakIncreased: res.streakIncreased, milestone: res.milestone };
  },

  getWeeklyActivity: () => {
    const user = get().user;
    const readingLogs = user?.readingLogs || {};
    const today = new Date();
    const todayStr = formatLocalDate(today);

    const currentDay = today.getDay();
    const distanceToMonday = (currentDay + 6) % 7;
    const monday = new Date(today);
    monday.setDate(today.getDate() - distanceToMonday);

    const dayLabels = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
    const days: DailyActivityItem[] = [];

    let thisWeekTotal = 0;
    for (let i = 0; i < 7; i++) {
      const d = new Date(monday);
      d.setDate(monday.getDate() + i);
      const dateStr = formatLocalDate(d);
      const minutes = readingLogs[dateStr] || 0;
      thisWeekTotal += minutes;

      days.push({
        date: dateStr,
        label: dayLabels[i],
        minutes,
        completed: minutes > 0,
        isToday: dateStr === todayStr,
      });
    }

    let previousWeekMinutes = 0;
    for (let i = 7; i < 14; i++) {
      const d = new Date(monday);
      d.setDate(monday.getDate() - i);
      const dateStr = formatLocalDate(d);
      previousWeekMinutes += readingLogs[dateStr] || 0;
    }

    let changePercent = 0;
    if (previousWeekMinutes === 0 && thisWeekTotal > 0) {
      changePercent = 100;
    } else if (previousWeekMinutes > 0) {
      changePercent = Math.round(((thisWeekTotal - previousWeekMinutes) / previousWeekMinutes) * 100);
    }

    return {
      days,
      totalMinutes: thisWeekTotal,
      changePercent,
      previousWeekMinutes,
    };
  },

  updateNotificationSettings: async (enabled: boolean, reminderTime: string) => {
    const current = get().user;
    if (!current) return;
    const updated: UserProfile = {
      ...current,
      notificationsEnabled: enabled,
      reminderTime,
    };

    if (auth.currentUser && auth.currentUser.uid === current.uid) {
      try {
        const userDocRef = doc(db, 'users', current.uid);
        await updateDoc(userDocRef, {
          notificationsEnabled: enabled,
          reminderTime,
        });
      } catch (err) {
        console.warn('Firestore notification update notice:', err);
      }
    }

    localStorage.setItem(STORAGE_KEY_USER, JSON.stringify(updated));
    set({ user: updated });
  },

  updateUserProfile: async (updates: Partial<UserProfile>) => {
    const current = get().user;
    if (!current) return;

    // Zero-trust guard: only administrators can alter role
    const safeUpdates: Partial<UserProfile> = { ...updates };
    if (!get().isAdmin) {
      delete safeUpdates.role;
    }

    const updated: UserProfile = {
      ...current,
      ...safeUpdates,
    };

    localStorage.setItem(STORAGE_KEY_USER, JSON.stringify(updated));
    set({ user: updated });
    useNotificationStore.getState().bindUserContext(updated);

    // Sync with Firebase Auth user profile if active
    if (auth.currentUser) {
      try {
        await updateProfile(auth.currentUser, {
          displayName: updated.displayName || undefined,
          photoURL: updated.photoUrl || undefined,
        });
      } catch (authProfileErr) {
        console.warn('Firebase Auth profile sync notice:', authProfileErr);
      }
    }

    if (auth.currentUser && auth.currentUser.uid === current.uid) {
      try {
        const userDocRef = doc(db, 'users', current.uid);
        await setDoc(userDocRef, safeUpdates, { merge: true });
      } catch (err) {
        console.warn('Firestore profile update notice:', err);
      }
    }

    // Propagate updated profile details (including photo and name) to all authored reflections/comments
    if (updates.displayName !== undefined || updates.photoUrl !== undefined) {
      try {
        await useDevotionalStore.getState().syncUserToComments(current.uid, {
          displayName: updated.displayName,
          photoUrl: updated.photoUrl,
        });
      } catch (syncErr) {
        console.warn('Comments user sync notice:', syncErr);
      }
    }
  },
  };
});
