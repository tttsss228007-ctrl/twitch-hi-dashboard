import { useEffect } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import {
  BellRing,
  Construction,
  Gauge,
  Layers,
  PlugZap,
  ShieldCheck,
} from 'lucide-react';
import type { SettingsData } from '@twitch-hi/shared';
import { errorMessage } from '@/lib/api';
import { qk, useSettings } from '@/lib/queries';
import { Alert, PageLoader, SectionTitle } from '@/components/ui/misc';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { TwitchTab } from '@/components/settings/TwitchTab';
import { AutomationTab } from '@/components/settings/AutomationTab';
import { LimitsTab } from '@/components/settings/LimitsTab';
import { ProfilesTab } from '@/components/settings/ProfilesTab';
import { SecurityTab } from '@/components/settings/SecurityTab';
import { UnimplementedTab } from '@/components/settings/UnimplementedTab';

const TABS = [
  { value: 'twitch', label: 'Twitch и канал', icon: PlugZap },
  { value: 'automation', label: 'Автоматизация и уведомления', icon: BellRing },
  { value: 'limits', label: 'Лимиты', icon: Gauge },
  { value: 'profiles', label: 'Профили', icon: Layers },
  { value: 'security', label: 'Безопасность', icon: ShieldCheck },
  { value: 'roadmap', label: 'Пока не реализовано', icon: Construction },
] as const;

type TabValue = (typeof TABS)[number]['value'];

export function SettingsPage() {
  const query = useSettings();
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const rawTab = searchParams.get('tab');
  const tab: TabValue = TABS.some((t) => t.value === rawTab) ? (rawTab as TabValue) : 'twitch';

  // Strip unknown tab values from the URL.
  useEffect(() => {
    if (rawTab && !TABS.some((t) => t.value === rawTab)) {
      const next = new URLSearchParams(searchParams);
      next.delete('tab');
      setSearchParams(next, { replace: true });
    }
  }, [rawTab, searchParams, setSearchParams]);

  const onData = (fn: (prev: SettingsData) => SettingsData) => {
    queryClient.setQueryData<SettingsData>(qk.settings, (old) => (old ? fn(old) : old));
  };

  if (query.isLoading && !query.data) return <PageLoader label="Загрузка настроек…" />;
  if (query.isError && !query.data) {
    return (
      <Alert tone="error" title="Не удалось загрузить настройки">
        {errorMessage(query.error)}{' '}
        <button className="underline" onClick={() => void query.refetch()}>
          Повторить
        </button>
      </Alert>
    );
  }
  const data = query.data;
  if (!data) return null;

  return (
    <div className="space-y-6">
      <SectionTitle
        title="Настройки"
        description="Подключение к Twitch, поведение автоматизации, уведомления, лимиты, профили и безопасность аккаунта."
      />

      <Tabs value={tab} onValueChange={(v) => setSearchParams(v === 'twitch' ? {} : { tab: v }, { replace: true })}>
        <TabsList aria-label="Разделы настроек">
          {TABS.map((t) => {
            const Icon = t.icon;
            return (
              <TabsTrigger key={t.value} value={t.value}>
                <Icon className="size-3.5" />
                <span>{t.label}</span>
              </TabsTrigger>
            );
          })}
        </TabsList>

        <TabsContent value="twitch">
          <TwitchTab data={data} onData={onData} />
        </TabsContent>
        <TabsContent value="automation">
          <AutomationTab data={data} onData={onData} />
        </TabsContent>
        <TabsContent value="limits">
          <LimitsTab data={data} onData={onData} />
        </TabsContent>
        <TabsContent value="profiles">
          <ProfilesTab data={data} onData={onData} />
        </TabsContent>
        <TabsContent value="security">
          <SecurityTab data={data} onData={onData} />
        </TabsContent>
        <TabsContent value="roadmap">
          <UnimplementedTab />
        </TabsContent>
      </Tabs>
    </div>
  );
}
