import { Ban, CircleDashed, Construction, Info } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Alert } from '@/components/ui/misc';

const NOT_IMPLEMENTED: Array<{ title: string; description: string }> = [
  { title: 'Несколько каналов на один аккаунт', description: 'Сейчас поддерживается один подключённый канал на аккаунт. Для другого канала нужно отключить текущий и подключить новый.' },
  { title: 'Пользовательские команды и триггеры (кроме приветствий)', description: 'Автоответы работают только на приветственные фразы. Команды вида !commands, таймеры, счётчики и игры в чате не реализованы.' },
  { title: 'Модерация чата и AutoMod', description: 'Панель не удаляет сообщения, не выдаёт тайм-ауты и не управляет настройками чата Twitch.' },
  { title: 'Уведомления в Discord, Telegram, email или другие мессенджеры', description: 'Доступны только уведомления внутри панели (SSE) и браузерные уведомления при открытой вкладке.' },
  { title: 'Отправка сообщений по расписанию вне стрима', description: 'Приветствие запускается только при начале стрима или вручную. Периодических сообщений и анонсов по расписанию нет.' },
  { title: 'Аналитика и графики', description: 'Есть сводные счётчики за сегодня и текущую стрим-сессию, но нет графиков по дням, воронок и расширенной статистики.' },
  { title: 'Внешнее хранилище секретов (Vault, KMS)', description: 'Токены Twitch шифруются ключом TOKEN_ENCRYPTION_KEY и хранятся в локальной SQLite. Интеграции с HashiCorp Vault, AWS KMS и другими менеджерами секретов нет.' },
  { title: 'Командная работа и роли', description: 'Один аккаунт Twitch — один владелец панели. Приглашение других пользователей и разграничение прав не реализованы.' },
  { title: 'Оплата и тарифы', description: 'Биллинг, подписки и ограничения по тарифам отсутствуют.' },
  { title: 'Публичный API и вебхуки для внешних систем', description: 'Внутренние HTTP-маршруты панели не документированы как публичный API и могут меняться без предупреждения.' },
  { title: 'Локализация интерфейса', description: 'Интерфейс доступен только на русском языке.' },
  { title: 'Голосовые приветствия и видео', description: 'Сообщения — только текст в чате Twitch.' },
];

const LIMITATIONS: Array<{ title: string; description: string }> = [
  {
    title: 'Webhook EventSub требует публичного HTTPS',
    description: 'Twitch доставляет события только на HTTPS-адрес на порту 443. Для локального запуска без туннеля реальные события работать не будут — панель честно покажет, что подписки не активны.',
  },
  {
    title: 'Браузерные уведомления работают, пока открыта вкладка',
    description: 'Панель не регистрирует Service Worker и не отправляет push-уведомления при закрытом браузере.',
  },
  {
    title: 'Лимиты Twitch',
    description: 'Не более 20 сообщений за 30 секунд на канал и пауза не менее 30 секунд между одинаковыми текстами. Панель соблюдает эти ограничения автоматически.',
  },
  {
    title: 'Права на отправку',
    description: 'Отправка в чат канала разрешена Twitch только владельцу канала, модератору или VIP. Если аккаунт панели не подходит под эти роли, Twitch вернёт ошибку 403, и она отобразится в истории с пояснением.',
  },
];

export function UnimplementedTab() {
  return (
    <div className="space-y-4">
      <Alert tone="info" title="Эта вкладка — честный список того, чего в MVP нет">
        Ниже перечислены функции, которых нет в текущей версии панели. Они не показаны как рабочие кнопки и не имитируются демо-данными. Если вам
        нужна какая-то из них, это повод для следующей итерации продукта.
      </Alert>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Construction className="size-4 text-amber-300" /> Пока не реализовано
            <Badge tone="warning">MVP</Badge>
          </CardTitle>
          <CardDescription>Функции, которые отсутствуют в панели и не запланированы в рамках текущего MVP.</CardDescription>
        </CardHeader>
        <CardContent>
          <ul className="grid gap-2.5 md:grid-cols-2">
            {NOT_IMPLEMENTED.map((item) => (
              <li key={item.title} className="flex items-start gap-3 rounded-xl border border-border/70 bg-black/15 p-3.5">
                <div className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-lg bg-amber-500/12 text-amber-300">
                  <CircleDashed className="size-4" />
                </div>
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-medium leading-snug">{item.title}</span>
                    <Badge tone="muted">
                      <Ban className="size-3" /> Не реализовано
                    </Badge>
                  </div>
                  <p className="text-xs leading-relaxed text-muted-foreground">{item.description}</p>
                </div>
              </li>
            ))}
          </ul>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Info className="size-4 text-violet-300" /> Известные ограничения текущей версии
          </CardTitle>
          <CardDescription>Ограничения платформы и осознанные упрощения MVP, о которых важно знать заранее.</CardDescription>
        </CardHeader>
        <CardContent>
          <ul className="space-y-2">
            {LIMITATIONS.map((item) => (
              <li key={item.title} className="rounded-xl border border-border/70 bg-black/15 p-3.5">
                <div className="text-sm font-medium">{item.title}</div>
                <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{item.description}</p>
              </li>
            ))}
          </ul>
        </CardContent>
      </Card>
    </div>
  );
}
