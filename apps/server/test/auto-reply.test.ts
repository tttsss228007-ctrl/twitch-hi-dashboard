import test from 'node:test';
import assert from 'node:assert/strict';
import {
  callApi,
  connectChannel,
  createTestEnv,
  enableAutoReply,
  getSettings,
  loginAs,
  sendChatEvent,
  tick,
  type OpenedEnv,
} from './helpers';

function outbox(env: OpenedEnv, accountId: string): any[] {
  return env.ctx.db.all<any>('SELECT * FROM outbox_messages WHERE account_id = ? ORDER BY created_at ASC, rowid ASC', accountId);
}

function backdateSent(env: OpenedEnv, accountId: string, secondsAgo = 45): void {
  const ts = new Date(Date.now() - secondsAgo * 1000).toISOString();
  env.ctx.db.run("UPDATE outbox_messages SET sent_at = ?, updated_at = ? WHERE account_id = ? AND status = 'sent'", ts, ts, accountId);
}

async function setupEnv() {
  const env = await createTestEnv();
  const session = await loginAs(env, 'alice');
  await connectChannel(env, session);
  return { env, session };
}

test('auto-reply: sends hi to a greeting, dedupes the chat message, respects cooldown and guards duplicate text', async () => {
  const { env, session } = await setupEnv();
  try {
    await enableAutoReply(env, session, { replyText: 'hi', cooldownSeconds: 60, replyToParent: true });
    const channelId = '1001';

    // 1. Greeting from bob -> reply sent as a Twitch chat message
    await sendChatEvent(env, { accountId: session.accountId, channelId, chatter: { id: '1002', login: 'bob' }, text: 'Hi!', messageId: 'chat-1' });
    await tick(env);
    assert.equal(env.fake.sentMessages.length, 1);
    assert.deepEqual(env.fake.sentMessages[0], {
      broadcaster_id: '1001',
      sender_id: '1001',
      message: 'hi',
      reply_parent_message_id: 'chat-1',
    });
    let rows = outbox(env, session.accountId);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].status, 'sent');
    assert.equal(rows[0].mode, 'live');
    assert.equal(rows[0].kind, 'auto_reply');
    assert.equal(rows[0].twitch_message_id, 'tw-msg-1');
    assert.equal(rows[0].recipient_login, 'bob');
    assert.ok(rows[0].sent_at);
    const log = env.ctx.db.get<any>(
      "SELECT * FROM activity_log WHERE account_id = ? AND event_type = 'auto_reply' AND outbox_id = ?",
      session.accountId,
      rows[0].id,
    );
    assert.equal(log.result, 'sent');
    assert.equal(log.user_login, 'bob');
    assert.equal(log.message, 'hi');
    assert.equal(JSON.parse(log.details).triggerTerm, 'hi');
    assert.equal(JSON.parse(log.details).triggerText, 'Hi!');

    // 2. Same Twitch chat message delivered again under a new webhook id -> idempotent
    await sendChatEvent(env, { accountId: session.accountId, channelId, chatter: { id: '1002', login: 'bob' }, text: 'Hi!', messageId: 'chat-1' });
    await tick(env);
    assert.equal(outbox(env, session.accountId).length, 1);
    assert.equal(env.fake.sentMessages.length, 1);

    // 3. Same chatter inside the cooldown window -> ignored
    await sendChatEvent(env, { accountId: session.accountId, channelId, chatter: { id: '1002', login: 'bob' }, text: 'hello', messageId: 'chat-2' });
    await tick(env);
    assert.equal(outbox(env, session.accountId).length, 1);
    assert.equal(env.fake.sentMessages.length, 1);

    // 4. Non-greeting, own message, user_intro and stale events are not answered
    await sendChatEvent(env, { accountId: session.accountId, channelId, chatter: { id: '1003', login: 'charlie' }, text: 'this is not a greeting', messageId: 'chat-3' });
    await sendChatEvent(env, { accountId: session.accountId, channelId, chatter: { id: '1001', login: 'alice' }, text: 'hi', messageId: 'chat-self' });
    await sendChatEvent(env, { accountId: session.accountId, channelId, chatter: { id: '1003', login: 'charlie' }, text: 'hi', messageId: 'chat-intro', messageType: 'user_intro' });
    const staleTs = new Date(Date.now() - 90_000).toISOString();
    await sendChatEvent(env, { accountId: session.accountId, channelId, chatter: { id: '1003', login: 'charlie' }, text: 'hi', messageId: 'chat-stale', timestamp: staleTs });
    await tick(env);
    assert.equal(outbox(env, session.accountId).length, 1);
    assert.equal(env.fake.sentMessages.length, 1);

    // 5. Another chatter greets: outbox row is created but identical text "hi" is blocked for 31s
    await sendChatEvent(env, { accountId: session.accountId, channelId, chatter: { id: '1003', login: 'charlie' }, text: 'hey there', messageId: 'chat-4' });
    await tick(env);
    rows = outbox(env, session.accountId);
    assert.equal(rows.length, 2);
    assert.equal(rows[1].status, 'pending');
    assert.equal(rows[1].message, 'hi');
    assert.equal(rows[1].recipient_login, 'charlie');
    assert.equal(env.fake.sentMessages.length, 1);
    const pendingLog = env.ctx.db.get<any>('SELECT * FROM activity_log WHERE outbox_id = ?', rows[1].id);
    assert.equal(pendingLog.result, 'queued');

    // 6. After the duplicate-text window passes, the pending reply is sent without a new event
    backdateSent(env, session.accountId, 40);
    await tick(env);
    rows = outbox(env, session.accountId);
    assert.equal(rows[1].status, 'sent');
    assert.equal(env.fake.sentMessages.length, 2);
    assert.deepEqual(env.fake.sentMessages[1], {
      broadcaster_id: '1001',
      sender_id: '1001',
      message: 'hi',
      reply_parent_message_id: 'chat-4',
    });
  } finally {
    await env.close();
  }
});

test('auto-reply: audience lists, black list precedence, case sensitivity and enabled switch', async () => {
  const { env, session } = await setupEnv();
  try {
    await enableAutoReply(env, session, {
      replyText: 'hi',
      audienceMode: 'selected',
      whiteList: ['bob', 'dave'],
      blackList: ['dave'],
    });
    const channelId = '1001';
    const say = (chatter: { id: string; login: string }, text: string, messageId: string) =>
      sendChatEvent(env, { accountId: session.accountId, channelId, chatter, text, messageId });

    // charlie is not on the white list
    await say({ id: '1003', login: 'charlie' }, 'hi', 'a-1');
    // dave is on both lists: black list wins
    await say({ id: '1004', login: 'dave' }, 'hi', 'a-2');
    await tick(env);
    assert.equal(env.fake.sentMessages.length, 0);
    assert.equal(outbox(env, session.accountId).length, 0);

    // bob is on the white list and not black-listed
    await say({ id: '1002', login: 'bob' }, 'hi', 'a-3');
    await tick(env);
    assert.equal(env.fake.sentMessages.length, 1);
    assert.equal(env.fake.sentMessages[0].reply_parent_message_id, 'a-3');

    // Switch to case-sensitive whole-message matching with a different reply text
    const put = await callApi(env.app, session, 'PUT', '/api/auto-reply', {
      enabled: true,
      greetings: ['Hi'],
      replyText: 'hi there',
      audienceMode: 'all',
      sensitivity: 'whole_message',
      caseSensitive: true,
      cooldownSeconds: 60,
      replyToParent: true,
      whiteList: [],
      blackList: [],
    });
    assert.equal(put.statusCode, 200, put.body);

    // lowercase "hi" no longer matches, extra words no longer match
    await say({ id: '1005', login: 'erin' }, 'hi', 'a-4');
    await say({ id: '1005', login: 'erin' }, 'Hi friend', 'a-5');
    await tick(env);
    assert.equal(env.fake.sentMessages.length, 1);

    await say({ id: '1005', login: 'erin' }, 'Hi!', 'a-6');
    await tick(env);
    assert.equal(env.fake.sentMessages.length, 2);
    assert.equal(env.fake.sentMessages[1].message, 'hi there');
    assert.equal(env.fake.sentMessages[1].reply_parent_message_id, 'a-6');

    // Disabled auto-reply ignores greetings completely
    const off = await callApi(env.app, session, 'PUT', '/api/auto-reply', {
      enabled: false,
      greetings: ['Hi'],
      replyText: 'hi there',
      audienceMode: 'all',
      sensitivity: 'whole_message',
      caseSensitive: true,
      cooldownSeconds: 60,
      replyToParent: true,
      whiteList: [],
      blackList: [],
    });
    assert.equal(off.statusCode, 200, off.body);
    await say({ id: '1006', login: 'frank' }, 'Hi', 'a-7');
    await tick(env);
    assert.equal(outbox(env, session.accountId).length, 2);
    assert.equal(env.fake.sentMessages.length, 2);

    // Invalid settings are rejected with validation errors
    const invalid = await callApi(env.app, session, 'PUT', '/api/auto-reply', {
      enabled: true,
      greetings: [],
      replyText: '',
      audienceMode: 'all',
      sensitivity: 'word',
      caseSensitive: false,
      cooldownSeconds: 5,
      replyToParent: true,
      whiteList: [],
      blackList: [],
    });
    assert.equal(invalid.statusCode, 400);
    assert.equal(invalid.json().error, 'validation');
  } finally {
    await env.close();
  }
});

test('auto-reply: 429 retries after Retry-After, 403/400/drop are terminal, 5xx becomes unknown_result', async () => {
  const { env, session } = await setupEnv();
  try {
    await enableAutoReply(env, session, { replyText: 'hi' });
    const channelId = '1001';
    const say = (chatter: { id: string; login: string }, messageId: string) =>
      sendChatEvent(env, { accountId: session.accountId, channelId, chatter, text: 'hi', messageId });

    // 429 with Retry-After: 1 -> stays pending with a future not_before
    env.fake.chatResponses.push({ status: 429, headers: { 'retry-after': '1' }, body: { message: 'Too Many Requests' } });
    await say({ id: '1002', login: 'bob' }, 'r-1');
    await tick(env);
    let rows = outbox(env, session.accountId);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].status, 'pending');
    assert.equal(rows[0].attempts, 1);
    assert.equal(rows[0].http_status, 429);
    assert.equal(rows[0].drop_code, 'rate_limited');
    assert.ok(Date.parse(rows[0].not_before) > Date.now(), 'not_before must be in the future');
    assert.equal(env.fake.chatAttempts, 1);
    assert.equal(env.fake.sentMessages.length, 0);

    // Next tick before not_before does not retry
    await tick(env);
    assert.equal(env.fake.chatAttempts, 1);
    assert.equal(outbox(env, session.accountId)[0].status, 'pending');

    // After not_before passes, the retry succeeds
    env.ctx.db.run('UPDATE outbox_messages SET not_before = ? WHERE account_id = ?', new Date(Date.now() - 1000).toISOString(), session.accountId);
    await tick(env);
    rows = outbox(env, session.accountId);
    assert.equal(rows[0].status, 'sent');
    assert.equal(rows[0].attempts, 2);
    assert.equal(env.fake.chatAttempts, 2);
    assert.equal(env.fake.sentMessages.length, 1);
    backdateSent(env, session.accountId, 45);

    // 403 (not a moderator) is terminal and mapped to a human-readable code
    env.fake.chatResponses.push({ status: 403, body: { message: 'The sender is not a moderator of the broadcaster' } });
    await say({ id: '1003', login: 'charlie' }, 'r-2');
    await tick(env);
    rows = outbox(env, session.accountId);
    assert.equal(rows.length, 2);
    assert.equal(rows[1].status, 'error');
    assert.equal(rows[1].drop_code, 'not_moderator');
    assert.equal(rows[1].http_status, 403);
    assert.equal(rows[1].attempts, 1);

    // 200 with is_sent=false and drop_reason -> dropped
    env.fake.chatResponses.push({
      status: 200,
      body: { data: [{ message_id: null, is_sent: false, drop_reason: { code: 'msg_channel_blocked', message: 'blocked' } }] },
    });
    await say({ id: '1005', login: 'erin' }, 'r-3');
    await tick(env);
    rows = outbox(env, session.accountId);
    assert.equal(rows.length, 3);
    assert.equal(rows[2].status, 'dropped');
    assert.equal(rows[2].drop_code, 'msg_channel_blocked');
    assert.equal(rows[2].http_status, 200);

    // 500 -> error unknown_result, never retried
    env.fake.chatResponses.push({ status: 500, body: { message: 'Internal Server Error' } });
    await say({ id: '1004', login: 'dave' }, 'r-4');
    await tick(env);
    rows = outbox(env, session.accountId);
    assert.equal(rows.length, 4);
    assert.equal(rows[3].status, 'error');
    assert.equal(rows[3].drop_code, 'unknown_result');
    assert.equal(rows[3].http_status, 500);
    assert.equal(rows[3].attempts, 1);
    assert.match(rows[3].error, /не выполнялся/);
    await tick(env);
    assert.equal(outbox(env, session.accountId)[3].attempts, 1);
    assert.equal(env.fake.sentMessages.length, 1);

    // Twitch API is now marked unhealthy and sending is blocked
    const settings = await getSettings(env, session);
    assert.equal(settings.connection.api.healthy, false);
    assert.equal(settings.connection.ready, false);
    assert.ok(settings.connection.issues.some((i: string) => /API/.test(i)));
  } finally {
    await env.close();
  }
});

test('auto-reply: network failure becomes unknown_result without retry', async () => {
  const { env, session } = await setupEnv();
  try {
    await enableAutoReply(env, session, { replyText: 'hi' });
    env.fake.chatResponses.push({ networkError: true });
    await sendChatEvent(env, {
      accountId: session.accountId,
      channelId: '1001',
      chatter: { id: '1002', login: 'bob' },
      text: 'hi',
      messageId: 'net-1',
    });
    await tick(env);
    const rows = outbox(env, session.accountId);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].status, 'error');
    assert.equal(rows[0].drop_code, 'unknown_result');
    assert.equal(rows[0].http_status, null);
    assert.equal(rows[0].attempts, 1);
    assert.match(rows[0].error, /Результат отправки неизвестен/);
    assert.equal(env.fake.chatAttempts, 1);
    assert.equal(env.fake.sentMessages.length, 0);

    await tick(env);
    assert.equal(env.fake.chatAttempts, 1, 'must not retry after unknown_result');
    assert.equal(outbox(env, session.accountId)[0].attempts, 1);
    const history = await callApi(env.app, session, 'GET', '/api/history?category=auto_reply');
    assert.equal(history.statusCode, 200, history.body);
    const row = history.json().rows.find((r: any) => r.code === 'unknown_result');
    assert.ok(row, 'history must expose the unknown_result code');
    assert.equal(row.result, 'error');
  } finally {
    await env.close();
  }
});

test('auto-reply: Dry Run only simulates, Pause All drops events, resume and master switch behave honestly', async () => {
  const { env, session } = await setupEnv();
  try {
    await enableAutoReply(env, session, { replyText: 'hi' });
    const channelId = '1001';
    const say = (chatter: { id: string; login: string }, messageId: string) =>
      sendChatEvent(env, { accountId: session.accountId, channelId, chatter, text: 'hi', messageId });

    // Dry Run: simulated, no Twitch call
    const dry = await callApi(env.app, session, 'POST', '/api/automation/dry-run', { enabled: true });
    assert.equal(dry.statusCode, 200, dry.body);
    assert.equal(dry.json().settings.dryRun, true);
    await say({ id: '1002', login: 'bob' }, 'd-1');
    await tick(env);
    let rows = outbox(env, session.accountId);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].status, 'simulated');
    assert.equal(rows[0].mode, 'dry_run');
    assert.ok(rows[0].planned_at);
    assert.equal(env.fake.chatAttempts, 0);
    assert.equal(env.fake.sentMessages.length, 0);
    const simLog = env.ctx.db.get<any>('SELECT * FROM activity_log WHERE outbox_id = ?', rows[0].id);
    assert.equal(simLog.result, 'simulated');
    assert.equal(JSON.parse(simLog.details).dryRun, true);

    // Turning Dry Run off: same chatter greets again -> live reply (dry_run cooldown does not block live)
    const live = await callApi(env.app, session, 'POST', '/api/automation/dry-run', { enabled: false });
    assert.equal(live.statusCode, 200, live.body);
    await say({ id: '1002', login: 'bob' }, 'd-2');
    await tick(env);
    rows = outbox(env, session.accountId);
    assert.equal(rows.length, 2);
    assert.equal(rows[1].status, 'sent');
    assert.equal(rows[1].mode, 'live');
    assert.equal(env.fake.sentMessages.length, 1);

    // Pause All: new events are ignored and do not queue anything
    const pause = await callApi(env.app, session, 'POST', '/api/automation/pause');
    assert.equal(pause.statusCode, 200, pause.body);
    assert.equal(pause.json().settings.pausedAll, true);
    assert.equal(pause.json().settings.masterEnabled, true);
    await say({ id: '1003', login: 'charlie' }, 'p-1');
    await tick(env);
    assert.equal(outbox(env, session.accountId).length, 2);
    assert.equal(env.fake.sentMessages.length, 1);

    // Resume: new events are handled again (backdate the previous send to bypass the duplicate-text guard)
    const resume = await callApi(env.app, session, 'POST', '/api/automation/resume');
    assert.equal(resume.statusCode, 200, resume.body);
    assert.equal(resume.json().settings.pausedAll, false);
    backdateSent(env, session.accountId, 45);
    await say({ id: '1003', login: 'charlie' }, 'p-2');
    await tick(env);
    rows = outbox(env, session.accountId);
    assert.equal(rows.length, 3);
    assert.equal(rows[2].status, 'sent');
    assert.equal(env.fake.sentMessages.length, 2);
    assert.equal(env.fake.sentMessages[1].reply_parent_message_id, 'p-2');

    // Master switch off: no new events are processed
    const off = await callApi(env.app, session, 'POST', '/api/automation/master', { enabled: false });
    assert.equal(off.statusCode, 200, off.body);
    await say({ id: '1004', login: 'dave' }, 'm-1');
    await tick(env);
    assert.equal(outbox(env, session.accountId).length, 3);
    assert.equal(env.fake.sentMessages.length, 2);
  } finally {
    await env.close();
  }
});
