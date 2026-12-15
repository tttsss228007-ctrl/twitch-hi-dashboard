import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanGreetings, duplicateKey, matchGreeting, normalizeText, planSchedule, renderTemplate } from '@twitch-hi/shared';

// ------------------------------------------------------------------ matcher

test('normalizeText strips /me, zero-width chars and collapses whitespace', () => {
  assert.equal(normalizeText('  /me   Hi\u200B   there  '), 'hi there');
  assert.equal(normalizeText('ПРИВЕТ', false), 'привет');
  assert.equal(normalizeText('Привет', true), 'Привет');
  assert.equal(normalizeText('a\u00ADb\uFEFFc'), 'abc');
});

test('word sensitivity matches whole words and phrases only', () => {
  const opts = { greetings: ['hi', 'good morning', 'привет'], sensitivity: 'word' as const, caseSensitive: false };
  assert.equal(matchGreeting('hi', opts).matched, true);
  assert.equal(matchGreeting('Hi, chat!', opts).matched, true);
  assert.equal(matchGreeting('well hi there', opts).matched, true);
  assert.equal(matchGreeting('say good   morning everyone', opts).matched, true);
  assert.equal(matchGreeting('привет, как дела?', opts).matched, true);
  assert.equal(matchGreeting('this is not a greeting', opts).matched, false);
  assert.equal(matchGreeting('hi_chat', opts).matched, false);
  assert.equal(matchGreeting('high five', opts).matched, false);
  assert.equal(matchGreeting('приветик', opts).matched, false);
  assert.equal(matchGreeting('', opts).matched, false);
  assert.equal(matchGreeting('   ', opts).matched, false);
});

test('whole_message sensitivity ignores surrounding punctuation but not extra words', () => {
  const opts = { greetings: ['hi', 'hello there'], sensitivity: 'whole_message' as const, caseSensitive: false };
  assert.equal(matchGreeting('hi!!!', opts).matched, true);
  assert.equal(matchGreeting('  Hi :) ', opts).matched, true);
  assert.equal(matchGreeting('hello   there!', opts).matched, true);
  assert.equal(matchGreeting('hi chat', opts).matched, false);
  assert.equal(matchGreeting('oh hi', opts).matched, false);
});

test('substring sensitivity finds greetings inside other words', () => {
  const opts = { greetings: ['hi'], sensitivity: 'substring' as const, caseSensitive: false };
  assert.equal(matchGreeting('this is fine', opts).matched, true);
  assert.equal(matchGreeting('HIGH', opts).matched, true);
  assert.equal(matchGreeting('no match here', opts).matched, false);
});

test('case sensitivity and /me prefix are respected', () => {
  const sensitive = { greetings: ['Hi'], sensitivity: 'word' as const, caseSensitive: true };
  assert.equal(matchGreeting('Hi chat', sensitive).matched, true);
  assert.equal(matchGreeting('hi chat', sensitive).matched, false);
  assert.equal(matchGreeting('/me Hi', sensitive).matched, true);
  const insensitive = { greetings: ['hi'], sensitivity: 'word' as const, caseSensitive: false };
  assert.equal(matchGreeting('/me HI', insensitive).matched, true);
});

test('match result reports the matched term and index', () => {
  const res = matchGreeting('say hello now', { greetings: ['hello'], sensitivity: 'word', caseSensitive: false });
  assert.equal(res.matched, true);
  assert.equal(res.term, 'hello');
  assert.equal(res.index, 4);
});

test('cleanGreetings trims, removes empties and de-duplicates case-insensitively', () => {
  assert.deepEqual(cleanGreetings(['  hi ', 'HI', '', '   ', 'hello', 'hello  ']), ['hi', 'hello']);
});

test('duplicateKey normalises whitespace and case', () => {
  assert.equal(duplicateKey('  Hi   There '), 'hi there');
});

// ------------------------------------------------------------------ schedule planner

test('planSchedule accumulates delays relative to the previous send', () => {
  const startAt = 1_000_000;
  const plan = planSchedule(
    [
      { key: 'a', message: 'one', delaySeconds: 0 },
      { key: 'b', message: 'two', delaySeconds: 5 },
      { key: 'c', message: 'three', delaySeconds: 10 },
    ],
    { startAt, duplicateGuardSeconds: 31, rateLimit: 20, rateWindowSeconds: 30 },
  );
  assert.deepEqual(
    plan.map((p) => p.sendAt - startAt),
    [0, 5000, 15000],
  );
});

test('planSchedule spaces identical texts (case/whitespace-insensitive) by the duplicate guard', () => {
  const startAt = 2_000_000;
  const plan = planSchedule(
    [
      { key: 'a', message: 'Hi  there', delaySeconds: 0 },
      { key: 'b', message: 'hi there', delaySeconds: 0 },
      { key: 'c', message: 'other', delaySeconds: 0 },
      { key: 'd', message: 'HI THERE', delaySeconds: 0 },
    ],
    { startAt, duplicateGuardSeconds: 31, rateLimit: 20, rateWindowSeconds: 30 },
  );
  const at = new Map(plan.map((p) => [p.key, p.sendAt - startAt]));
  assert.equal(at.get('a'), 0);
  assert.equal(at.get('b'), 31_000);
  assert.equal(at.get('c'), 31_000);
  assert.equal(at.get('d'), 62_000);
});

test('planSchedule enforces the sliding-window rate limit', () => {
  const startAt = 3_000_000;
  const plan = planSchedule(
    ['m1', 'm2', 'm3', 'm4', 'm5'].map((m, i) => ({ key: `k${i}`, message: m, delaySeconds: 0 })),
    { startAt, duplicateGuardSeconds: 31, rateLimit: 2, rateWindowSeconds: 30 },
  );
  assert.deepEqual(
    plan.map((p) => p.sendAt - startAt),
    [0, 0, 30_001, 30_001, 60_002],
  );
  // Never more than 2 sends within any 30s window.
  for (let i = 0; i < plan.length; i++) {
    const inWindow = plan.filter((p) => p.sendAt > plan[i].sendAt - 30_000 && p.sendAt <= plan[i].sendAt);
    assert.ok(inWindow.length <= 2, `window ending at ${plan[i].sendAt - startAt} has ${inWindow.length} sends`);
  }
});

test('planSchedule respects already delivered messages (duplicate guard and rate limit)', () => {
  const startAt = 5_000_000;
  const dupPlan = planSchedule([{ key: 'a', message: ' hi ', delaySeconds: 0 }], {
    startAt,
    duplicateGuardSeconds: 31,
    rateLimit: 20,
    rateWindowSeconds: 30,
    existing: [{ message: 'HI', sentAt: startAt - 10_000 }],
  });
  assert.equal(dupPlan[0].sendAt, startAt + 21_000);

  const ratePlan = planSchedule(
    [
      { key: 'a', message: 'first', delaySeconds: 0 },
      { key: 'b', message: 'second', delaySeconds: 0 },
      { key: 'c', message: 'third', delaySeconds: 0 },
    ],
    {
      startAt,
      duplicateGuardSeconds: 31,
      rateLimit: 2,
      rateWindowSeconds: 30,
      existing: [
        { message: 'old1', sentAt: startAt - 20_000 },
        { message: 'old2', sentAt: startAt - 5_000 },
      ],
    },
  );
  // Existing window: old1 at -20s, old2 at -5s. "first" must wait until old1 expires (+10_001ms).
  assert.equal(ratePlan[0].sendAt, startAt + 10_001);
  // At +10_001ms the window contains old2 (-5s) and "first"; "second" waits for old2 to expire (+25_001ms).
  assert.equal(ratePlan[1].sendAt, startAt + 25_001);
  // "third" waits for "first" to expire (+40_002ms).
  assert.equal(ratePlan[2].sendAt, startAt + 40_002);
});

test('planSchedule ignores existing sends older than the relevant windows and handles empty input', () => {
  const startAt = 4_000_000;
  const plan = planSchedule([{ key: 'a', message: 'hi', delaySeconds: 0 }], {
    startAt,
    duplicateGuardSeconds: 31,
    rateLimit: 1,
    rateWindowSeconds: 30,
    existing: [{ message: 'hi', sentAt: startAt - 1_000_000 }],
  });
  assert.equal(plan[0].sendAt, startAt);
  assert.deepEqual(planSchedule([], { startAt, duplicateGuardSeconds: 31, rateLimit: 20, rateWindowSeconds: 30 }), []);
});

test('planSchedule treats a non-positive rate limit as one message per window', () => {
  const startAt = 6_000_000;
  const plan = planSchedule(
    [
      { key: 'a', message: 'x', delaySeconds: 0 },
      { key: 'b', message: 'y', delaySeconds: 0 },
    ],
    { startAt, duplicateGuardSeconds: 31, rateLimit: 0, rateWindowSeconds: 30 },
  );
  assert.deepEqual(
    plan.map((p) => p.sendAt - startAt),
    [0, 30_001],
  );
});

test('renderTemplate replaces {name} placeholders case-insensitively', () => {
  assert.equal(renderTemplate('Привет, {name}! {NAME}!', 'Bob'), 'Привет, Bob! Bob!');
  assert.equal(renderTemplate('No placeholder', 'Bob'), 'No placeholder');
  assert.equal(renderTemplate('', 'Bob'), '');
});
