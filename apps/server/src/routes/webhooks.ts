import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../context';
import { hmacSha256Hex, safeEqual } from '../crypto';
import { nowIso, parseJson } from '../util';

/**
 * Twitch EventSub webhook endpoint.
 * Security: HMAC-SHA256 over message_id + timestamp + raw body, 10-minute replay window,
 * deduplication by Twitch message id (PRIMARY KEY in eventsub_inbox).
 */
export function registerWebhookRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db, automation } = ctx;

  app.post('/api/webhooks/twitch/eventsub', async (req, reply) => {
    const raw = req.rawBody ?? Buffer.from(typeof req.body === 'string' ? req.body : JSON.stringify(req.body ?? {}), 'utf8');
    const h = req.headers;
    const messageId = String(h['twitch-eventsub-message-id'] ?? '');
    const timestamp = String(h['twitch-eventsub-message-timestamp'] ?? '');
    const signature = String(h['twitch-eventsub-message-signature'] ?? '');
    const messageType = String(h['twitch-eventsub-message-type'] ?? '');
    if (!messageId || !timestamp || !signature) return reply.code(403).send('missing headers');

    const secret = automation.getWebhookSecret();
    const expected = `sha256=${hmacSha256Hex(secret, messageId + timestamp + raw.toString('utf8'))}`;
    if (!safeEqual(expected, signature)) return reply.code(403).send('invalid signature');

    const tsMs = Date.parse(timestamp);
    if (!Number.isFinite(tsMs) || Math.abs(Date.now() - tsMs) > 10 * 60_000) return reply.code(403).send('stale timestamp');

    const payload = parseJson<any>(raw.toString('utf8'), null);
    if (!payload || typeof payload !== 'object') return reply.code(400).send('bad payload');

    if (messageType === 'webhook_callback_verification') {
      if (typeof payload.challenge !== 'string') return reply.code(400).send('missing challenge');
      const subId = String(payload.subscription?.id ?? '');
      if (subId) automation.markSubscriptionEnabledByVerification(subId);
      return reply.code(200).type('text/plain; charset=utf-8').send(payload.challenge);
    }

    if (messageType === 'revocation') {
      const subId = String(payload.subscription?.id ?? '');
      const status = String(payload.subscription?.status ?? 'revoked');
      if (subId) await automation.handleSubscriptionRevoked(subId, `Twitch отозвал подписку (${status}).`);
      return reply.code(204).send();
    }

    if (messageType === 'notification') {
      // Persist immediately and acknowledge fast; processing happens in the background worker.
      db.run(
        'INSERT OR IGNORE INTO eventsub_inbox (message_id, subscription_type, subscription_version, message_timestamp, payload, status, received_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        messageId,
        String(payload.subscription?.type ?? ''),
        String(payload.subscription?.version ?? ''),
        timestamp,
        raw.toString('utf8'),
        'pending',
        nowIso(),
      );
      return reply.code(204).send();
    }

    return reply.code(204).send();
  });
}
