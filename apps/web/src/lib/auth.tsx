import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { MeResponse } from '@twitch-hi/shared';
import { api, ApiError, setCsrfToken, UNAUTHORIZED_EVENT } from './api';

interface AuthState {
  me: MeResponse | null;
  loading: boolean;
  /** True when /api/me failed because of a network/server error (not 401). */
  unavailable: string | null;
  refresh: () => Promise<void>;
  logout: () => Promise<void>;
  loginUrl: (returnTo?: string) => string;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<MeResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [unavailable, setUnavailable] = useState<string | null>(null);
  const queryClient = useQueryClient();

  const refresh = useCallback(async () => {
    try {
      const data = await api<MeResponse>('/api/me', { silentAuth: true });
      setCsrfToken(data.csrfToken);
      setMe(data);
      setUnavailable(null);
    } catch (err) {
      setCsrfToken(null);
      if (err instanceof ApiError && err.status === 401) {
        setMe(null);
        setUnavailable(null);
      } else {
        setMe(null);
        setUnavailable(err instanceof Error ? err.message : 'Сервер недоступен.');
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    const onUnauthorized = () => {
      setCsrfToken(null);
      setMe(null);
      queryClient.clear();
    };
    window.addEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
    return () => window.removeEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
  }, [queryClient]);

  const logout = useCallback(async () => {
    try {
      await api('/api/auth/logout', { method: 'POST' });
    } catch {
      /* session may already be gone */
    }
    setCsrfToken(null);
    setMe(null);
    queryClient.clear();
  }, [queryClient]);

  const loginUrl = useCallback((returnTo = '/') => {
    const safe = returnTo.startsWith('/') && !returnTo.startsWith('//') ? returnTo : '/';
    return `/api/auth/twitch/start?returnTo=${encodeURIComponent(safe)}`;
  }, []);

  const value = useMemo<AuthState>(() => ({ me, loading, unavailable, refresh, logout, loginUrl }), [me, loading, unavailable, refresh, logout, loginUrl]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}
