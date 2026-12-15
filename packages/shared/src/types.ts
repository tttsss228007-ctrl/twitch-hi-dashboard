import type { Sensitivity } from './matcher';

export type AudienceMode = 'all' | 'selected';
export type RunMode = 'live' | 'dry_run';
export type RunStatus = 'running' | 'completed' | 'cancelled';
export type RunReason = 'stream_online' | 'helix_reconcile' | 'channel_connected' | 'manual_test';
export type RunItemStatus = 'pending' | 'sending' | 'sent' | 'simulated' | 'error' | 'skipped';
export type OutboxStatus = 'pending' | 'sending' | 'sent' | 'simulated' | 'error' | 'dropped' | 'cancelled';

export interface MeResponse {
  account: {
    id: string;
    login: string;
    displayName: string;
    profileImageUrl: string | null;
  };
  csrfToken: string;
  twitchConfigured: boolean;
}

export interface AuthConfigResponse {
  twitchConfigured: boolean;
  callbackUrl: string;
  eventsubCallbackUrl: string;
  appUrl: string;
  httpsOk: boolean;
  issues: string[];
  scopes: Array<{ scope: string; purpose: string }>;
}

export interface ConnectionStatus {
  token: {
    status: 'active' | 'needs_reauth' | 'revoked' | 'missing';
    expiresAt: string | null;
    scopes: string[];
    lastCheckedAt: string | null;
  };
  channel: {
    connected: boolean;
    id: string | null;
    login: string | null;
    displayName: string | null;
  };
  subscriptions: Array<{ type: string; status: string; subscriptionId: string; revokedReason: string | null }>;
  webhookLastDeliveryAt: string | null;
  api: { healthy: boolean; lastOkAt: string | null; lastErrorAt: string | null; lastError: string | null };
  /** True when messages can be sent right now. */
  ready: boolean;
  /** True when chat events are being received (chat subscription enabled + token active). */
  chatReady: boolean;
  issues: string[];
}

export interface AccountSettings {
  masterEnabled: boolean;
  pausedAll: boolean;
  dryRun: boolean;
  autoResume: boolean;
  notifyBrowser: boolean;
  notifyErrors: boolean;
  notifyLive: boolean;
  notifyAutoReply: boolean;
  historyRetentionDays: number;
  rateLimitPer30s: number;
  duplicateGuardSeconds: number;
  eventMaxAgeSeconds: number;
}

export interface ProfileSummary {
  id: string;
  name: string;
  active: boolean;
  createdAt: string;
  updatedAt: string;
  targetsCount?: number;
}

export interface RunCounts {
  total: number;
  pending: number;
  sending: number;
  sent: number;
  simulated: number;
  error: number;
  skipped: number;
}

export interface RunSummary {
  id: string;
  profileId: string;
  profileName: string | null;
  channelId: string;
  streamSessionId: string | null;
  reason: RunReason;
  mode: RunMode;
  isAuto: boolean;
  status: RunStatus;
  note: string | null;
  createdAt: string;
  startedAt: string | null;
  completedAt: string | null;
  counts: RunCounts;
}

export interface RunItem {
  id: string;
  runId: string;
  targetId: string | null;
  login: string;
  displayName: string | null;
  message: string;
  delaySeconds: number;
  sortOrder: number;
  status: RunItemStatus;
  twitchMessageId: string | null;
  errorCode: string | null;
  errorReason: string | null;
  outboxId: string | null;
  plannedAt: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface RunDetails extends RunSummary {
  items: RunItem[];
}

export interface ActivityRow {
  id: string;
  occurredAt: string;
  eventType: string;
  category: string;
  result: string;
  userLogin: string | null;
  userId: string | null;
  message: string | null;
  code: string | null;
  reason: string | null;
  outboxId: string | null;
  runId: string | null;
  details: Record<string, unknown> | null;
}

export interface DashboardResponse {
  now: string;
  automation: {
    masterEnabled: boolean;
    pausedAll: boolean;
    dryRun: boolean;
    state: 'off' | 'paused' | 'dry_run' | 'active';
    activeProfile: { id: string; name: string } | null;
    autoReplyEnabled: boolean;
    greetingEnabled: boolean;
    targetsEnabled: number;
  };
  connection: ConnectionStatus;
  stream: {
    state: 'live' | 'offline' | 'unknown';
    streamId: string | null;
    startedAt: string | null;
    lastReconciledAt: string | null;
    autoGreeting: { runId: string; status: RunStatus; note: string | null; mode: RunMode } | null;
  };
  stats: {
    session: {
      id: string;
      startedAt: string | null;
      isLive: boolean;
      sent: number;
      autoReplies: number;
      greetingSent: number;
      simulated: number;
    } | null;
    today: { sent: number; autoReplies: number; simulated: number };
  };
  queue: { pending: number; sending: number };
  activeRun: RunSummary | null;
  lastAction: ActivityRow | null;
  recentActions: ActivityRow[];
  notify: { browser: boolean; errors: boolean; live: boolean; autoReply: boolean };
}

export interface AudienceEntry {
  id: string;
  listType: 'white' | 'black';
  login: string;
  displayName: string | null;
  twitchUserId: string | null;
}

export interface AutoReplySettings {
  profileId: string;
  enabled: boolean;
  greetings: string[];
  replyText: string;
  audienceMode: AudienceMode;
  sensitivity: Sensitivity;
  caseSensitive: boolean;
  cooldownSeconds: number;
  replyToParent: boolean;
}

export interface AutoReplyData {
  profile: { id: string; name: string };
  settings: AutoReplySettings;
  whiteList: AudienceEntry[];
  blackList: AudienceEntry[];
}

export interface GreetingSettings {
  profileId: string;
  enabled: boolean;
  defaultMessage: string;
  defaultDelaySeconds: number;
}

export interface LastItemInfo {
  status: RunItemStatus;
  errorCode: string | null;
  errorReason: string | null;
  finishedAt: string | null;
  runId: string;
  runMode: RunMode;
  runReason: RunReason;
  message: string;
}

export interface GreetingTarget {
  id: string;
  login: string;
  displayName: string | null;
  enabled: boolean;
  message: string | null;
  delaySeconds: number | null;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
  lastItem: LastItemInfo | null;
}

export interface GreetingData {
  profile: { id: string; name: string };
  settings: GreetingSettings;
  targets: GreetingTarget[];
  runs: RunSummary[];
}

export interface HistoryResponse {
  rows: ActivityRow[];
  total: number;
  page: number;
  pageSize: number;
}

export interface SessionInfo {
  id: string;
  createdAt: string;
  lastSeenAt: string;
  expiresAt: string;
  userAgent: string | null;
  current: boolean;
}

export interface SettingsData {
  settings: AccountSettings;
  profiles: ProfileSummary[];
  sessions: SessionInfo[];
  connection: ConnectionStatus;
  account: { login: string; displayName: string; profileImageUrl: string | null; twitchUserId: string; createdAt: string };
}

export interface ImportEntry {
  login: string;
  displayName?: string | null;
  message?: string | null;
  delaySeconds?: number | null;
  enabled?: boolean;
  sortOrder?: number;
}

export interface BulkAddResult {
  added: number;
  updated: number;
  skipped: Array<{ login: string; reason: string }>;
  targets: GreetingTarget[];
}

export interface ApiErrorBody {
  error: string;
  message: string;
  code?: string;
  issues?: Array<{ path: string; message: string }>;
}

export interface TestRunInput {
  mode: RunMode;
  scope: 'all' | 'first_n' | 'selected';
  limit?: number;
  targetIds?: string[];
}
