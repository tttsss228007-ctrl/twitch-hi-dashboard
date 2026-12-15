import { BrowserRouter, Navigate, Outlet, Route, Routes, useLocation } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Toaster } from 'sonner';
import { AlertCircle, RefreshCw } from 'lucide-react';
import { AuthProvider, useAuth } from '@/lib/auth';
import { ApiError } from '@/lib/api';
import { AppLayout } from '@/components/Layout';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/misc';
import { TooltipProvider } from '@/components/ui/misc';
import { LoginPage } from '@/pages/Login';
import { OverviewPage } from '@/pages/Overview';
import { AutoRepliesPage } from '@/pages/AutoReplies';
import { GreetingPage } from '@/pages/Greeting';
import { HistoryPage } from '@/pages/History';
import { SettingsPage } from '@/pages/Settings';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 5_000,
      refetchOnWindowFocus: true,
      retry: (failureCount, error) => {
        if (error instanceof ApiError && error.status >= 400 && error.status < 500) return false;
        return failureCount < 2;
      },
    },
  },
});

function FullScreenLoader({ label }: { label: string }) {
  return (
    <div className="flex min-h-dvh flex-col items-center justify-center gap-4">
      <div className="glow-violet flex size-14 items-center justify-center rounded-2xl bg-gradient-to-br from-violet-400 to-violet-700 text-xl font-extrabold text-white">hi</div>
      <div className="flex items-center gap-2 text-sm text-muted-foreground">
        <Spinner className="size-4" /> {label}
      </div>
    </div>
  );
}

function RequireAuth() {
  const { me, loading, unavailable, refresh } = useAuth();
  const location = useLocation();
  if (loading) return <FullScreenLoader label="Проверка сессии…" />;
  if (unavailable) {
    return (
      <div className="flex min-h-dvh items-center justify-center p-6">
        <div className="glass w-full max-w-md space-y-4 rounded-2xl p-6 text-center">
          <div className="mx-auto flex size-12 items-center justify-center rounded-xl bg-red-500/15 text-red-300">
            <AlertCircle className="size-6" />
          </div>
          <div className="space-y-1">
            <h1 className="text-lg font-semibold">Сервер недоступен</h1>
            <p className="text-sm text-muted-foreground">{unavailable}</p>
          </div>
          <Button variant="secondary" onClick={() => void refresh()}>
            <RefreshCw className="size-4" /> Повторить
          </Button>
        </div>
      </div>
    );
  }
  if (!me) {
    const returnTo = `${location.pathname}${location.search}`;
    return <Navigate to={`/login?returnTo=${encodeURIComponent(returnTo)}`} replace />;
  }
  return <Outlet />;
}

function LoginRoute() {
  const { me, loading } = useAuth();
  const location = useLocation();
  if (loading) return <FullScreenLoader label="Проверка сессии…" />;
  if (me) {
    const raw = new URLSearchParams(location.search).get('returnTo') ?? '/';
    const safe = raw.startsWith('/') && !raw.startsWith('//') ? raw : '/';
    return <Navigate to={safe} replace />;
  }
  return <LoginPage />;
}

export function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <TooltipProvider>
          <BrowserRouter>
            <Routes>
              <Route path="/login" element={<LoginRoute />} />
              <Route element={<RequireAuth />}>
                <Route element={<AppLayout />}>
                  <Route index element={<OverviewPage />} />
                  <Route path="auto-replies" element={<AutoRepliesPage />} />
                  <Route path="greeting" element={<GreetingPage />} />
                  <Route path="history" element={<HistoryPage />} />
                  <Route path="settings" element={<SettingsPage />} />
                </Route>
              </Route>
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </BrowserRouter>
          <Toaster
            position="bottom-right"
            theme="dark"
            richColors
            closeButton
            toastOptions={{
              style: { background: '#171423', border: '1px solid rgba(167,139,250,0.18)', color: '#f3f1fb' },
            }}
          />
        </TooltipProvider>
      </AuthProvider>
    </QueryClientProvider>
  );
}
