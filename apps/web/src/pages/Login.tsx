import { useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, ArrowRight, CheckCircle2, Clock, MessageSquareText, ShieldCheck, Sparkles } from 'lucide-react';
import type { AuthConfigResponse } from '@twitch-hi/shared';
import { useAuth } from '@/lib/auth';
import { api } from '@/lib/api';
import { Alert } from '@/components/ui/misc';
import { Button } from '@/components/ui/button';

const ERROR_MESSAGES: Record<string, string> = {
  access_denied: 'Вы отменили доступ к Twitch. Чтобы пользоваться панелью, разрешите доступ.',
  not_configured: 'Twitch-приложение не настроено на сервере: задайте TWITCH_CLIENT_ID и TWITCH_CLIENT_SECRET.',
  state: 'Сессия входа устарела или файлы cookie заблокированы. Нажмите кнопку входа ещё раз.',
  oauth_error: 'Twitch вернул ошибку авторизации. Попробуйте войти снова.',
  callback_failed: 'Не удалось завершить вход через Twitch. Проверьте настройки приложения и журнал сервера.',
  token_invalid: 'Twitch выдал недействительный токен. Попробуйте войти снова.',
  user_not_found: 'Не удалось получить данные пользователя Twitch.',
  rate_limited: 'Слишком много попыток входа. Подождите несколько минут.',
};

const FEATURES = [
  { icon: MessageSquareText, title: 'Автоответ на приветствия', text: 'Отвечает «hi» на «hi», «hello», «привет» в чате канала — с антиспамом и cooldown.' },
  { icon: Sparkles, title: 'Приветствие в начале стрима', text: 'Когда стрим начинается, отправляет приветствие получателям по очереди и с задержками.' },
  { icon: ShieldCheck, title: 'Безопасность и лимиты', text: 'Лимиты Twitch, дедупликация событий, защита от дублей текста, Pause All и Dry Run.' },
  { icon: Clock, title: 'История и прозрачность', text: 'Каждое действие, ошибка и причина видны в журнале; экспорт в CSV и JSON.' },
];

export function LoginPage() {
  const { loginUrl } = useAuth();
  const location = useLocation();
  const [errorCode, setErrorCode] = useState<string | null>(null);

  useEffect(() => {
    const code = new URLSearchParams(location.search).get('error');
    setErrorCode(code);
  }, [location.search]);

  const config = useQuery({
    queryKey: ['auth-config'],
    queryFn: () => api<AuthConfigResponse>('/api/auth/config'),
    staleTime: 60_000,
  });

  const rawReturn = new URLSearchParams(location.search).get('returnTo') ?? '/';
  const returnTo = rawReturn.startsWith('/') && !rawReturn.startsWith('//') ? rawReturn : '/';
  const cfg = config.data;
  const canLogin = !!cfg?.twitchConfigured;

  return (
    <div className="relative flex min-h-dvh flex-col overflow-hidden">
      <div className="pointer-events-none absolute -left-40 -top-40 size-[520px] rounded-full bg-violet-600/25 blur-[120px]" />
      <div className="pointer-events-none absolute -right-32 top-1/3 size-[420px] rounded-full bg-fuchsia-600/15 blur-[120px]" />

      <header className="relative z-10 flex items-center justify-between px-5 py-5 sm:px-8">
        <div className="flex items-center gap-3">
          <div className="glow-violet flex size-10 items-center justify-center rounded-xl bg-gradient-to-br from-violet-400 to-violet-700 text-base font-extrabold text-white">hi</div>
          <div className="leading-tight">
            <div className="text-sm font-semibold tracking-tight">
              <span className="text-gradient">Twitch Hi</span>
            </div>
            <div className="text-[11px] uppercase tracking-[0.18em] text-muted-foreground">Automation Dashboard</div>
          </div>
        </div>
        <span className="rounded-full border border-border bg-white/[0.03] px-3 py-1 text-xs text-muted-foreground">MVP · v1.0</span>
      </header>

      <main className="relative z-10 mx-auto grid w-full max-w-6xl flex-1 items-center gap-10 px-5 py-8 sm:px-8 lg:grid-cols-[1.05fr_0.95fr] lg:gap-14">
        <section className="space-y-6">
          <div className="space-y-3">
            <div className="inline-flex items-center gap-2 rounded-full border border-violet-400/25 bg-violet-500/10 px-3 py-1 text-xs text-violet-200">
              <span className="size-1.5 animate-pulse rounded-full bg-violet-300" />
              Реальная интеграция с Twitch Helix и EventSub
            </div>
            <h1 className="text-balance text-3xl font-semibold leading-[1.1] tracking-tight sm:text-5xl">
              Приветствуйте чат <span className="text-gradient">на автопилоте</span>
            </h1>
            <p className="max-w-xl text-pretty text-base leading-relaxed text-muted-foreground">
              Панель автоматизации для стримеров: автоответ «hi» на приветствия в чате и тёплое приветствие зрителей, когда начинается стрим. Всё
              работает через официальный API Twitch в вашем аккаунте.
            </p>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            {FEATURES.map((f) => {
              const Icon = f.icon;
              return (
                <div key={f.title} className="glass rounded-2xl p-4">
                  <div className="mb-2 flex size-9 items-center justify-center rounded-lg bg-violet-500/15 text-violet-300">
                    <Icon className="size-[18px]" />
                  </div>
                  <div className="text-sm font-medium">{f.title}</div>
                  <p className="mt-1 text-[13px] leading-relaxed text-muted-foreground">{f.text}</p>
                </div>
              );
            })}
          </div>
        </section>

        <section className="glass glow-violet relative rounded-3xl p-6 sm:p-8">
          <div className="space-y-1.5">
            <h2 className="text-xl font-semibold tracking-tight">Вход в панель</h2>
            <p className="text-sm leading-relaxed text-muted-foreground">
              Авторизация проходит на стороне Twitch. Пароль от Twitch этому сервису не передаётся — только токен с тремя разрешениями.
            </p>
          </div>

          {errorCode ? (
            <Alert tone="error" className="mt-5" title="Не удалось войти">
              {ERROR_MESSAGES[errorCode] ?? `Ошибка авторизации (${errorCode}). Попробуйте повторить вход.`}
            </Alert>
          ) : null}

          <div className="mt-6 space-y-3">
            {canLogin ? (
              <Button asChild size="lg" className="h-12 w-full text-base">
                <a href={loginUrl(returnTo)}>
                  <TwitchGlyph /> Войти через Twitch
                  <ArrowRight className="size-4" />
                </a>
              </Button>
            ) : (
              <Button size="lg" className="h-12 w-full text-base" disabled>
                <TwitchGlyph /> Войти через Twitch
              </Button>
            )}

            {config.isLoading ? <div className="h-5 animate-pulse rounded bg-white/5" /> : null}
            {cfg && !cfg.twitchConfigured ? (
              <Alert tone="warning" title="Вход пока недоступен">
                На сервере не заданы <span className="mono">TWITCH_CLIENT_ID</span> и <span className="mono">TWITCH_CLIENT_SECRET</span>. Добавьте их в{' '}
                <span className="mono">.env</span> и перезапустите сервер.
              </Alert>
            ) : null}
            {cfg?.issues?.filter((i) => !/TWITCH_CLIENT_ID/.test(i)).map((issue) => (
              <Alert key={issue} tone="warning" title="Замечание конфигурации">
                {issue}
              </Alert>
            ))}
          </div>

          {cfg ? (
            <div className="mt-6 space-y-3 rounded-2xl border border-border/70 bg-black/20 p-4">
              <div className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Разрешения, которые запросит Twitch</div>
              <ul className="space-y-2">
                {cfg.scopes.map((s) => (
                  <li key={s.scope} className="flex items-start gap-2 text-[13px] leading-relaxed">
                    <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-emerald-300" />
                    <span>
                      <span className="mono text-violet-200">{s.scope}</span> — {s.purpose}
                    </span>
                  </li>
                ))}
              </ul>
              <div className="space-y-1 border-t border-border/60 pt-3 text-xs text-muted-foreground">
                <div className="flex items-start gap-2">
                  {cfg.httpsOk ? (
                    <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-emerald-300" />
                  ) : (
                    <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-amber-300" />
                  )}
                  <span>
                    Callback OAuth: <span className="mono break-all text-foreground/80">{cfg.callbackUrl}</span>
                  </span>
                </div>
                <div className="flex items-start gap-2">
                  {cfg.eventsubCallbackUrl.startsWith('https://') ? (
                    <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-emerald-300" />
                  ) : (
                    <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-amber-300" />
                  )}
                  <span>
                    Webhook EventSub: <span className="mono break-all text-foreground/80">{cfg.eventsubCallbackUrl}</span>
                  </span>
                </div>
                {!cfg.eventsubCallbackUrl.startsWith('https://') ? (
                  <p className="pl-5 text-amber-200/80">
                    Twitch принимает webhook только по HTTPS на порту 443. Для локальной разработки опубликуйте сервер через туннель и укажите его в{' '}
                    <span className="mono">APP_URL</span>.
                  </p>
                ) : null}
              </div>
            </div>
          ) : null}

          <p className="mt-5 text-center text-xs leading-relaxed text-muted-foreground">
            Входя, вы разрешаете сервису читать чат выбранного канала и отправлять сообщения от вашего имени. Доступ можно отозвать в любой момент в
            настройках Twitch или в разделе «Настройки».
          </p>
        </section>
      </main>

      <footer className="relative z-10 px-5 py-5 text-center text-xs text-muted-foreground sm:px-8">
        Twitch Hi Automation Dashboard · Не является официальным продуктом Twitch Interactive
      </footer>
    </div>
  );
}

function TwitchGlyph() {
  return (
    <svg viewBox="0 0 24 24" className="size-5" fill="currentColor" aria-hidden>
      <path d="M4.3 3 3 6.4v11.9h4.1V21h2.3l2.7-2.7h3.4l5.2-5.2V3H4.3Zm14.6 9.3-3 3h-3.4l-2.7 2.7v-2.7H6.4V4.8h12.5v7.5ZM11.6 7.6h1.7v5h-1.7v-5Zm4.6 0h1.7v5h-1.7v-5Z" />
    </svg>
  );
}
