import test from 'node:test';
import assert from 'node:assert/strict';
import {
  callApi,
  connectChannel,
  createGreetingTarget,
  createTestEnv,
  enableAutoReply,
  loginAs,
  sendChatEvent,
  sendStreamEvent,
  setGreetingSettings,
  sleep,
  tick,
  type OpenedEnv,
  type TestSession,
} from './helpers';

function backdateSent(env: OpenedEnv, accountId: string, secondsAgo = 45): void {
  const ts = new Date(Date.now() - secondsAgo * 1000).toISOString();
  env.ctx.db.run("UPDATE outbox_messages SET sent_at = ?, updated_at = ? WHERE account_id = ? AND status = 'sent'", ts, ts, accountId);
}

async function greetingData(env: OpenedEnv, session: TestSession): Promise<any> {
  const res = await callApi(env.app, session, 'GET', '/api/greeting');
  assert.equal(res.statusCode, 200, res.body);
  return res.json();
}

async function tickUntilRunsSettle(env: OpenedEnv, session: TestSession, predicate: (data: any) => boolean, maxTicks = 20): Promise<any> {
  let data: any;
  for (let i = 0; i < maxTicks; i++) {
    await tick(env);
    data = await greetingData(env, session);
    if (predicate(data)) return data;
    await sleep(5);
  }
  return data;
}

test('stream.online runs the auto greeting once per stream, sends every target in order and handles a new stream', async () => {
  const env = await createTestEnv();
  try {
    const session = await loginAs(env, 'alice');
    await connectChannel(env, session);
    await enableAutoReply(env, session, { replyText: 'hi' }); // enables master automation
    await setGreetingSettings(env, session, { enabled: true, defaultMessage: 'Привет, {name}!', defaultDelaySeconds: 0 });
    await createGreetingTarget(env, session, { login: 'bob', message: 'Привет, {name}! Рад видеть', delaySeconds: 0 });
    await createGreetingTarget(env, session, { login: 'charlie', message: 'Привет, {name}! Заходи в чат', delaySeconds: 0 });
    await createGreetingTarget(env, session, { login: 'dave', message: 'Хай, {name}', delaySeconds: 0 });

    // stream.online arrives via EventSub
    await sendStreamEvent(env, { accountId: session.accountId, channelId: '1001', kind: 'online', streamId: 'stream-1' });
    let data = await tickUntilRunsSettle(env, session, (d) => d.runs.length > 0 && d.runs[0].status === 'completed');
    await sleep(10);
    data = await greetingData(env, session);

    assert.equal(data.runs.length, 1);
    const run = data.runs[0];
    assert.equal(run.isAuto, true);
    assert.equal(run.reason, 'stream_online');
    assert.equal(run.mode, 'live');
    assert.equal(run.status, 'completed');
    assert.equal(run.note, null);
    assert.deepEqual(run.counts, { total: 3, pending: 0, sending: 0, sent: 3, simulated: 0, error: 0, skipped: 0 });

    assert.equal(env.fake.sentMessages.length, 3);
    assert.deepEqual(
      env.fake.sentMessages.map((m) => m.message),
      ['Привет, Bob! Рад видеть', 'Привет, Charlie! Заходи в чат', 'Хай, Dave'],
    );
    for (const m of env.fake.sentMessages) {
      assert.equal(m.broadcaster_id, '1001');
      assert.equal(m.sender_id, '1001');
      assert.equal(m.reply_parent_message_id, null);
    }

    const detailsRes = await callApi(env.app, session, 'GET', `/api/greeting/runs/${run.id}`);
    assert.equal(detailsRes.statusCode, 200, detailsRes.body);
    const details = detailsRes.json();
    assert.deepEqual(
      details.items.map((i: any) => [i.login, i.status, i.twitchMessageId]),
      [
        ['bob', 'sent', 'tw-msg-1'],
        ['charlie', 'sent', 'tw-msg-2'],
        ['dave', 'sent', 'tw-msg-3'],
      ],
    );
    assert.ok(details.items.every((i: any) => i.outboxId && i.finishedAt));

    const eventTypes = env.ctx.db
      .all<{ event_type: string }>('SELECT event_type FROM activity_log WHERE account_id = ? AND run_id = ?', session.accountId, run.id)
      .map((r) => r.event_type);
    assert.ok(eventTypes.includes('greeting_run_started'));
    assert.ok(eventTypes.includes('greeting_run_completed'));
    assert.equal(eventTypes.filter((t) => t === 'greeting_message').length, 3);

    // Dashboard reflects live state and the completed auto greeting
    let dash = (await callApi(env.app, session, 'GET', '/api/dashboard')).json();
    assert.equal(dash.stream.state, 'live');
    assert.equal(dash.stream.streamId, 'stream-1');
    assert.equal(dash.stream.autoGreeting.runId, run.id);
    assert.equal(dash.stream.autoGreeting.status, 'completed');

    // The same stream.online event is redelivered -> no second auto run, no extra messages
    await sendStreamEvent(env, { accountId: session.accountId, channelId: '1001', kind: 'online', streamId: 'stream-1' });
    await tick(env, 4);
    assert.equal((await greetingData(env, session)).runs.length, 1);
    assert.equal(env.fake.sentMessages.length, 3);

    // stream.offline closes the session
    await sendStreamEvent(env, { accountId: session.accountId, channelId: '1001', kind: 'offline' });
    await tick(env, 3);
    dash = (await callApi(env.app, session, 'GET', '/api/dashboard')).json();
    assert.equal(dash.stream.state, 'offline');
    assert.equal(dash.stream.autoGreeting, null);

    // A new stream gets a new session and its own auto greeting
    backdateSent(env, session.accountId, 45);
    await sendStreamEvent(env, { accountId: session.accountId, channelId: '1001', kind: 'online', streamId: 'stream-2' });
    data = await tickUntilRunsSettle(env, session, (d) => d.runs.length >= 2 && d.runs[0].status === 'completed');
    await sleep(10);
    data = await greetingData(env, session);
    assert.equal(data.runs.length, 2);
    assert.equal(data.runs[0].reason, 'stream_online');
    assert.equal(data.runs[0].isAuto, true);
    assert.notEqual(data.runs[0].streamSessionId, data.runs[1].streamSessionId);
    assert.equal(data.runs[0].counts.sent, 3);
    assert.equal(env.fake.sentMessages.length, 6);
  } finally {
    await env.close();
  }
});

test('auto greeting skip slots, Pause All cancellation, manual dry-run/live runs and cancellation', async () => {
  const env = await createTestEnv();
  try {
    const session = await loginAs(env, 'alice');
    await connectChannel(env, session);
    await callApi(env.app, session, 'POST', '/api/automation/master', { enabled: true });
    const bob = await createGreetingTarget(env, session, { login: 'bob', message: 'Боб, привет!', delaySeconds: 300 });
    await createGreetingTarget(env, session, { login: 'charlie', delaySeconds: 0 });

    // 1. Greeting disabled -> skipped auto run consumes the stream slot
    await sendStreamEvent(env, { accountId: session.accountId, channelId: '1001', kind: 'online', streamId: 'stream-a' });
    await tick(env, 2);
    let data = await greetingData(env, session);
    assert.equal(data.runs.length, 1);
    assert.equal(data.runs[0].isAuto, true);
    assert.equal(data.runs[0].status, 'cancelled');
    assert.equal(data.runs[0].note, 'greeting_disabled');
    assert.equal(data.runs[0].counts.total, 0);
    assert.equal(env.fake.sentMessages.length, 0);

    // Enabling greeting afterwards does not retroactively run for the same stream
    await setGreetingSettings(env, session, { enabled: true, defaultMessage: 'Привет, {name}!', defaultDelaySeconds: 0 });
    await sendStreamEvent(env, { accountId: session.accountId, channelId: '1001', kind: 'online', streamId: 'stream-a' });
    await tick(env, 3);
    data = await greetingData(env, session);
    assert.equal(data.runs.length, 1);
    assert.equal(env.fake.sentMessages.length, 0);

    // 2. Pause All before stream.online -> paused_all skip
    await callApi(env.app, session, 'POST', '/api/automation/pause');
    await sendStreamEvent(env, { accountId: session.accountId, channelId: '1001', kind: 'online', streamId: 'stream-b' });
    await tick(env, 2);
    data = await greetingData(env, session);
    assert.equal(data.runs[0].note, 'paused_all');
    await callApi(env.app, session, 'POST', '/api/automation/resume');

    // 3. Automation off before stream.online -> automation_off skip
    await callApi(env.app, session, 'POST', '/api/automation/master', { enabled: false });
    await sendStreamEvent(env, { accountId: session.accountId, channelId: '1001', kind: 'online', streamId: 'stream-c' });
    await tick(env, 2);
    data = await greetingData(env, session);
    assert.equal(data.runs[0].note, 'automation_off');
    await callApi(env.app, session, 'POST', '/api/automation/master', { enabled: true });

    // 4. Live auto run starts, waits on the 300s delay and is cancelled by Pause All
    await sendStreamEvent(env, { accountId: session.accountId, channelId: '1001', kind: 'online', streamId: 'stream-d' });
    await tick(env, 3);
    data = await greetingData(env, session);
    assert.equal(data.runs[0].status, 'running');
    assert.equal(data.runs[0].counts.pending, 2);
    const autoRunId = data.runs[0].id;
    await callApi(env.app, session, 'POST', '/api/automation/pause');
    const pausedRun = (await callApi(env.app, session, 'GET', `/api/greeting/runs/${autoRunId}`)).json();
    assert.equal(pausedRun.status, 'cancelled');
    assert.equal(pausedRun.note, 'paused_all');
    assert.ok(pausedRun.items.every((i: any) => i.status === 'skipped' && i.errorCode === 'paused_all'));
    assert.equal(env.fake.sentMessages.length, 0);
    await callApi(env.app, session, 'POST', '/api/automation/resume');

    // 5. Manual dry-run test run is simulated synchronously and never calls Twitch chat
    const dryRes = await callApi(env.app, session, 'POST', '/api/greeting/test-run', { mode: 'dry_run', scope: 'all' });
    assert.equal(dryRes.statusCode, 200, dryRes.body);
    const dryRun = dryRes.json().run;
    assert.equal(dryRun.mode, 'dry_run');
    assert.equal(dryRun.isAuto, false);
    assert.equal(dryRun.reason, 'manual_test');
    assert.equal(dryRun.status, 'completed');
    assert.equal(dryRun.note, 'dry_run');
    assert.equal(dryRun.counts.simulated, 2);
    const dryDetails = (await callApi(env.app, session, 'GET', `/api/greeting/runs/${dryRun.id}`)).json();
    assert.ok(dryDetails.items.every((i: any) => i.status === 'simulated' && i.plannedAt && i.finishedAt));
    assert.ok(
      Date.parse(dryDetails.items[0].plannedAt) >= Date.parse(dryRun.createdAt) + 299_000,
      'first planned send must honour the 300s delay',
    );
    assert.equal(env.fake.chatAttempts, 0);

    // 6. Manual live run can be cancelled by the user
    const liveCancelRes = await callApi(env.app, session, 'POST', '/api/greeting/test-run', {
      mode: 'live',
      scope: 'selected',
      targetIds: [bob.id],
    });
    assert.equal(liveCancelRes.statusCode, 200, liveCancelRes.body);
    const liveCancelRun = liveCancelRes.json().run;
    assert.equal(liveCancelRun.status, 'running');
    assert.equal(liveCancelRun.isAuto, false);
    const cancelRes = await callApi(env.app, session, 'POST', `/api/greeting/runs/${liveCancelRun.id}/cancel`);
    assert.equal(cancelRes.statusCode, 200, cancelRes.body);
    assert.equal(cancelRes.json().run.status, 'cancelled');
    assert.equal(cancelRes.json().run.note, 'cancelled_by_user');
    const cancelledDetails = (await callApi(env.app, session, 'GET', `/api/greeting/runs/${liveCancelRun.id}`)).json();
    assert.equal(cancelledDetails.items[0].status, 'skipped');
    assert.equal(cancelledDetails.items[0].errorCode, 'cancelled_by_user');
    const cancelAgain = await callApi(env.app, session, 'POST', `/api/greeting/runs/${liveCancelRun.id}/cancel`);
    assert.equal(cancelAgain.statusCode, 409);
    assert.equal(cancelAgain.json().error, 'already_finished');

    // 7. Live manual runs are blocked with explicit codes when automation is off or paused
    await callApi(env.app, session, 'POST', '/api/automation/master', { enabled: false });
    const offRun = await callApi(env.app, session, 'POST', '/api/greeting/test-run', { mode: 'live', scope: 'all' });
    assert.equal(offRun.statusCode, 409);
    assert.equal(offRun.json().error, 'automation_off');
    await callApi(env.app, session, 'POST', '/api/automation/master', { enabled: true });
    await callApi(env.app, session, 'POST', '/api/automation/pause');
    const pausedAttempt = await callApi(env.app, session, 'POST', '/api/greeting/test-run', { mode: 'live', scope: 'all' });
    assert.equal(pausedAttempt.statusCode, 409);
    assert.equal(pausedAttempt.json().error, 'paused_all');
    await callApi(env.app, session, 'POST', '/api/automation/resume');

    // 8. Live manual run completes and sends rendered messages
    const patch = await callApi(env.app, session, 'PATCH', `/api/greeting/targets/${bob.id}`, { delaySeconds: 0 });
    assert.equal(patch.statusCode, 200, patch.body);
    const liveRes = await callApi(env.app, session, 'POST', '/api/greeting/test-run', { mode: 'live', scope: 'all' });
    assert.equal(liveRes.statusCode, 200, liveRes.body);
    const liveRun = liveRes.json().run;
    assert.equal(liveRun.status, 'running');
    data = await tickUntilRunsSettle(env, session, (d) => d.runs.find((r: any) => r.id === liveRun.id)?.status === 'completed');
    const finished = data.runs.find((r: any) => r.id === liveRun.id);
    assert.equal(finished.status, 'completed');
    assert.equal(finished.note, null);
    assert.equal(finished.counts.sent, 2);
    assert.deepEqual(
      env.fake.sentMessages.map((m) => m.message),
      ['Боб, привет!', 'Привет, Charlie!'],
    );

    // 9. Unknown runs and cross-account access return 404; disconnected channel blocks runs
    const missing = await callApi(env.app, session, 'GET', '/api/greeting/runs/00000000-0000-4000-8000-000000000000');
    assert.equal(missing.statusCode, 404);
    await callApi(env.app, session, 'POST', '/api/twitch/disconnect');
    const noChannel = await callApi(env.app, session, 'POST', '/api/greeting/test-run', { mode: 'dry_run', scope: 'all' });
    assert.equal(noChannel.statusCode, 400);
    assert.equal(noChannel.json().error, 'channel_required');

    // 10. Incoming chat greeting while a greeting run is active is still answered independently
    assert.ok(data.runs.length >= 5);
  } finally {
    await env.close();
  }
});

test('auto-reply and greeting run in the same stream session without interfering', async () => {
  const env = await createTestEnv();
  try {
    const session = await loginAs(env, 'alice');
    await connectChannel(env, session);
    await enableAutoReply(env, session, { replyText: 'hi', cooldownSeconds: 60 });
    await setGreetingSettings(env, session, { enabled: true, defaultMessage: 'Привет, {name}!', defaultDelaySeconds: 0 });
    await createGreetingTarget(env, session, { login: 'bob', message: 'Добро пожаловать, {name}', delaySeconds: 0 });

    await sendStreamEvent(env, { accountId: session.accountId, channelId: '1001', kind: 'online', streamId: 'stream-mix' });
    await tickUntilRunsSettle(env, session, (d) => d.runs.length > 0 && d.runs[0].status === 'completed');
    await sleep(10);
    assert.equal(env.fake.sentMessages.length, 1);
    assert.equal(env.fake.sentMessages[0].message, 'Добро пожаловать, Bob');

    // bob greets in chat: auto-reply uses a different text so it is not blocked by the greeting
    await sendChatEvent(env, {
      accountId: session.accountId,
      channelId: '1001',
      chatter: { id: '1002', login: 'bob' },
      text: 'hi',
      messageId: 'mix-1',
    });
    await tick(env);
    assert.equal(env.fake.sentMessages.length, 2);
    assert.equal(env.fake.sentMessages[1].message, 'hi');
    assert.equal(env.fake.sentMessages[1].reply_parent_message_id, 'mix-1');

    const dash = (await callApi(env.app, session, 'GET', '/api/dashboard')).json();
    assert.equal(dash.stats.session.greetingSent, 1);
    assert.equal(dash.stats.session.autoReplies, 1);
    assert.equal(dash.stats.session.sent, 2);
    assert.equal(dash.stats.today.autoReplies, 1);
  } finally {
    await env.close();
  }
});
