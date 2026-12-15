export const TWITCH_SCOPES = ['user:read:chat', 'user:write:chat', 'user:bot'] as const;

export const SCOPE_DESCRIPTIONS: Array<{ scope: string; purpose: string }> = [
  { scope: 'user:read:chat', purpose: 'Чтение сообщений чата выбранного канала через EventSub — нужно для автоответов.' },
  { scope: 'user:write:chat', purpose: 'Отправка сообщений в чат от имени вашего аккаунта.' },
  { scope: 'user:bot', purpose: 'Право аккаунта работать как чат-бот при отправке сообщений.' },
];

export const DEFAULTS = {
  replyText: 'hi',
  greetings: ['hi', 'hello', 'hey', 'привет', 'хай'],
  cooldownSeconds: 60,
  cooldownMinSeconds: 30,
  defaultMessage: 'hi',
  defaultDelaySeconds: 5,
  rateLimitPer30s: 15,
  duplicateGuardSeconds: 31,
  eventMaxAgeSeconds: 30,
  historyRetentionDays: 30,
  maxTargets: 2000,
  maxAudienceEntries: 300,
  maxImportEntries: 2000,
  importMaxBytes: 512 * 1024,
  rateWindowSeconds: 30,
} as const;

/** Twitch hard limits that the scheduler must never exceed. */
export const TWITCH_LIMITS = {
  chatMessagesPer30s: 20,
  duplicateMessageSeconds: 30,
} as const;

export const TWITCH_LOGIN_RE = /^[a-zA-Z0-9_]{3,25}$/;

export function normalizeLogin(raw: string): string {
  return String(raw ?? '').trim().replace(/^@+/, '').replace(/^https?:\/\/(www\.)?twitch\.tv\//i, '').replace(/\/+$/, '').toLowerCase();
}

export const SUBSCRIPTION_LABELS: Record<string, string> = {
  'channel.chat.message': 'Чтение чата (channel.chat.message)',
  'stream.online': 'Начало стрима (stream.online)',
  'stream.offline': 'Конец стрима (stream.offline)',
};

export function subscriptionLabel(type: string): string {
  return SUBSCRIPTION_LABELS[type] ?? type;
}

export const REASON_LABELS: Record<string, string> = {
  stream_online: 'Событие stream.online',
  helix_reconcile: 'Сверка состояния (стрим уже шёл)',
  channel_connected: 'Канал подключён во время стрима',
  manual_test: 'Ручной тестовый запуск',
};

export const RUN_STATUS_LABELS: Record<string, string> = {
  running: 'Выполняется',
  completed: 'Завершён',
  cancelled: 'Отменён',
};

export const RUN_NOTE_LABELS: Record<string, string> = {
  dry_run: 'Режим Dry Run — сообщения не отправлялись',
  automation_off: 'Автоматизация выключена',
  paused_all: 'Pause All',
  greeting_disabled: 'Приветствие при старте выключено',
  no_targets: 'Нет активных получателей',
  stream_offline: 'Стрим завершился',
  cancelled_by_user: 'Отменён пользователем',
  dry_run_enabled: 'Включён Dry Run',
  automation_disabled: 'Автоматизация выключена',
};

export const ITEM_STATUS_LABELS: Record<string, string> = {
  pending: 'Ожидает',
  sending: 'Отправляется',
  sent: 'Отправлено',
  simulated: 'Симуляция',
  error: 'Ошибка',
  skipped: 'Пропущено',
};

export const OUTBOX_STATUS_LABELS: Record<string, string> = {
  pending: 'В очереди',
  sending: 'Отправляется',
  sent: 'Отправлено',
  simulated: 'Симуляция',
  error: 'Ошибка',
  dropped: 'Отклонено Twitch',
  cancelled: 'Отменено',
};

export const CATEGORY_LABELS: Record<string, string> = {
  auto_reply: 'Автоответ',
  greeting: 'Приветствие при старте',
  stream: 'Стрим',
  automation: 'Автоматизация',
  connection: 'Подключение',
  auth: 'Авторизация',
  settings: 'Настройки',
  system: 'Система',
};

export const EVENT_TYPE_LABELS: Record<string, string> = {
  auto_reply: 'Автоответ',
  greeting_run_started: 'Запуск приветствия',
  greeting_run_completed: 'Приветствие завершено',
  greeting_run_cancelled: 'Приветствие отменено',
  greeting_message: 'Приветствие при старте',
  stream_online: 'Стрим начался',
  stream_offline: 'Стрим завершился',
  automation_enabled: 'Автоматизация включена',
  automation_disabled: 'Автоматизация выключена',
  automation_paused: 'Pause All',
  automation_resumed: 'Pause All снят',
  dry_run_enabled: 'Dry Run включён',
  dry_run_disabled: 'Dry Run выключен',
  queue_cancelled: 'Очередь отменена',
  connection_check: 'Проверка подключения',
  subscriptions_updated: 'Подписки EventSub',
  subscription_revoked: 'Подписка отозвана',
  connection_error: 'Ошибка подключения',
  channel_connected: 'Канал подключён',
  channel_disconnected: 'Канал отключён',
  api_degraded: 'Twitch API недоступен',
  api_recovered: 'Twitch API восстановлен',
  auth_login: 'Вход выполнен',
  auth_logout: 'Выход',
  auth_error: 'Ошибка авторизации',
  profile_activated: 'Профиль активирован',
  profile_created: 'Профиль создан',
  profile_deleted: 'Профиль удалён',
  data_exported: 'Экспорт данных',
  retention_cleanup: 'Очистка истории',
};

export const RESULT_LABELS: Record<string, string> = {
  queued: 'В очереди',
  started: 'Запущено',
  completed: 'Завершено',
  sent: 'Успешно',
  simulated: 'Симуляция',
  ok: 'Успешно',
  info: 'Информация',
  warning: 'Предупреждение',
  skipped: 'Пропущено',
  cancelled: 'Отменено',
  dropped: 'Отклонено',
  error: 'Ошибка',
  paused: 'Пауза',
};

/** Human-readable explanations for Twitch chat drop codes and API errors. */
export const TWITCH_ERROR_HINTS: Record<string, string> = {
  msg_duplicate: 'Twitch отклонил сообщение: одинаковый текст уже отправляли в этот канал менее 30 секунд назад.',
  msg_rejected: 'Twitch отклонил сообщение (msg_rejected): обычно это ссылки или текст, запрещённый настройками канала.',
  msg_rejected_mandatory: 'Twitch отклонил сообщение: не заполнено обязательное поле.',
  msg_banned: 'Аккаунт заблокирован в чате этого канала.',
  msg_room_not_found: 'Чат канала не найден.',
  msg_channel_suspended: 'Канал приостановлен Twitch.',
  msg_channel_blocked: 'Отправка заблокирована: аккаунт не является владельцем канала или его модератором.',
  msg_timed_out: 'Аккаунт находится в тайм-ауте в этом канале.',
  msg_bad_character: 'В сообщении есть недопустимые символы.',
  automod_held: 'Сообщение задержано AutoMod и не опубликовано.',
  automod_rejected: 'Сообщение отклонено AutoMod.',
  slow_mode: 'В канале включён slow mode — сообщение не отправлено.',
  followers_only_mode: 'Чат доступен только подписчикам канала (followers-only).',
  subs_only_mode: 'Чат доступен только сабскрайберам.',
  email_unverified: 'Email аккаунта не подтверждён.',
  user_banned: 'Пользователь забанен в канале.',
  msg_requires_verified_phone_number: 'Для отправки сообщений требуется подтверждённый номер телефона.',
  unauthorized: 'Токен недействителен. Требуется повторная авторизация Twitch.',
  needs_reauth: 'Требуется повторная авторизация Twitch.',
  unknown_result: 'Результат отправки неизвестен (сетевая ошибка или сбой Twitch). Повтор не выполнялся, чтобы не создать дубль.',
  rate_limited: 'Twitch вернул 429 слишком много раз подряд. Сообщение не отправлено.',
  not_moderator: 'Аккаунт не является владельцем или модератором канала, поэтому Twitch запрещает отправку.',
  forbidden_send: 'Twitch запретил отправку (HTTP 403): аккаунт не является владельцем/модератором канала, забанен или у токена нет нужных прав.',
  bad_request: 'Twitch отклонил запрос отправки (HTTP 400). Проверьте текст сообщения и выбранный канал.',
  connection_error: 'Ошибка синхронизации подключения с Twitch.',
  stream_offline: 'Стрим завершился до отправки.',
  paused_all: 'Отменено из-за Pause All.',
  automation_disabled: 'Отменено: автоматизация выключена.',
  dry_run_enabled: 'Отменено: включён режим Dry Run.',
  cancelled_by_user: 'Отменено пользователем.',
  config_changed: 'Отменено: изменились настройки канала или профиля.',
  outbox_missing: 'Задание отправки не найдено.',
  http_error: 'Twitch API вернул ошибку.',
};

export function explainTwitchError(code?: string | null, fallback?: string | null): string {
  if (code && TWITCH_ERROR_HINTS[code]) return TWITCH_ERROR_HINTS[code];
  if (fallback) return fallback;
  return 'Неизвестная ошибка Twitch.';
}
