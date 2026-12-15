import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TEST_WEBHOOK_SECRET,
  callApi,
  connectChannel,
  createTestEnv,
  getSettings,
  loginAs,
  sendEventSub,
  signEventSub,
  verifySubscriptions,
} from './helpers';

test('OAuth login: state/cookie binding, single-use state, session cookie and CSRF protection', async () => {
  const env = await createTestEnv();
  try {
    const start = await env.app.inject({ method: 'GET', url: '/api/auth/twitch/start' });
    assert.equal(start.statusCode, 302);
    const location = new URL(String(start.headers.location));
    assert.equal(`${location.origin}${location.pathname}`, `${env.fake.url}/oauth2/authorize`);
    assert.equal(location.searchParams.get('response_type'), 'code');
    assert.equal(location.searchParams.get('scope'), 'user:read:chat user:write:chat user:bot');
    assert.equal(location.searchParams.get('redirect_uri'), 'http://localhost:3000/api/auth/twitch/callback');
    const state = location.searchParams.get('state')!;
    const oauthCookie = start.cookies.find((c) => c.name === 'thd_oauth')!;
    assert.ok(oauthCookie && oauthCookie.value);
    assert.ok(!start.cookies.some((c) => c.name === 'thd_session'), 'login start must not create a session');

    // Unknown state
    const badState = await env.app.inject({
      method: 'GET',
      url: `/api/auth/twitch/callback?code=${encodeURIComponent(env.fake.codeFor('alice'))}&state=wrong`,
      cookies: { thd_oauth: oauthCookie.value },
    });
    assert.equal(badState.statusCode, 302);
    assert.equal(badState.headers.location, '/login?error=state');

    // Valid state but a different browser (cookie mismatch)
    const wrongBrowser = await env.app.inject({
      method: 'GET',
      url: `/api/auth/twitch/callback?code=${encodeURIComponent(env.fake.codeFor('alice'))}&state=${encodeURIComponent(state)}`,
      cookies: { thd_oauth: 'some-other-browser-token' },
    });
    assert.equal(wrongBrowser.statusCode, 302);
    assert.equal(wrongBrowser.headers.location, '/login?error=state');

    // Happy path
    const cb = await env.app.inject({
      method: 'GET',
      url: `/api/auth/twitch/callback?code=${encodeURIComponent(env.fake.codeFor('alice'))}&state=${encodeURIComponent(state)}`,
      cookies: { thd_oauth: oauthCookie.value },
    });
    assert.equal(cb.statusCode, 302);
    assert.equal(cb.headers.location, '/');
    const sessionCookie = cb.cookies.find((c) => c.name === 'thd_session')!;
    assert.ok(sessionCookie?.value);
    assert.ok(cb.cookies.some((c) => c.name === 'thd_oauth' && !c.value), 'OAuth cookie must be cleared');

    // State cannot be replayed
    const replay = await env.app.inject({
      method: 'GET',
      url: `/api/auth/twitch/callback?code=${encodeURIComponent(env.fake.codeFor('alice'))}&state=${encodeURIComponent(state)}`,
      cookies: { thd_oauth: oauthCookie.value },
    });
    assert.equal(replay.statusCode, 302);
    assert.equal(replay.headers.location, '/login?error=state');

    const me = await env.app.inject({ method: 'GET', url: '/api/me', cookies: { thd_session: sessionCookie.value } });
    assert.equal(me.statusCode, 200);
    const meBody = me.json();
    assert.equal(meBody.account.login, 'alice');
    assert.equal(meBody.account.displayName, 'Alice');
    assert.equal(meBody.twitchConfigured, true);
    assert.ok(typeof meBody.csrfToken === 'string' && meBody.csrfToken.length > 20);

    const session = {
      id: sessionCookie.value,
      accountId: meBody.account.id,
      login: 'alice',
      twitchUserId: '1001',
      cookieValue: sessionCookie.value,
      csrf: meBody.csrfToken,
    };

    // Defaults after first login
    const settings = await getSettings(env, session);
    assert.equal(settings.settings.masterEnabled, false);
    assert.equal(settings.profiles.length, 1);
    assert.equal(settings.profiles[0].name, 'Основной');
    assert.equal(settings.profiles[0].active, true);
    assert.equal(settings.connection.token.status, 'active');
    assert.deepEqual(settings.connection.token.scopes, ['user:read:chat', 'user:write:chat', 'user:bot']);
    assert.equal(settings.connection.channel.connected, false);
    assert.equal(settings.connection.ready, false);
    assert.equal(settings.sessions.length, 1);
    assert.equal(settings.sessions[0].current, true);

    // Unauthenticated and CSRF-protected requests are rejected
    assert.equal((await env.app.inject({ method: 'GET', url: '/api/settings' })).statusCode, 401);
    const noCsrf = await env.app.inject({
      method: 'POST',
      url: '/api/automation/master',
      cookies: { thd_session: sessionCookie.value },
      payload: { enabled: true },
    });
    assert.equal(noCsrf.statusCode, 403);
    assert.equal(noCsrf.json().error, 'csrf');
    const badOrigin = await env.app.inject({
      method: 'POST',
      url: '/api/automation/master',
      cookies: { thd_session: sessionCookie.value },
      headers: { 'x-csrf-token': meBody.csrfToken, origin: 'https://evil.example' },
      payload: { enabled: true },
    });
    assert.equal(badOrigin.statusCode, 403);
    assert.equal(badOrigin.json().error, 'bad_origin');
  } finally {
    await env.close();
  }
});

test('OAuth callback: access_denied and unknown code redirect to login with an error code', async () => {
  const env = await createTestEnv();
  try {
    const denied = await env.app.inject({ method: 'GET', url: '/api/auth/twitch/callback?error=access_denied' });
    assert.equal(denied.statusCode, 302);
    assert.equal(denied.headers.location, '/login?error=access_denied');

    const start = await env.app.inject({ method: 'GET', url: '/api/auth/twitch/start' });
    const state = new URL(String(start.headers.location)).searchParams.get('state')!;
    const oauthCookie = start.cookies.find((c) => c.name === 'thd_oauth')!;
    const badCode = await env.app.inject({
      method: 'GET',
      url: `/api/auth/twitch/callback?code=code%3Aghost&state=${encodeURIComponent(state)}`,
      cookies: { thd_oauth: oauthCookie.value },
    });
    assert.equal(badCode.statusCode, 302);
    assert.equal(badCode.headers.location, '/login?error=callback_failed');
  } finally {
    await env.close();
  }
});

test('connecting a channel creates EventSub subscriptions, verification enables them, and sending becomes ready', async () => {
  const env = await createTestEnv();
  try {
    const session = await loginAs(env, 'alice');
    const res = await callApi(env.app, session, 'POST', '/api/twitch/connect', { login: '@Alice' });
    assert.equal(res.statusCode, 200, res.body);
    const body = res.json();
    assert.deepEqual(body.warnings, []);
    assert.equal(body.connection.channel.login, 'alice');
    assert.equal(body.connection.channel.id, '1001');
    assert.equal(body.connection.ready, false);
    assert.equal(body.connection.subscriptions.length, 3);

    // Remote subscriptions on fake Twitch
    assert.equal(env.fake.subscriptions.length, 3);
    const byType = new Map(env.fake.subscriptions.map((s) => [s.type, s]));
    assert.deepEqual(byType.get('channel.chat.message')!.condition, { broadcaster_user_id: '1001', user_id: '1001' });
    assert.deepEqual(byType.get('stream.online')!.condition, { broadcaster_user_id: '1001' });
    assert.deepEqual(byType.get('stream.offline')!.condition, { broadcaster_user_id: '1001' });
    for (const sub of env.fake.subscriptions) {
      assert.equal(sub.status, 'webhook_callback_verification_pending');
      assert.equal(sub.transport.method, 'webhook');
      assert.equal(sub.transport.callback, 'http://localhost:3000/api/webhooks/twitch/eventsub');
      assert.equal(sub.transport.secret, TEST_WEBHOOK_SECRET);
    }

    let settings = await getSettings(env, session);
    assert.equal(settings.connection.chatReady, false);
    assert.ok(settings.connection.issues.some((i: string) => /EventSub/.test(i)));

    const subs = await verifySubscriptions(env, session);
    assert.equal(subs.length, 3);
    assert.ok(subs.every((s: any) => s.status === 'enabled' && s.revokedReason === null));

    settings = await getSettings(env, session);
    assert.equal(settings.connection.chatReady, true);
    assert.equal(settings.connection.ready, true);
    assert.equal(settings.connection.api.healthy, true);
    assert.deepEqual(settings.connection.issues, []);

    // Manual connection check reports all checks green
    const check = await callApi(env.app, session, 'POST', '/api/twitch/check');
    assert.equal(check.statusCode, 200, check.body);
    const checkBody = check.json();
    assert.equal(checkBody.connection.ready, true);
    assert.ok(checkBody.checks.length >= 3);
    assert.ok(checkBody.checks.every((c: any) => c.ok), JSON.stringify(checkBody.checks));

    // Full Twitch disconnect removes subscriptions, revokes token and disables automation
    await callApi(env.app, session, 'POST', '/api/automation/master', { enabled: true });
    const full = await callApi(env.app, session, 'POST', '/api/account/disconnect-twitch');
    assert.equal(full.statusCode, 200, full.body);
    const fullBody = full.json();
    assert.equal(fullBody.connection.channel.connected, false);
    assert.equal(fullBody.connection.token.status, 'missing');
    assert.equal(fullBody.connection.ready, false);
    assert.equal(fullBody.settings.masterEnabled, false);
    assert.equal(env.fake.subscriptions.length, 0);
    assert.equal(env.fake.revokedTokens.length, 1);

    // Channel login validation errors are explicit
    const missing = await callApi(env.app, session, 'POST', '/api/twitch/connect', { login: 'nobody_here' });
    assert.equal(missing.statusCode, 404);
    assert.equal(missing.json().error, 'channel_not_found');
    const bad = await callApi(env.app, session, 'POST', '/api/twitch/connect', { login: 'bad login!' });
    assert.equal(bad.statusCode, 400);
    assert.equal(bad.json().error, 'bad_login');
  } finally {
    await env.close();
  }
});

test('EventSub webhook: HMAC verification, replay window, challenge echo and dedupe by message id', async () => {
  const env = await createTestEnv();
  try {
    const session = await loginAs(env, 'alice');
    await connectChannel(env, session, 'alice', false);
    const settings = await getSettings(env, session);
    const sub = settings.connection.subscriptions.find((s: any) => s.type === 'channel.chat.message');
    const challengePayload = {
      challenge: 'plain-challenge-token',
      subscription: { id: sub.subscriptionId, type: 'channel.chat.message', version: '1', status: 'webhook_callback_verification_pending', condition: {} },
    };

    // Missing headers
    const missing = await env.app.inject({ method: 'POST', url: '/api/webhooks/twitch/eventsub', payload: challengePayload });
    assert.equal(missing.statusCode, 403);

    // Wrong signature
    const badSig = await sendEventSub(env.app, {
      type: 'webhook_callback_verification',
      payload: challengePayload,
      signature: 'sha256=deadbeef',
    });
    assert.equal(badSig.statusCode, 403);
    assert.equal(badSig.body, 'invalid signature');

    // Stale timestamp (11 minutes old) with a valid HMAC
    const staleTs = new Date(Date.now() - 11 * 60_000).toISOString();
    const stale = await sendEventSub(env.app, {
      type: 'webhook_callback_verification',
      payload: challengePayload,
      timestamp: staleTs,
    });
    assert.equal(stale.statusCode, 403);
    assert.equal(stale.body, 'stale timestamp');

    // Tampered body invalidates the signature
    const raw = JSON.stringify(challengePayload);
    const fixedTs = new Date().toISOString();
    const sigForOriginal = signEventSub(TEST_WEBHOOK_SECRET, 'fixed-msg', fixedTs, raw);
    const tampered = await env.app.inject({
      method: 'POST',
      url: '/api/webhooks/twitch/eventsub',
      headers: {
        'content-type': 'application/json',
        'twitch-eventsub-message-id': 'fixed-msg',
        'twitch-eventsub-message-timestamp': fixedTs,
        'twitch-eventsub-message-signature': sigForOriginal,
        'twitch-eventsub-message-type': 'webhook_callback_verification',
      },
      payload: JSON.stringify({ ...challengePayload, challenge: 'tampered' }),
    });
    assert.equal(tampered.statusCode, 403);

    // Valid challenge verification echoes the challenge and marks the subscription enabled
    const verify = await sendEventSub(env.app, {
      type: 'webhook_callback_verification',
      payload: challengePayload,
      messageId: 'verify-chat-sub',
    });
    assert.equal(verify.statusCode, 200);
    assert.equal(verify.body, 'plain-challenge-token');
    const after = await getSettings(env, session);
    assert.equal(after.connection.subscriptions.find((s: any) => s.type === 'channel.chat.message').status, 'enabled');

    // Notifications are stored once per Twitch message id
    const note = {
      subscription: { id: sub.subscriptionId, type: 'channel.chat.message', version: '1', status: 'enabled', condition: {} },
      event: {
        broadcaster_user_id: '1001',
        chatter_user_id: '1002',
        chatter_user_login: 'bob',
        message_id: 'chat-dedupe-1',
        message: { text: 'hi' },
        message_type: 'text',
      },
    };
    const first = await sendEventSub(env.app, { type: 'notification', payload: note, messageId: 'wh-dedupe-1' });
    assert.equal(first.statusCode, 204);
    const second = await sendEventSub(env.app, { type: 'notification', payload: note, messageId: 'wh-dedupe-1' });
    assert.equal(second.statusCode, 204);
    const count = env.ctx.db.get<{ c: number }>('SELECT COUNT(*) AS c FROM eventsub_inbox WHERE message_id = ?', 'wh-dedupe-1')?.c;
    assert.equal(count, 1);

    // Unknown EventSub message type is acknowledged with 204 and not stored
    const rawUnknown = JSON.stringify(note);
    const unknownTs = new Date().toISOString();
    const unknown = await env.app.inject({
      method: 'POST',
      url: '/api/webhooks/twitch/eventsub',
      headers: {
        'content-type': 'application/json',
        'twitch-eventsub-message-id': 'wh-unknown-type',
        'twitch-eventsub-message-timestamp': unknownTs,
        'twitch-eventsub-message-signature': signEventSub(TEST_WEBHOOK_SECRET, 'wh-unknown-type', unknownTs, rawUnknown),
        'twitch-eventsub-message-type': 'some_future_type',
      },
      payload: rawUnknown,
    });
    assert.equal(unknown.statusCode, 204);
    assert.equal(env.ctx.db.get<{ c: number }>("SELECT COUNT(*) AS c FROM eventsub_inbox WHERE message_id = 'wh-unknown-type'")?.c, 0);
  } finally {
    await env.close();
  }
});

test('revoked subscription is recorded and re-created on reconcile', async () => {
  const env = await createTestEnv();
  try {
    const session = await loginAs(env, 'alice');
    await connectChannel(env, session);
    const before = await getSettings(env, session);
    assert.equal(before.connection.ready, true);
    const chatSub = before.connection.subscriptions.find((s: any) => s.type === 'channel.chat.message');

    // Simulate Twitch dropping the remote chat subscription and sending a revocation webhook
    env.fake.removeSubscription(chatSub.subscriptionId);
    const revoke = await sendEventSub(env.app, {
      type: 'revocation',
      messageId: 'revoke-chat-1',
      payload: {
        subscription: {
          id: chatSub.subscriptionId,
          type: 'channel.chat.message',
          version: '1',
          status: 'authorization_revoked',
          condition: { broadcaster_user_id: '1001', user_id: '1001' },
        },
      },
    });
    assert.equal(revoke.statusCode, 204);

    const afterRevoke = await getSettings(env, session);
    const revoked = afterRevoke.connection.subscriptions.find((s: any) => s.type === 'channel.chat.message');
    assert.equal(revoked.status, 'revoked');
    assert.ok(revoked.revokedReason);
    assert.equal(afterRevoke.connection.chatReady, false);
    assert.equal(afterRevoke.connection.ready, false);
    assert.ok(afterRevoke.connection.issues.some((i: string) => /отозвана/.test(i)));
    const log = env.ctx.db.get<{ event_type: string; result: string }>(
      "SELECT event_type, result FROM activity_log WHERE account_id = ? AND event_type = 'subscription_revoked'",
      session.accountId,
    );
    assert.equal(log?.event_type, 'subscription_revoked');
    assert.equal(log?.result, 'error');

    // Reconcile creates a replacement subscription
    const reconcile = await callApi(env.app, session, 'POST', '/api/twitch/reconcile');
    assert.equal(reconcile.statusCode, 200, reconcile.body);
    const afterReconcile = await getSettings(env, session);
    const recreated = afterReconcile.connection.subscriptions.find((s: any) => s.type === 'channel.chat.message');
    assert.notEqual(recreated.subscriptionId, chatSub.subscriptionId);
    assert.notEqual(recreated.status, 'revoked');
    assert.equal(env.fake.subscriptions.length, 3);

    await verifySubscriptions(env, session);
    const finalSettings = await getSettings(env, session);
    assert.equal(finalSettings.connection.ready, true);
  } finally {
    await env.close();
  }
});
