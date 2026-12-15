import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import type {
  AccountSettings,
  AutoReplyData,
  DashboardResponse,
  GreetingData,
  HistoryResponse,
  RunDetails,
  RunSummary,
  SettingsData,
} from '@twitch-hi/shared';
import { api } from './api';

export const qk = {
  dashboard: ['dashboard'] as const,
  autoReply: ['auto-reply'] as const,
  greeting: ['greeting'] as const,
  run: (id: string) => ['run', id] as const,
  history: (params: string) => ['history', params] as const,
  settings: ['settings'] as const,
};

export function useDashboard() {
  return useQuery({
    queryKey: qk.dashboard,
    queryFn: () => api<DashboardResponse>('/api/dashboard'),
    refetchInterval: 20_000,
    refetchIntervalInBackground: false,
  });
}

export function useAutoReply() {
  return useQuery({
    queryKey: qk.autoReply,
    queryFn: () => api<AutoReplyData>('/api/auto-reply'),
  });
}

export function useGreeting() {
  return useQuery({
    queryKey: qk.greeting,
    queryFn: () => api<GreetingData>('/api/greeting'),
    refetchInterval: (query) => (query.state.data?.runs.some((r) => r.status === 'running') ? 2000 : false),
  });
}

export function useRunDetails(runId: string | null, enabled = true) {
  return useQuery({
    queryKey: qk.run(runId ?? 'none'),
    queryFn: () => api<RunDetails>(`/api/greeting/runs/${runId}`),
    enabled: !!runId && enabled,
    refetchInterval: (query) => (query.state.data?.status === 'running' ? 1500 : false),
  });
}

export function useHistory(params: { from?: string; to?: string; user?: string; category?: string; result?: string; page: number; pageSize: number }) {
  const search = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '' && !(k === 'page' && v === 1) && !(k === 'pageSize' && v === 25)) search.set(k, String(v));
  }
  const key = search.toString();
  return useQuery({
    queryKey: qk.history(key),
    queryFn: () => api<HistoryResponse>(`/api/history${key ? `?${key}` : ''}`),
    placeholderData: (prev) => prev,
  });
}

export function useSettings() {
  return useQuery({
    queryKey: qk.settings,
    queryFn: () => api<SettingsData>('/api/settings'),
  });
}

/** Applies the response of automation switches to cached queries immediately. */
export function applySettingsToCaches(queryClient: QueryClient, settings: AccountSettings): void {
  queryClient.setQueryData<DashboardResponse>(qk.dashboard, (old) =>
    old
      ? {
          ...old,
          automation: {
            ...old.automation,
            masterEnabled: settings.masterEnabled,
            pausedAll: settings.pausedAll,
            dryRun: settings.dryRun,
            state: settings.pausedAll ? 'paused' : !settings.masterEnabled ? 'off' : settings.dryRun ? 'dry_run' : 'active',
          },
        }
      : old,
  );
  queryClient.setQueryData<SettingsData>(qk.settings, (old) => (old ? { ...old, settings } : old));
  void queryClient.invalidateQueries({ queryKey: qk.dashboard });
  void queryClient.invalidateQueries({ queryKey: qk.settings });
  void queryClient.invalidateQueries({ queryKey: qk.greeting });
  void queryClient.invalidateQueries({ queryKey: qk.autoReply });
}

export type { RunSummary };
