import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { database, asUser, userId } from './team-database.mjs';
import {
  DAILY_SLOTS, dailyNudgeBody, dueDailySlot, inTeamWindow, localDayStart, planNudges, solvedToday, teamNudgeBody,
} from '../lib/notify-schedule.ts';

const NY = 'America/New_York';
const at = (iso) => new Date(iso);

test('daily slots fire once per 25-minute window in the user zone', () => {
  // December: New York is UTC-5, so local noon is 17:00Z.
  assert.equal(dueDailySlot(at('2026-12-13T16:59:00Z'), NY), null);
  assert.equal(dueDailySlot(at('2026-12-13T17:00:00Z'), NY)?.slot, '12:00');
  assert.equal(dueDailySlot(at('2026-12-13T17:24:00Z'), NY)?.slot, '12:00');
  assert.equal(dueDailySlot(at('2026-12-13T17:25:00Z'), NY), null);
  assert.equal(dueDailySlot(at('2026-12-13T23:00:00Z'), NY)?.slot, '18:00');
  assert.equal(dueDailySlot(at('2026-12-14T04:00:00Z'), NY)?.slot, '23:00');
  assert.equal(dueDailySlot(at('2026-12-14T04:30:00Z'), NY)?.slot, '23:30');
  assert.equal(dueDailySlot(at('2026-12-13T12:00:00Z'), 'UTC')?.slot, '12:00');
  // Unknown zones fall back to UTC rather than throwing.
  assert.equal(dueDailySlot(at('2026-12-13T12:00:00Z'), 'Not/AZone')?.slot, '12:00');
});

test('local day start and solved-today follow DST transitions', () => {
  assert.equal(localDayStart(at('2026-12-13T17:00:00Z'), NY).toISOString(), '2026-12-13T05:00:00.000Z');
  assert.equal(localDayStart(at('2026-03-08T18:00:00Z'), NY).toISOString(), '2026-03-08T05:00:00.000Z'); // spring-forward day
  assert.equal(localDayStart(at('2026-03-09T18:00:00Z'), NY).toISOString(), '2026-03-09T04:00:00.000Z');
  assert.equal(localDayStart(at('2026-11-01T18:00:00Z'), NY).toISOString(), '2026-11-01T04:00:00.000Z'); // fall-back day
  assert.equal(localDayStart(at('2026-12-14T03:00:00Z'), NY).toISOString(), '2026-12-13T05:00:00.000Z'); // 10 PM local
  const now = at('2026-12-13T17:00:00Z');
  assert.equal(solvedToday(now, NY, '2026-12-13T04:59:59Z'), false);
  assert.equal(solvedToday(now, NY, '2026-12-13T05:00:00Z'), true);
  assert.equal(solvedToday(now, NY, null), false);
});

test('each daily slot rotates through five distinct messages, one per local day', () => {
  // Spans a month boundary; the sixth day wraps to the first message.
  const days = ['2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02'];
  for (const slot of DAILY_SLOTS) {
    assert.equal(slot.bodies.length, 5);
    assert.equal(new Set(days.map((d) => dailyNudgeBody(slot, d))).size, 5);
    assert.equal(dailyNudgeBody(slot, '2027-01-03'), dailyNudgeBody(slot, days[0]));
  }
});

test('teammate window is 9 AM to 11 PM local', () => {
  assert.equal(inTeamWindow(at('2026-12-13T13:59:00Z'), NY), false);
  assert.equal(inTeamWindow(at('2026-12-13T14:00:00Z'), NY), true);
  assert.equal(inTeamWindow(at('2026-12-14T03:59:00Z'), NY), true);
  assert.equal(inTeamWindow(at('2026-12-14T04:00:00Z'), NY), false);
});

test('planNudges skips solved users, stale or own teammate solves, and quiet hours', () => {
  const base = { timezone: NY, notifyDaily: true, notifyTeam: true, latestSolveAt: null };
  const solve = (solverId, handle, submittedAt) => ({ solverId, handle, label: '#1 · Two Sum', submittedAt, teamId: 'team-1' });
  const noon = at('2026-12-13T17:05:00Z');
  const teammates = new Map([
    ['fresh', [solve('alice', 'alice', '2026-12-13T16:30:00Z'), solve('bob', 'bob', '2026-12-13T16:50:00Z')]],
    ['stale', [solve('alice', 'alice', '2026-12-13T14:30:00Z')]], // > 2h old
    ['self', [solve('self', 'self', '2026-12-13T16:30:00Z')]],
    ['solved', [solve('alice', 'alice', '2026-12-13T16:30:00Z')]],
  ]);
  const nudges = planNudges(noon, [
    { ...base, id: 'fresh' },
    { ...base, id: 'stale' },
    { ...base, id: 'self', notifyDaily: false },
    { ...base, id: 'solved', latestSolveAt: '2026-12-13T15:00:00Z' },
    { ...base, id: 'daily-off', notifyDaily: false },
  ], teammates);
  assert.deepEqual(nudges.map((n) => `${n.userId}:${n.kind}:${n.slot}`), ['fresh:daily:12:00', 'fresh:team:team', 'stale:daily:12:00']);
  const team = nudges.find((n) => n.kind === 'team');
  assert.equal(team.body, 'alice and 1 other solved problems. Wanna do yours, or stay the edge case?');
  assert.equal(team.url, '/teams/team-1');
  assert.equal(team.localDate, '2026-12-13');
  // 2 AM local: no daily slot and outside the teammate window.
  assert.deepEqual(planNudges(at('2026-12-13T07:00:00Z'), [{ ...base, id: 'fresh' }],
    new Map([['fresh', [solve('alice', 'alice', '2026-12-13T06:50:00Z')]]])), []);
  assert.equal(teamNudgeBody([solve('alice', 'alice', 'x')]), 'alice solved #1 · Two Sum. Wanna do yours, or just take that?');
});

let db;
before(async () => { db = await database(); });
after(async () => { await db?.close(); });

test('push subscriptions are owner-readable only and nudge log is service-role only', async () => {
  const [a, b] = [userId(1), userId(2)];
  // Simulate Supabase default table grants, then reapply the migration's revokes.
  await db.exec('grant all on public.push_subscriptions, public.notification_log to authenticated');
  await db.exec(await readFile(new URL('../supabase/migrations/202612130001_notifications.sql', import.meta.url), 'utf8'));
  await db.query(`insert into public.push_subscriptions(user_id, endpoint, p256dh, auth) values
    ($1, 'https://push.example/a', 'k', 'x'), ($2, 'https://push.example/b', 'k', 'x')`, [a, b]);
  const mine = await asUser(db, a, 'select endpoint from public.push_subscriptions');
  assert.deepEqual(mine.rows.map((r) => r.endpoint), ['https://push.example/a']);
  await assert.rejects(asUser(db, a, `insert into public.push_subscriptions(user_id, endpoint, p256dh, auth) values ($1, 'https://push.example/c', 'k', 'x')`, [a]), /permission denied/);
  await assert.rejects(asUser(db, a, 'delete from public.push_subscriptions'), /permission denied/);
  await assert.rejects(asUser(db, a, 'select * from public.notification_log'), /permission denied/);
  await assert.rejects(db.query(`insert into public.push_subscriptions(user_id, endpoint, p256dh, auth) values ($1, 'http://insecure', 'k', 'x')`, [a]), /check/);
  // The log's primary key is the idempotency guard: a second claim inserts nothing.
  const claim = `insert into public.notification_log(user_id, kind, local_date, slot) values ($1, 'daily', '2026-12-13', '12:00')
    on conflict do nothing returning user_id`;
  assert.equal((await db.query(claim, [a])).rows.length, 1);
  assert.equal((await db.query(claim, [a])).rows.length, 0);
  // New profile columns default to off / UTC.
  const prefs = (await db.query('select timezone, notify_daily, notify_team from public.profiles where id = $1', [a])).rows[0];
  assert.deepEqual(prefs, { timezone: 'UTC', notify_daily: false, notify_team: false });
});
