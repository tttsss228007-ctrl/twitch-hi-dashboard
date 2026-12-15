import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  FakeTwitch,
  callApi,
  connectChannel,
  createGreetingTarget,
  createTestEnv,
  enableAutoReply,
  getSettings,
  loginAs,
  openTestEnv,
  sendChatEvent,
  sendStreamEvent,
  setGreetingSettings,
  sleep,
  tick,
  verifySubscriptions,
  type TestSession,
} from './helpers';

test('tenant isolation: accounts only see and act on their own channel, data, runs and sessions', async () => {
  const env = await createTestEnv();
  try {
    const alice = await loginAs(env, 'alice');
    const bob = await loginAs(env, 'bob');
    assert.notEqual(alice.accountId, bob.accountId);

    await connectChannel(env, alice, 'alice');
    await connectChannel(env, bob, 'bob');
    await enableAutoReply(env, alice, { replyText: 'hi alice' });
    await enableAutoReply(env, bob, { replyText: 'hi bob' });

    // Alice's channel event -> only Alice replies from her account
    await sendChatEvent(env, {
      accountId: alice.accountId,
      channelId: '1001',
      chatter: { id: '1003', login: 'charlie' },
      text: 'hi',
      messageId: 'iso-a-1',
    });
    await tick(env);
    assert.equal(env.fake.sentMessages.length, 1);
    assert.deepEqual(env.fake.sentMessages[0], {
      broadcaster_id: '1001',
      sender_id: '1001',
      message: 'hi alice',
      reply_parent_message_id: 'iso-a-1',
    });

    // Bob's channel event -> only Bob replies from his account
    await sendChatEvent(env, {
      accountId: bob.accountId,
      channelId: '1002',
      chatter: { id: '1004', login: 'dave' },
      text: 'hi',
      messageId: 'iso-b-1',
    });
    await tick(env);
    assert.equal(env.fake.sentMessages.length, 2);
    assert.deepEqual(env.fake.sentMessages[1], {
      broadcaster_id: '1002',
      sender_id: '1002',
      message: 'hi bob',
      reply_parent_message_id: 'iso-b-1',
    });

    // A webhook signed with Bob's subscription id cannot target Alice's channel
    await sendChatEvent(env, {
      accountId: bob.accountId,
      channelId: '1001',
      chatter: { id: '1003', login: 'charlie' },
      text: 'hi',
      messageId: 'iso-spoof-1',
    });
    await tick(env);
    assert.equal(env.fake.sentMessages.length, 2);

    // Unknown subscription ids are ignored without errors
    const { sendEventSub } = await import('./helpers');
    const unknownSub = await sendEventSub(env.app, {
      type: 'notification',
      payload: {
        subscription: { id: 'sub-does-not-exist', type: 'channel.chat.message', version: '1', status: 'enabled', condition: {} },
        event: { broadcaster_user_id: '1001', chatter_user_id: '1003', chatter_user_login: 'charlie', message_id: 'x', message: { text: 'hi' }, message_type: 'text' },
      },
    });
    assert.equal(unknownSub.statusCode, 204);
    await tick(env);
    assert.equal(env.fake.sentMessages.length, 2);

    // History is strictly per-account
    const aliceHistory = (await callApi(env.app, alice, 'GET', '/api/history?user=charlie')).json();
    const bobCharlie = (await callApi(env.app, bob, 'GET', '/api/history?user=charlie')).json();
    const bobHistory = (await callApi(env.app, bob, 'GET', '/api/history?user=dave')).json();
    assert.ok(aliceHistory.rows.some((r: any) => r.eventType === 'auto_reply' && r.result === 'sent'));
    assert.equal(bobCharlie.total, 0);
    assert.ok(bobHistory.rows.some((r: any) => r.eventType === 'auto_reply' && r.message === 'hi bob'));
    assert.ok(bobHistory.rows.every((r: any) => r.message !== 'hi alice'));

    // Export endpoints only contain the caller's data
    const exportRes = await callApi(env.app, bob, 'GET', '/api/history/export?format=json');
    assert.equal(exportRes.statusCode, 200);
    assert.ok(!exportRes.body.includes('hi alice'), 'bob export must not contain alice messages');
    assert.ok(exportRes.body.includes('hi bob'));

    // Greeting settings, targets and runs are per-account
    await setGreetingSettings(env, alice, { enabled: true, defaultMessage: 'Привет, {name}!', defaultDelaySeconds: 0 });
    await createGreetingTarget(env, alice, { login: 'dave', message: 'Привет от Алисы, {name}' });
    const aliceGreeting = (await callApi(env.app, alice, 'GET', '/api/greeting')).json();
    assert.equal(aliceGreeting.targets.length, 1);
    const bobGreeting = (await callApi(env.app, bob, 'GET', '/api/greeting')).json();
    assert.equal(bobGreeting.targets.length, 0);
    assert.equal(bobGreeting.settings.enabled, false);
    assert.equal(bobGreeting.runs.length, 0);

    const aliceRunRes = await callApi(env.app, alice, 'POST', '/api/greeting/test-run', { mode: 'dry_run', scope: 'all' });
    assert.equal(aliceRunRes.statusCode, 200, aliceRunRes.body);
    const aliceRunId = aliceRunRes.json().run.id;
    const bobRuns = (await callApi(env.app, bob, 'GET', '/api/greeting')).json().runs;
    assert.ok(!bobRuns.some((r: any) => r.id === aliceRunId));
    assert.equal((await callApi(env.app, bob, 'GET', `/api/greeting/runs/${aliceRunId}`)).statusCode, 404);
    assert.equal((await callApi(env.app, bob, 'POST', `/api/greeting/runs/${aliceRunId}/cancel`)).statusCode, 404);
    assert.equal((await callApi(env.app, bob, 'GET', '/api/greeting/runs/not-a-real-run')).statusCode, 404);

    // Bob cannot touch Alice's sessions or profiles
    const aliceSettings = await getSettings(env, alice);
    const aliceSession = aliceSettings.sessions[0];
    assert.ok(aliceSession);
    const revokeOther = await callApi(env.app, bob, 'DELETE', `/api/settings/sessions/${aliceSession.id}`);
    assert.equal(revokeOther.statusCode, 404);
    const aliceProfileId = aliceSettings.profiles[0].id;
    assert.equal((await callApi(env.app, bob, 'POST', `/api/profiles/${aliceProfileId}/activate`)).statusCode, 404);
    assert.equal((await callApi(env.app, bob, 'DELETE', `/api/profiles/${aliceProfileId}`)).statusCode, 404);
    assert.equal((await callApi(env.app, bob, 'POST', `/api/profiles/${aliceProfileId}/duplicate`, { name: 'stolen' })).statusCode, 404);

    // Bob's greeting target created for his own channel works independently
    await setGreetingSettings(env, bob, { enabled: true, defaultMessage: 'Хай, {name}', defaultDelaySeconds: 0 });
    await createGreetingTarget(env, bob, { login: 'charlie' });
    await sendStreamEvent(env, { accountId: bob.accountId, channelId: '1002', kind: 'online', streamId: 'stream-bob-1' });
    for (let i = 0; i < 6; i++) {
      await tick(env);
      await sleep(5);
    }
    const bobAfter = (await callApi(env.app, bob, 'GET', '/api/greeting')).json();
    assert.equal(bobAfter.runs.length, 1);
    assert.equal(bobAfter.runs[0].status, 'completed');
    assert.equal(bobAfter.runs[0].counts.sent, 1);
    const last = env.fake.sentMessages[env.fake.sentMessages.length - 1];
    assert.deepEqual(last, {
      broadcaster_id: '1002',
      sender_id: '1002',
      message: 'Хай, Charlie',
      reply_parent_message_id: null,
    });
    // Alice's greeting run count did not change
    assert.equal((await callApi(env.app, alice, 'GET', '/api/greeting')).json().runs.length, 1);
  } finally {
    await env.close();
  }
});

test('persistence: data survives restart, stuck sending becomes unknown_result and auto_resume=false keeps automation off', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'thd-persist-'));
  const fake1 = await FakeTwitch.start();
  const env1 = await openTestEnv({ dir, fake: fake1 });
  let session: TestSession;
  let profileId: string;
  let historyBefore = 0;
  let stuckId = '';
  try {
    session = await loginAs(env1, 'alice');
    await connectChannel(env1, session);
    await enableAutoReply(env1, session, { replyText: 'hi', greetings: ['hi', 'hello'] });
    const settings = await getSettings(env1, session);
    profileId = settings.profiles[0].id;

    const patch = await callApi(env1.app, session, 'PATCH', '/api/settings', { autoResume: false });
    assert.equal(patch.statusCode, 200, patch.body);
    assert.equal(patch.json().settings.autoResume, false);
    assert.equal(patch.json().settings.masterEnabled, true);

    // One normal reply before the crash, to prove history and counters persist
    await sendChatEvent(env1, {
      accountId: session.accountId,
      channelId: '1001',
      chatter: { id: '1002', login: 'bob' },
      text: 'hi',
      messageId: 'persist-1',
    });
    await tick(env1);
    assert.equal(fake1.sentMessages.length, 1);
    historyBefore = (await callApi(env1.app, session, 'GET', '/api/history?pageSize=100')).json().total;
    assert.ok(historyBefore > 0);

    // Simulate a crash in the middle of an outbox send
    const now = new Date().toISOString();
    stuckId = randomUUID();
    env1.ctx.db.run(
      `INSERT INTO outbox_messages (id, account_id, profile_id, kind, mode, idempotency_key, channel_id, recipient_user_id, recipient_login, reply_parent_message_id, message, not_before, status, attempts, created_at, updated_at)
       VALUES (?, ?, ?, 'auto_reply', 'live', ?, '1001', '1003', 'charlie', NULL, 'hi', ?, 'sending', 1, ?, ?)`,
      stuckId,
      session.accountId,
      profileId,
      `test:stuck:${stuckId}`,
      now,
      now,
      now,
    );
  } finally {
    await env1.close(); // closes server, DB and fake1, keeps the data directory
  }

  const fake2 = await FakeTwitch.start();
  const env2 = await openTestEnv({ dir, fake: fake2 });
  try {
    // Session cookie and CSRF survive a restart (stored in SQLite)
    const me = await env2.app.inject({ method: 'GET', url: '/api/me', cookies: { thd_session: session.cookieValue } });
    assert.equal(me.statusCode, 200, me.body);
    assert.equal(me.json().account.login, 'alice');
    assert.equal(me.json().csrfToken, session.csrf);

    // Before startup recovery the persisted state is untouched
    const before = await getSettings(env2, session);
    assert.equal(before.settings.masterEnabled, true);
    assert.equal(before.settings.autoResume, false);
    assert.equal(before.account.login, 'alice');

    // Startup recovery
    await env2.ctx.automation.onStartup();

    // 1. Stuck "sending" row becomes error/unknown_result and is never retried
    const stuck = env2.ctx.db.get<any>('SELECT * FROM outbox_messages WHERE id = ?', stuckId);
    assert.equal(stuck.status, 'error');
    assert.equal(stuck.drop_code, 'unknown_result');
    assert.equal(stuck.http_status, null);
    assert.equal(stuck.attempts, 1);
    assert.match(stuck.error, /перезапущен/);
    assert.match(stuck.error, /неизвестен/);
    assert.equal(fake2.chatAttempts, 0);

    // 2. auto_resume=false forces automation off after restart
    const after = await getSettings(env2, session);
    assert.equal(after.settings.masterEnabled, false);
    assert.equal(after.settings.autoResume, false);
    const disabledLog = env2.ctx.db.get<any>(
      "SELECT * FROM activity_log WHERE account_id = ? AND event_type = 'automation_disabled' ORDER BY occurred_at DESC LIMIT 1",
      session.accountId,
    );
    assert.ok(disabledLog);
    assert.match(disabledLog.message, /автовозобновление/);

    // 3. Reconcile against the (new) Twitch endpoint recreated subscriptions
    assert.equal(fake2.subscriptions.length, 3);
    const afterSubs = await getSettings(env2, session);
    assert.equal(afterSubs.connection.channel.connected, true);
    assert.equal(afterSubs.connection.channel.id, '1001');
    assert.equal(afterSubs.connection.subscriptions.length, 3);
    assert.ok(afterSubs.connection.subscriptions.every((s: any) => s.status !== 'missing'));

    // 4. Saved auto-reply settings persisted
    const ar = (await callApi(env2.app, session, 'GET', '/api/auto-reply')).json();
    assert.equal(ar.settings.enabled, true);
    assert.equal(ar.settings.replyText, 'hi');
    assert.deepEqual(ar.settings.greetings, ['hi', 'hello']);

    // 5. History persisted (plus new startup entries)
    const historyAfter = (await callApi(env2.app, session, 'GET', '/api/history?pageSize=100')).json();
    assert.ok(historyAfter.total > historyBefore, 'history must be preserved and extended by startup recovery');
    assert.ok(historyAfter.rows.some((r: any) => r.eventType === 'auth_login'));
    assert.ok(historyAfter.rows.some((r: any) => r.eventType === 'channel_connected'));

    // 6. After verification the connection becomes ready on the new endpoint
    await verifySubscriptions(env2, session);
    const readySettings = await getSettings(env2, session);
    assert.equal(readySettings.connection.ready, true);
    assert.equal(readySettings.connection.chatReady, true);

    // Sending still works after enabling automation again (backdate the pre-restart send past the duplicate guard)
    await callApi(env2.app, session, 'POST', '/api/automation/master', { enabled: true });
    env2.ctx.db.run(
      "UPDATE outbox_messages SET sent_at = ? WHERE account_id = ? AND status = 'sent'",
      new Date(Date.now() - 45_000).toISOString(),
      session.accountId,
    );
    await sendChatEvent(env2, {
      accountId: session.accountId,
      channelId: '1001',
      chatter: { id: '1004', login: 'dave' },
      text: 'hello',
      messageId: 'persist-2',
    });
    await tick(env2);
    assert.equal(fake2.sentMessages.length, 1);
    assert.equal(fake2.sentMessages[0].message, 'hi');
  } finally {
    await env2.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('persistence: auto_resume=true keeps automation enabled after restart', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'thd-resume-'));
  const fake = await FakeTwitch.start();
  const env1 = await openTestEnv({ dir, fake, closeFakeOnClose: false });
  const session = await loginAs(env1, 'alice');
  await connectChannel(env1, session);
  await enableAutoReply(env1, session, { replyText: 'hi' });
  const settings = await getSettings(env1, session);
  assert.equal(settings.settings.autoResume, true);
  assert.equal(settings.settings.masterEnabled, true);
  await env1.close();

  const env2 = await openTestEnv({ dir, fake, closeFakeOnClose: false });
  try {
    await env2.ctx.automation.onStartup();
    const after = await getSettings(env2, session);
    assert.equal(after.settings.masterEnabled, true);
    assert.equal(after.settings.autoResume, true);
    // chat subscription row was reconciled and stays present
    assert.equal(fake.subscriptions.length, 3);
  } finally {
    await env2.close();
    await fake.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
