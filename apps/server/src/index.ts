import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { buildApp } from './app';
import { REPO_ROOT, loadConfig } from './config';
import { Db } from './db';
import { uuid } from './util';

const LEASE_TTL_MS = 30_000;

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

function acquireLease(db: Db): string {
  const owner = uuid();
  const now = Date.now();
  const existing = db.get<{ owner_id: string; heartbeat_at: string; pid: number | null; hostname: string | null }>('SELECT * FROM instance_lease WHERE slot = 1');
  if (existing && Date.now() - Date.parse(existing.heartbeat_at) < LEASE_TTL_MS) {
    throw new Error(
      `Обнаружен другой запущенный экземпляр приложения (pid ${existing.pid ?? '?'} на ${existing.hostname ?? '?'}, heartbeat ${existing.heartbeat_at}). ` +
        'SQLite и фоновые воркеры рассчитаны на один экземпляр. Остановите его или дождитесь истечения блокировки (30 с).',
    );
  }
  db.run(
    `INSERT INTO instance_lease (slot, owner_id, hostname, pid, heartbeat_at) VALUES (1, ?, ?, ?, ?)
     ON CONFLICT(slot) DO UPDATE SET owner_id = excluded.owner_id, hostname = excluded.hostname, pid = excluded.pid, heartbeat_at = excluded.heartbeat_at`,
    owner,
    os.hostname(),
    process.pid,
    new Date(now).toISOString(),
  );
  return owner;
}

async function main(): Promise<void> {
  loadDotEnv();
  const cfg = loadConfig();
  const db = new Db(cfg.dbFile);
  let leaseOwner: string | null = null;
  if (cfg.instanceLease) leaseOwner = acquireLease(db);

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
    }, 10_000);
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
