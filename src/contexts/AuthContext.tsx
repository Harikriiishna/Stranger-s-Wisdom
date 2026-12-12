import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { onAuthStateChanged, signOut } from 'firebase/auth';
import { useQueryClient } from '@tanstack/react-query';
import {
  auth,
  clearNativeGoogleSession,
  clearWorkspaceAccessToken,
  isFirestoreOfflineError,
  signInWithGoogleClient,
} from '../lib/firebase';
import { ensureUserProfile } from '../lib/firestoreApi';
import { profileApi } from '../lib/api';
import {
  clearUserOfflineData,
  readOfflineSession,
  saveOfflineSession,
} from '../lib/offlineCache';
import { applyThemeToDocument, isValidThemeMode } from '../lib/themes';
import type { ThemeMode, UserProfile } from '../types';

const LOCAL_THEME_KEY = 'sw_theme';

function getInitialTheme(): ThemeMode {
  if (typeof window === 'undefined') return 'social-pulse';
  try {
    const saved = window.localStorage.getItem(LOCAL_THEME_KEY);
    if (isValidThemeMode(saved)) {
      applyThemeToDocument(saved);
      return saved;
    }
  } catch {
    // Ignore storage errors
  }
  applyThemeToDocument('social-pulse');
  return 'social-pulse';
}

interface AuthContextValue {
  profile: UserProfile | null;
  authReady: boolean;
  loading: boolean;
  theme: ThemeMode;
  setTheme: (theme: ThemeMode) => Promise<void>;
  loginWithGoogle: () => Promise<void>;
  logout: () => Promise<void>;
  refreshSession: () => Promise<void>;
  updateLocalProfile: (p: UserProfile) => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [loading, setLoading] = useState(true);
  const [theme, setThemeState] = useState<ThemeMode>(getInitialTheme);
  const queryClient = useQueryClient();

  const applyAndStoreProfile = useCallback((next: UserProfile | null) => {
    setProfile(next);
    if (next) {
      saveOfflineSession(next);
    }
    if (next?.theme && isValidThemeMode(next.theme)) {
      setThemeState(next.theme);
      applyThemeToDocument(next.theme);
      try {
        window.localStorage.setItem(LOCAL_THEME_KEY, next.theme);
      } catch {
        // Ignore storage errors
      }
    }
  }, []);

  const syncCurrentFirebaseUser = useCallback(async () => {
    const user = auth.currentUser;
    if (!user) {
      void clearUserOfflineData();
      applyAndStoreProfile(null);
      setAuthReady(true);
      setLoading(false);
      return;
    }

    try {
      const nextProfile = await ensureUserProfile(user, theme);
      applyAndStoreProfile(nextProfile);
    } catch (err) {
      if (isFirestoreOfflineError(err)) {
        const offlineProfile = readOfflineSession();
        if (offlineProfile && offlineProfile.id === user.uid) {
          applyAndStoreProfile(offlineProfile);
          setAuthReady(true);
          setLoading(false);
          return;
        }
      }
      throw err;
    } finally {
      setAuthReady(true);
      setLoading(false);
    }
  }, [applyAndStoreProfile, theme]);

  useEffect(() => {
    applyThemeToDocument(theme);
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const handler = () => {
      if (theme === 'system') applyThemeToDocument('system');
    };
    mq.addEventListener('change', handler);
    return () => mq.removeEventListener('change', handler);
  }, [theme]);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (firebaseUser) => {
      if (!firebaseUser) {
        void clearUserOfflineData();
        applyAndStoreProfile(null);
        setAuthReady(true);
        setLoading(false);
        return;
      }

      try {
        const nextProfile = await ensureUserProfile(firebaseUser, getInitialTheme());
        applyAndStoreProfile(nextProfile);
      } catch (err) {
        console.error('Failed to initialize user profile in Firestore:', err);
        const offlineProfile = readOfflineSession();
        if (offlineProfile && offlineProfile.id === firebaseUser.uid) {
          applyAndStoreProfile(offlineProfile);
        }
      } finally {
        setAuthReady(true);
        setLoading(false);
      }
    });

    const onOnline = () => {
      void syncCurrentFirebaseUser().catch(() => undefined);
    };
    window.addEventListener('online', onOnline);

    return () => {
      window.removeEventListener('online', onOnline);
      unsub();
    };
  }, [applyAndStoreProfile, syncCurrentFirebaseUser]);

  const loginWithGoogle = async () => {
    const cred = await signInWithGoogleClient();
    const nextProfile = await ensureUserProfile(cred.user, theme);
    applyAndStoreProfile(nextProfile);
    setAuthReady(true);
    setLoading(false);
    queryClient.invalidateQueries();
  };

  const logout = async () => {
    clearWorkspaceAccessToken();
    await clearNativeGoogleSession();
    await signOut(auth).catch(() => undefined);
    await clearUserOfflineData();
    applyAndStoreProfile(null);
    queryClient.clear();
  };

  const setTheme = async (nextTheme: ThemeMode) => {
    setThemeState(nextTheme);
    applyThemeToDocument(nextTheme);
    try {
      window.localStorage.setItem(LOCAL_THEME_KEY, nextTheme);
    } catch {
      // Ignore storage errors
    }
    if (profile && auth.currentUser) {
      const res = await profileApi.update({ theme: nextTheme });
      applyAndStoreProfile(res.profile);
    }
  };

  return (
    <AuthContext.Provider
      value={{
        profile,
        authReady,
        loading,
        theme,
        setTheme,
        loginWithGoogle,
        logout,
        refreshSession: syncCurrentFirebaseUser,
        updateLocalProfile: applyAndStoreProfile,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
