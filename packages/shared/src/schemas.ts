import { z } from 'zod';
import { DEFAULTS, TWITCH_LIMITS, TWITCH_LOGIN_RE, normalizeLogin } from './constants';

const loginSchema = z
  .string()
  .transform((v) => normalizeLogin(v))
  .refine((v) => TWITCH_LOGIN_RE.test(v), 'Некорректный Twitch-ник (3–25 символов: латиница, цифры, подчёркивание)');

const messageSchema = z.string().trim().min(1, 'Сообщение не может быть пустым').max(500, 'Не более 500 символов');

export const returnToSchema = z
  .string()
  .max(500)
  .refine((v) => v.startsWith('/') && !v.startsWith('//') && !v.includes('\\'), 'Некорректный returnTo');

const uniqueLogins = (max: number) =>
  z
    .array(loginSchema)
    .max(max, `Не более ${max} пользователей`)
    .transform((arr) => Array.from(new Set(arr)));

export const autoReplyUpdateSchema = z.object({
  enabled: z.boolean(),
  greetings: z
    .array(z.string().trim().min(1).max(50))
    .min(1, 'Добавьте хотя бы один вариант приветствия')
    .max(30, 'Не более 30 вариантов')
    .transform((arr, ctx) => {
      const seen = new Set<string>();
      const out: string[] = [];
      for (const g of arr) {
        const key = g.toLowerCase();
        if (seen.has(key)) {
          ctx.addIssue({ code: 'custom', message: `Вариант «${g}» указан дважды` });
          continue;
        }
        seen.add(key);
        out.push(g);
      }
      return out;
    }),
  replyText: messageSchema,
  audienceMode: z.enum(['all', 'selected']),
  sensitivity: z.enum(['whole_message', 'word', 'substring']),
  caseSensitive: z.boolean(),
  cooldownSeconds: z
    .number()
    .int()
    .min(DEFAULTS.cooldownMinSeconds, `Минимальный cooldown — ${DEFAULTS.cooldownMinSeconds} с (защита от спама)`)
    .max(86400, 'Не более 86400 секунд'),
  replyToParent: z.boolean(),
  whiteList: uniqueLogins(DEFAULTS.maxAudienceEntries),
  blackList: uniqueLogins(DEFAULTS.maxAudienceEntries),
});

export const greetingSettingsSchema = z.object({
  enabled: z.boolean(),
  defaultMessage: messageSchema,
  defaultDelaySeconds: z.number().int().min(0, 'Минимум 0').max(3600, 'Не более 3600 секунд'),
});

export const targetCreateSchema = z.object({
  login: loginSchema,
  displayName: z.string().trim().max(50).nullish(),
  enabled: z.boolean().optional().default(true),
  message: z.union([messageSchema, z.literal(''), z.null()]).optional().transform((v) => (v ? v : null)),
  delaySeconds: z.number().int().min(0).max(3600).nullish(),
  sortOrder: z.number().int().min(0).max(100000).optional().default(0),
});

export const targetUpdateSchema = z
  .object({
    login: loginSchema.optional(),
    displayName: z.string().trim().max(50).nullish(),
    enabled: z.boolean().optional(),
    message: z.union([messageSchema, z.literal(''), z.null()]).optional().transform((v) => (v === undefined ? undefined : v ? v : null)),
    delaySeconds: z.number().int().min(0).max(3600).nullish(),
    sortOrder: z.number().int().min(0).max(100000).optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'Нет полей для обновления');

export const bulkAddSchema = z.object({
  logins: z.array(loginSchema).min(1, 'Укажите хотя бы один ник').max(DEFAULTS.maxTargets),
  defaults: z
    .object({
      enabled: z.boolean().optional().default(true),
      message: z.union([messageSchema, z.literal(''), z.null()]).optional(),
      delaySeconds: z.number().int().min(0).max(3600).nullish(),
    })
    .optional(),
});

export const targetIdsSchema = z.object({
  ids: z.array(z.string().uuid()).min(1, 'Выберите хотя бы одного пользователя').max(DEFAULTS.maxTargets),
});

export const targetBulkPatchSchema = z.object({
  ids: z.array(z.string().uuid()).min(1).max(DEFAULTS.maxTargets),
  enabled: z.boolean(),
});

export const importSchema = z.object({
  mode: z.enum(['merge', 'replace']).optional().default('merge'),
  entries: z
    .array(
      z.object({
        login: loginSchema,
        displayName: z.string().trim().max(50).nullish(),
        message: z.union([messageSchema, z.literal(''), z.null()]).optional(),
        delaySeconds: z.number().int().min(0).max(3600).nullish(),
        enabled: z.boolean().optional(),
        sortOrder: z.number().int().min(0).max(100000).optional(),
      }),
    )
    .min(1, 'Файл не содержит пользователей')
    .max(DEFAULTS.maxImportEntries, `Не более ${DEFAULTS.maxImportEntries} записей за импорт`),
});

export const testRunSchema = z
  .object({
    mode: z.enum(['live', 'dry_run']),
    scope: z.enum(['all', 'first_n', 'selected']),
    limit: z.number().int().min(1).max(DEFAULTS.maxTargets).optional(),
    targetIds: z.array(z.string().uuid()).max(DEFAULTS.maxTargets).optional(),
  })
  .superRefine((v, ctx) => {
    if (v.scope === 'first_n' && !v.limit) ctx.addIssue({ code: 'custom', path: ['limit'], message: 'Укажите количество пользователей' });
    if (v.scope === 'selected' && (!v.targetIds || v.targetIds.length === 0))
      ctx.addIssue({ code: 'custom', path: ['targetIds'], message: 'Выберите получателей' });
  });

export const settingsUpdateSchema = z
  .object({
    autoResume: z.boolean().optional(),
    notifyBrowser: z.boolean().optional(),
    notifyErrors: z.boolean().optional(),
    notifyLive: z.boolean().optional(),
    notifyAutoReply: z.boolean().optional(),
    historyRetentionDays: z.number().int().min(1).max(365).optional(),
    rateLimitPer30s: z.number().int().min(1).max(TWITCH_LIMITS.chatMessagesPer30s).optional(),
    duplicateGuardSeconds: z.number().int().min(31, 'Минимум 31 с: Twitch отклоняет одинаковые сообщения чаще раза в 30 с').max(120).optional(),
    eventMaxAgeSeconds: z.number().int().min(5).max(300).optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'Нет полей для обновления');

export const dryRunSchema = z.object({ enabled: z.boolean() });

export const channelConnectSchema = z.object({ login: z.string().trim().min(1).max(300) });

export const profileCreateSchema = z.object({
  name: z.string().trim().min(1, 'Укажите название').max(40, 'Не более 40 символов'),
  copyFromProfileId: z.string().uuid().optional(),
});

export const profileRenameSchema = z.object({ name: z.string().trim().min(1).max(40) });

export const profileDuplicateSchema = z.object({ name: z.string().trim().min(1).max(40) });

export const deleteAccountSchema = z.object({ confirm: z.string().trim().min(1) });

export const historyQuerySchema = z.object({
  from: z.string().optional(),
  to: z.string().optional(),
  user: z.string().trim().max(50).optional(),
  category: z.string().trim().max(40).optional(),
  result: z.string().trim().max(30).optional(),
  page: z.coerce.number().int().min(1).optional().default(1),
  pageSize: z.coerce.number().int().min(1).max(100).optional().default(25),
});

export const historyExportQuerySchema = z.object({
  from: z.string().optional(),
  to: z.string().optional(),
  user: z.string().trim().max(50).optional(),
  category: z.string().trim().max(40).optional(),
  result: z.string().trim().max(30).optional(),
  format: z.enum(['csv', 'json']).optional().default('csv'),
});

export const dashboardQuerySchema = z.object({});
