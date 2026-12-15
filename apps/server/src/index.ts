import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { buildApp } from './app';
import { REPO_ROOT, loadConfig } from './config';
import { Db } from './db';
import { uuid } from './util';

const LEASE_TTL_MS = 30_000;
const LEASE_HEARTBEAT_MS = 10_000;
const LEASE_WAIT_MS = 45_000;
const LEASE_POLL_MS = 1_500;

/** True if a process with this pid exists in the current container/namespace. */
function isProcessAlive(pid: number | null): boolean {
  if (!pid || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** Loads variables from the repository root .env (if present) without overriding real environment variables. */
function loadDotEnv(): void {
  const envFile = path.join(REPO_ROOT, '.env');
  if (!fs.existsSync(envFile) || typeof process.loadEnvFile !== 'function') return;
  try {
    process.loadEnvFile(envFile);
  } catch (err) {
    console.warn(`Не удалось прочитать ${envFile}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

interface LeaseRow {
  owner_id: string;
  heartbeat_at: string;
  pid: number | null;
  hostname: string | null;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Acquires the single-instance lease. A restart of the same container (Docker restart, Bothost recreate)
 * leaves the previous row behind until it becomes stale; instead of crash-looping until the TTL expires,
 * we detect a dead process in the same container immediately and otherwise wait for the lease to expire.
 */
async function acquireLease(db: Db): Promise<string> {
  const owner = uuid();
  const hostname = os.hostname();
  const deadline = Date.now() + LEASE_WAIT_MS;
  let announced = false;
  for (;;) {
    const now = Date.now();
    const existing = db.get<LeaseRow>('SELECT owner_id, heartbeat_at, pid, hostname FROM instance_lease WHERE slot = 1');
    const fresh = existing ? now - Date.parse(existing.heartbeat_at) < LEASE_TTL_MS : false;
    const sameContainer = existing?.hostname === hostname;
    const holderDead = !existing || (sameContainer && existing.pid !== process.pid && !isProcessAlive(existing.pid));
    if (!fresh || holderDead) {
      db.run(
        `INSERT INTO instance_lease (slot, owner_id, hostname, pid, heartbeat_at) VALUES (1, ?, ?, ?, ?)
         ON CONFLICT(slot) DO UPDATE SET owner_id = excluded.owner_id, hostname = excluded.hostname, pid = excluded.pid, heartbeat_at = excluded.heartbeat_at`,
        owner,
        hostname,
        process.pid,
        new Date(now).toISOString(),
      );
      if (announced) console.log('Блокировка экземпляра получена, запуск продолжается.');
      return owner;
    }
    if (now >= deadline) {
      throw new Error(
        `Обнаружен другой запущенный экземпляр приложения (pid ${existing?.pid ?? '?'} на ${existing?.hostname ?? '?'}, heartbeat ${existing?.heartbeat_at ?? '?'}). ` +
          'SQLite и фоновые воркеры рассчитаны на один экземпляр. Остановите его или дождитесь истечения блокировки (30 с).',
      );
    }
    if (!announced) {
      console.warn(`Ожидание блокировки экземпляра (pid ${existing?.pid ?? '?'} на ${existing?.hostname ?? '?'})…`);
      announced = true;
    }
    await sleep(LEASE_POLL_MS);
  }
}

async function main(): Promise<void> {
  loadDotEnv();
  const cfg = loadConfig();
  const db = new Db(cfg.dbFile);
  let leaseOwner: string | null = null;
  if (cfg.instanceLease) leaseOwner = await acquireLease(db);

  const built = await buildApp({ config: cfg, db });
  const { app, ctx } = built;

  let heartbeat: NodeJS.Timeout | null = null;
  if (leaseOwner) {
    heartbeat = setInterval(() => {
      try {
        db.run('UPDATE instance_lease SET heartbeat_at = ? WHERE slot = 1 AND owner_id = ?', new Date().toISOString(), leaseOwner);
      } catch (err) {
        console.error('[lease] heartbeat failed:', err);
      }
    }, LEASE_HEARTBEAT_MS);
    heartbeat.unref?.();
  }

  await app.listen({ port: cfg.port, host: cfg.host });
  ctx.automation.start();

  console.log(`Twitch Hi Dashboard запущен: ${cfg.appUrl} (слушает ${cfg.host}:${cfg.port})`);
  console.log(`Данные: ${cfg.dbFile}`);
  if (!cfg.twitch.configured) {
    console.warn('ВНИМАНИЕ: TWITCH_CLIENT_ID / TWITCH_CLIENT_SECRET не заданы — вход через Twitch недоступен.');
  }
  if (!cfg.isProd && !cfg.publicUrlIsHttps) {
    console.warn('Dev-режим: для реального EventSub нужен публичный HTTPS-адрес (APP_URL) и туннель на локальный порт.');
  }

  let closing = false;
  const shutdown = async (signal: string) => {
    if (closing) return;
    closing = true;
    console.log(`Получен ${signal}, остановка…`);
    if (heartbeat) clearInterval(heartbeat);
    try {
      ctx.automation.stop();
      await app.close();
    } catch (err) {
      console.error('Ошибка остановки:', err);
    }
    try {
      if (leaseOwner) db.run('DELETE FROM instance_lease WHERE owner_id = ?', leaseOwner);
    } catch {
      /* ignore */
    }
    db.close();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error('Не удалось запустить сервер:', err instanceof Error ? err.message : err);
  process.exit(1);
});
