import { useCallback, useEffect, useState } from 'react';
import { onAuthStateChanged, signOut, type User } from 'firebase/auth';
import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  where,
} from 'firebase/firestore';
import { auth, db, isAdminEmail, testFirestoreConnection } from './lib/firebaseConfig';
import { clearUserChatCache, pruneStaleLocalCaches, readCachedThreads } from './lib/chatCache';
import { clearUserSessionCaches } from './lib/crypto';
import { handleFirestoreError, OperationType } from './lib/firestoreErrors';
import { installGlobalAudioUnlockListeners } from './lib/notifications';
import { useBackHandler } from './hooks/useBackNavigation';
import type { ThemeMode, UserProfile, ViewportMode } from './types/chat';
import { AdminDashboard } from './components/AdminDashboard';
import { AuthScreen } from './components/AuthScreen';
import { BrandLogo } from './components/BrandLogo';
import { ChatWorkspace } from './components/ChatWorkspace';
import { ClaimNumberScreen } from './components/ClaimNumberScreen';
import { ErrorBoundary } from './components/ErrorBoundary';
import { OfflineBanner } from './components/PWAInstallButton';

type AppView = 'chats' | 'admin';

function readInitialTheme(): ThemeMode {
  try {
    const stored = localStorage.getItem('nr_chats_theme');
    if (stored === 'dark' || stored === 'light') return stored;
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

function readInitialViewport(): ViewportMode {
  try {
    const stored = localStorage.getItem('nr_chats_viewport');
    if (stored === 'auto' || stored === 'desktop' || stored === 'mobile') return stored;
    return 'auto';
  } catch {
    return 'auto';
  }
}

function AppInner() {
  const [authReady, setAuthReady] = useState(false);
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [emailVerified, setEmailVerified] = useState(false);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [profileLoading, setProfileLoading] = useState(false);
  const [hasExistingChats, setHasExistingChats] = useState<boolean | null>(null);
  const [activeView, setActiveView] = useState<AppView>('chats');
  const [blockedNotice, setBlockedNotice] = useState<string | null>(null);

  const [theme, setTheme] = useState<ThemeMode>(readInitialTheme);
  const [viewportMode, setViewportMode] = useState<ViewportMode>(readInitialViewport);

  // Sync Tailwind v4 `.dark` class on <html>
  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') root.classList.add('dark');
    else root.classList.remove('dark');
    try {
      localStorage.setItem('nr_chats_theme', theme);
    } catch {
      // Ignore storage error
    }
  }, [theme]);

  useEffect(() => {
    try {
      localStorage.setItem('nr_chats_viewport', viewportMode);
    } catch {
      // Ignore storage error
    }
  }, [viewportMode]);

  // Startup Firestore connectivity check & global first-tap audio unlock
  useEffect(() => {
    testFirestoreConnection();
    installGlobalAudioUnlockListeners();
  }, []);

  // Auth Readiness Gate — clear previous user's cached chat state on logout or account switch
  useEffect(() => {
    const ACTIVE_UID_KEY = 'nr_chats_active_uid';
    const unsubscribe = onAuthStateChanged(auth, (user) => {
      let previousUid: string | null = null;
      try {
        previousUid = localStorage.getItem(ACTIVE_UID_KEY);
      } catch {
        // Ignore storage error
      }

      if (!user) {
        clearUserSessionCaches(previousUid);
        try {
          localStorage.removeItem(ACTIVE_UID_KEY);
        } catch {
          // Ignore storage error
        }
        setProfile(null);
        setActiveView('chats');
      } else {
        if (previousUid && previousUid !== user.uid) {
          clearUserSessionCaches(previousUid);
        }
        pruneStaleLocalCaches(user.uid);
        try {
          localStorage.setItem(ACTIVE_UID_KEY, user.uid);
        } catch {
          // Ignore storage error
        }
        if (isAdminEmail(user.email)) {
          // Automatic admin detection — default straight to Admin Dashboard
          setActiveView('admin');
        } else {
          setActiveView('chats');
        }
      }

      setFirebaseUser(user);
      setEmailVerified(Boolean(user?.emailVerified));
      setAuthReady(true);
    });
    return unsubscribe;
  }, []);

  // Ensure /users/{uid} exists on first signup & subscribe for live block/number updates
  useEffect(() => {
    if (!authReady || !firebaseUser) {
      setProfileLoading(false);
      return;
    }

    const uid = firebaseUser.uid;
    const userDocRef = doc(db, 'users', uid);
    let cancelled = false;
    let unsubscribeProfile: (() => void) | undefined;

    const initAndListen = async () => {
      setProfileLoading(true);
      try {
        const snap = await getDoc(userDocRef);
        if (!snap.exists() && !cancelled) {
          const fallbackName = (
            firebaseUser.displayName ||
            firebaseUser.email?.split('@')[0] ||
            'NR User'
          )
            .trim()
            .slice(0, 60);

          await setDoc(userDocRef, {
            uid,
            displayName: fallbackName,
            email: (firebaseUser.email || '').trim().toLowerCase(),
            nrNumber: '',
            isBlocked: false,
            status: 'active',
            isDeleted: false,
            role: 'user',
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
      } catch (err) {
        const friendly = handleFirestoreError(err, OperationType.WRITE, `users/${uid}`);
        if (!cancelled) {
          setBlockedNotice(friendly);
        }
      }

      if (cancelled) return;

      unsubscribeProfile = onSnapshot(
        userDocRef,
        async (docSnap) => {
          if (!docSnap.exists()) {
            const isAdminAccount = isAdminEmail(firebaseUser.email);
            if (!isAdminAccount) {
              clearUserChatCache(uid);
              clearUserSessionCaches(uid);
              try {
                localStorage.removeItem('nr_chats_active_uid');
              } catch {
                // Ignore storage error
              }
              setBlockedNotice('This account has been permanently deleted by Admin.');
              setProfile(null);
              await signOut(auth);
              setProfileLoading(false);
              return;
            }
            setProfile(null);
            setProfileLoading(false);
            return;
          }
          const data = docSnap.data() as UserProfile;
          const isAdminAccount = isAdminEmail(data.email || firebaseUser.email);

          // Immediate enforcement if Admin soft-deleted/revoked this account
          if ((data.isDeleted === true || data.status === 'deleted') && !isAdminAccount) {
            setBlockedNotice(
              'This account has been deleted and access has been revoked by the administrator.'
            );
            setProfile(null);
            await signOut(auth);
            setProfileLoading(false);
            return;
          }

          // Immediate enforcement if Admin banned this user while logged in
          if ((data.isBlocked === true || data.status === 'banned') && !isAdminAccount) {
            setBlockedNotice(
              'Your account has been banned by the administrator. You cannot send or read messages.'
            );
            setProfile(null);
            await signOut(auth);
            setProfileLoading(false);
            return;
          }

          setBlockedNotice(null);
          setProfile(data);
          setProfileLoading(false);
        },
        (error) => {
          setProfileLoading(false);
          const friendly = handleFirestoreError(error, OperationType.GET, `users/${uid}`);
          setBlockedNotice(friendly);
        }
      );
    };

    initAndListen();

    return () => {
      cancelled = true;
      unsubscribeProfile?.();
    };
  }, [authReady, firebaseUser]);

  // If profile.nrNumber is absent, check cached + live chats (limit 1) so returning users
  // with existing chat history skip ClaimNumberScreen and go straight to Unified Chat History.
  useEffect(() => {
    if (!firebaseUser || !profile) {
      setHasExistingChats(null);
      return;
    }
    if (profile.nrNumber) {
      setHasExistingChats(true);
      return;
    }
    if (readCachedThreads(profile.uid).length > 0) {
      setHasExistingChats(true);
      return;
    }

    let cancelled = false;
    setHasExistingChats(null);
    getDocs(
      query(
        collection(db, 'chats'),
        where('participantIds', 'array-contains', profile.uid),
        limit(1)
      )
    )
      .then((snap) => {
        if (!cancelled) {
          setHasExistingChats(!snap.empty);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setHasExistingChats(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [firebaseUser, profile]);

  const handleToggleTheme = useCallback(() => {
    setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));
  }, []);

  const handleSignOut = useCallback(async () => {
    const prevUid = auth.currentUser?.uid ?? profile?.uid ?? null;
    clearUserSessionCaches(prevUid);
    try {
      localStorage.removeItem('nr_chats_active_uid');
    } catch {
      // Ignore storage error
    }
    await signOut(auth);
    setProfile(null);
    setActiveView('chats');
  }, [profile?.uid]);

  const handleRefreshAuth = useCallback(async () => {
    if (!auth.currentUser) return;
    await auth.currentUser.reload();
    await auth.currentUser.getIdToken(true);
    setEmailVerified(Boolean(auth.currentUser.emailVerified));
  }, []);

  const isAdmin = isAdminEmail(firebaseUser?.email);

  useBackHandler('admin-chats', Boolean(isAdmin && activeView === 'chats'), () =>
    setActiveView('admin')
  );

  // Boot / Loading splash
  if (!authReady || (firebaseUser && profileLoading)) {
    return (
      <div className="min-h-screen min-h-dvh w-full max-w-full overflow-x-hidden flex flex-col items-center justify-center bg-slate-50 dark:bg-slate-950 gap-4">
        <BrandLogo size="lg" />
        <div className="h-5 w-5 rounded-full border-2 border-emerald-600/30 border-t-emerald-600 animate-spin" />
      </div>
    );
  }

  // Unauthenticated -> Email & Password Login / Sign Up / Forgot Password
  if (!firebaseUser || !profile) {
    return (
      <>
        <AuthScreen
          theme={theme}
          onToggleTheme={handleToggleTheme}
          blockedNotice={blockedNotice}
          onClearBlockedNotice={() => setBlockedNotice(null)}
        />
        <OfflineBanner />
      </>
    );
  }

  // Admin automatically routed to integrated Admin Panel (with toggle to NR CHATS)
  if (isAdmin && activeView === 'admin') {
    return (
      <>
        <AdminDashboard
          key={`admin-${profile.uid}`}
          currentUser={profile}
          emailVerified={emailVerified}
          theme={theme}
          onToggleTheme={handleToggleTheme}
          onOpenChats={() => setActiveView('chats')}
          onRefreshAuth={handleRefreshAuth}
          onSignOut={handleSignOut}
        />
        <OfflineBanner />
      </>
    );
  }

  // Show loading briefly only if checking whether a numberless account already has existing chats
  if (!isAdmin && !profile.nrNumber && hasExistingChats === null) {
    return (
      <div className="min-h-screen min-h-dvh w-full max-w-full overflow-x-hidden flex flex-col items-center justify-center bg-slate-50 dark:bg-slate-950 gap-4">
        <BrandLogo size="lg" />
        <div className="h-5 w-5 rounded-full border-2 border-emerald-600/30 border-t-emerald-600 animate-spin" />
      </div>
    );
  }

  // Brand-new user with NO NR ID and 0 chats (live & cached) -> Claim 10-Digit NR Number once
  if (!profile.nrNumber && !hasExistingChats) {
    return (
      <>
        <ClaimNumberScreen
          key={`claim-${profile.uid}`}
          profile={profile}
          theme={theme}
          isAdmin={isAdmin}
          onBackToAdmin={() => setActiveView('admin')}
          onToggleTheme={handleToggleTheme}
          onSignOut={handleSignOut}
          onClaimed={(nrNumber) =>
            setProfile((prev) => (prev ? { ...prev, nrNumber } : prev))
          }
        />
        <OfflineBanner />
      </>
    );
  }

  // Main WhatsApp-inspired split-screen E2EE chat workspace
  return (
    <>
      <ChatWorkspace
        key={`chats-${profile.uid}`}
        profile={profile}
        emailVerified={emailVerified}
        isAdmin={isAdmin}
        theme={theme}
        viewportMode={viewportMode}
        onToggleTheme={handleToggleTheme}
        onChangeViewport={setViewportMode}
        onOpenAdmin={() => setActiveView('admin')}
        onRefreshAuth={handleRefreshAuth}
        onSignOut={handleSignOut}
      />
      <OfflineBanner />
    </>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <AppInner />
    </ErrorBoundary>
  );
}
