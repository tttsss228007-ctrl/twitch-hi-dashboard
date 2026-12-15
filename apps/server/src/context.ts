import type { AuthService, RateLimiter } from './auth';
import type { Automation } from './automation';
import type { AppConfig } from './config';
import type { Db } from './db';
import type { SseHub } from './events';
import type { TwitchClient } from './twitch';

export interface AppContext {
  cfg: AppConfig;
  db: Db;
  twitch: TwitchClient;
  hub: SseHub;
  automation: Automation;
  auth: AuthService;
  limiter: RateLimiter;
}

export const APP_VERSION = '1.0.0';
