import test from 'node:test';
import assert from 'node:assert/strict';
import {
  callApi,
  connectChannel,
  createGreetingTarget,
  createTestEnv,
  enableAutoReply,
  getSettings,
  loginAs,
  sendChatEvent,
  sendStreamEvent,
  setGreetingSettings,
  sleep,
  tick,
} from './helpers';

test('401 from Helix chat triggers a token refresh and a single retry without losing the reply', async () => {
  const env = await createTestEnv();
  try {
    const session = await loginAs(env, 'alice');
    await connectChannel(env, session);
    await enableAutoReply(env, session, { replyText: 'hi' });
    const credBefore = env.ctx.db.get<any>('SELECT access_token_enc FROM twitch_credentials WHERE account_id = ?', session.accountId);

    // Twitch invalidates the stored access token; the refresh token is still valid.
    env.fake.invalidateTokensFor('1001');
    await sendChatEvent(env, {
      accountId: session.accountId,
      channelId: '1001',
      chatter: { id: '1002', login: 'bob' },
      text: 'hi',
      messageId: 'refresh-1',
    });
    await tick(env);

    const rows = env.ctx.db.all<any>('SELECT * FROM outbox_messages WHERE account_id = ?', session.accountId);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].status, 'sent');
    assert.equal(rows[0].attempts, 1, 'the retried request is still a single logical attempt');
    assert.equal(rows[0].drop_code, null);
    assert.equal(env.fake.sentMessages.length, 1);
    assert.equal(env.fake.sentMessages[0].message, 'hi');
    assert.equal(env.fake.chatAttempts, 1, 'only the retried request carried a valid token');

    // Tokens were rotated and stay encrypted at rest
    const credAfter = env.ctx.db.get<any>('SELECT access_token_enc, status FROM twitch_credentials WHERE account_id = ?', session.accountId);
    assert.equal(credAfter.status, 'active');
    assert.notEqual(credAfter.access_token_enc, credBefore.access_token_enc);
    assert.ok(!credAfter.access_token_enc.includes('user-token'));

    const settings = await getSettings(env, session);
    assert.equal(settings.connection.token.status, 'active');
    assert.equal(settings.connection.ready, true);
  } finally {
    await env.close();
  }
});

test('greeting run obeys the per-account rate limit (1 message per 30s) before sending the next target', async () => {
  const env = await createTestEnv();
  try {
    const session = await loginAs(env, 'alice');
    await connectChannel(env, session);
    await callApi(env.app, session, 'POST', '/api/automation/master', { enabled: true });
    const patch = await callApi(env.app, session, 'PATCH', '/api/settings', { rateLimitPer30s: 1 });
    assert.equal(patch.statusCode, 200, patch.body);
    assert.equal(patch.json().settings.rateLimitPer30s, 1);

    await setGreetingSettings(env, session, { enabled: true, defaultMessage: 'Привет, {name}!', defaultDelaySeconds: 0 });
    await createGreetingTarget(env, session, { login: 'bob', message: 'Первый, {name}', delaySeconds: 0 });
    await createGreetingTarget(env, session, { login: 'charlie', message: 'Второй, {name}', delaySeconds: 0 });

    await sendStreamEvent(env, { accountId: session.accountId, channelId: '1001', kind: 'online', streamId: 'stream-rate' });
    await tick(env);
    assert.equal(env.fake.sentMessages.length, 1);
    assert.equal(env.fake.sentMessages[0].message, 'Первый, Bob');

    // Several more ticks within the same 30s window must not send the second target
    for (let i = 0; i < 4; i++) {
      await tick(env);
      await sleep(5);
    }
    assert.equal(env.fake.sentMessages.length, 1, 'second message must wait for the rate limit window');
    const pending = env.ctx.db.get<any>("SELECT * FROM outbox_messages WHERE account_id = ? AND status = 'pending'", session.accountId);
    assert.ok(pending, 'second target must be queued as pending');
    assert.equal(pending.message, 'Второй, Charlie');

    // Once the previous send leaves the 30s window, the pending target is delivered and the run completes
    const old = new Date(Date.now() - 40_000).toISOString();
    env.ctx.db.run("UPDATE outbox_messages SET sent_at = ? WHERE account_id = ? AND status = 'sent'", old, session.accountId);
    for (let i = 0; i < 6; i++) {
      await tick(env);
      await sleep(5);
      const run = env.ctx.db.get<any>("SELECT status FROM greeting_runs WHERE account_id = ? AND is_auto = 1", session.accountId);
      if (run?.status === 'completed') break;
    }
    assert.equal(env.fake.sentMessages.length, 2);
    assert.equal(env.fake.sentMessages[1].message, 'Второй, Charlie');
    const run = env.ctx.db.get<any>("SELECT status, note FROM greeting_runs WHERE account_id = ? AND is_auto = 1", session.accountId);
    assert.equal(run.status, 'completed');
    assert.equal(run.note, null);
  } finally {
    await env.close();
  }
});
