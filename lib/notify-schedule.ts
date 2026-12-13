// Pure nudge scheduling: which notification (if any) a user should get right
// now. No I/O and no server-only imports, so it is unit-tested directly. The
// poller supplies the facts (opt-ins, timezone, latest solve, teammates' new
// solves); lib/notify.ts does the sending. See docs/notifications.md.

export type NudgeKind = 'daily' | 'team';

// Local times (minutes after midnight). Each is skipped once the user has solved
// today. A slot is due for SLOT_WINDOW_MIN after its start, so the 30-minute
// poller hits each exactly once and a very late tick never sends a stale nudge.
export const DAILY_SLOTS = [
  { slot: '12:00', minutes: 12 * 60, title: 'Lunch break? 🥪', bodies: [
    'Eat, then lock in. One problem before you go back.',
    'Lock in for 20 minutes now and tonight is free.',
    'One hand for the sandwich, one hand for the keyboard.',
    'Solve one now and you never hear from us tonight.',
    "Scrolling doesn't count as a side dish. One problem.",
  ] },
  { slot: '18:00', minutes: 18 * 60, title: 'Still zero solves 👀', bodies: [
    "You've opened the fridge more times than LeetCode today.",
    'The day job is done. The LeetCode shift starts now.',
    'One before dinner. Food tastes better after Accepted.',
    'Noon you said evening you would handle it. Hi, evening you.',
    'Your heatmap has a hole in it shaped like today.',
  ] },
  { slot: '20:00', minutes: 20 * 60, title: 'Are you still watching? 🍿', bodies: [
    'Netflix can wait. Your one problem of the day is getting lonely.',
    'Pause it. The show will be there in 30 minutes.',
    'One episode or one problem. You know which one gets you hired.',
    "Skip the intro. Skip the recap. Don't skip today.",
    'Main characters lock in around this time.',
  ] },
  { slot: '22:00', minutes: 22 * 60, title: 'Lock in 🔒', bodies: [
    '2 hours left and nothing on the board. Phone down, laptop open.',
    'One problem. No tabs, no phone, no excuses.',
    '2 hours left. An easy takes 15 minutes. Do the math.',
    'Headphones on. Timer on. Go.',
    "You're on your phone right now. We can tell.",
  ] },
  { slot: '23:00', minutes: 23 * 60, title: 'Okay, now actually lock in 😤', bodies: [
    '1 hour left. You said "later" at noon. This is later.',
    '1 hour left. Pick an easy, nobody is judging.',
    'You ignored the last one. We noticed.',
    "You weren't going to sleep anyway. One problem.",
    'Tomorrow you is begging. 1 hour left.',
  ] },
  { slot: '23:30', minutes: 23 * 60 + 30, title: 'Final call: 30 minutes 🚨', bodies: [
    "Even brute force counts. We won't tell the interviewer.",
    'O(n²) and proud. Just hit submit.',
    'Two Sum is right there. It has always been right there.',
    'Clutch time. One easy and you can sleep in peace.',
    'This is the last one, we promise. Make it count.',
  ] },
] as const;
export const SLOT_WINDOW_MIN = 25;
export const TEAM_TITLE = "You're being out-leeted 💀";

// Teammate nudges only between 9:00 and 23:00 local.
export const TEAM_WINDOW = { start: 9 * 60, end: 23 * 60 };
// A teammate solve older than this is history (e.g. a new member's first poll),
// not a fresh nudge.
export const TEAM_FRESH_MS = 2 * 60 * 60 * 1000;

export type Nudge = {
  userId: string;
  kind: NudgeKind;
  localDate: string; // YYYY-MM-DD in the user's zone; part of the idempotency key
  slot: string; // 'HH:MM' for daily, 'team' for teammate (one per day)
  title: string;
  body: string;
  url: string;
};

export type NudgeUser = {
  id: string;
  timezone: string;
  notifyDaily: boolean;
  notifyTeam: boolean;
  latestSolveAt: string | null; // newest accepted submission, from this run's poll
};

export type TeammateSolve = {
  solverId: string;
  handle: string;
  label: string; // '#1 · Two Sum'
  submittedAt: string;
  teamId: string;
};

export function isValidTimeZone(timezone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: timezone });
    return true;
  } catch {
    return false;
  }
}

function safeZone(timezone: string): string {
  return isValidTimeZone(timezone) ? timezone : 'UTC';
}

// Wall-clock parts of `now` in `timezone`.
export function localParts(now: Date, timezone: string) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: safeZone(timezone), year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    }).formatToParts(now).map((p) => [p.type, p.value]),
  );
  const hour = Number(parts.hour) % 24;
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    minutes: hour * 60 + Number(parts.minute),
    year: Number(parts.year), month: Number(parts.month), day: Number(parts.day),
    hour, minute: Number(parts.minute), second: Number(parts.second),
  };
}

// UTC offset of `timezone` at instant `at`, in ms (local - UTC).
function offsetMs(at: Date, timezone: string): number {
  const p = localParts(at, timezone);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(at.getTime() / 1000) * 1000;
}

// The instant local midnight began today in `timezone`.
export function localDayStart(now: Date, timezone: string): Date {
  const p = localParts(now, timezone);
  const wall = Date.UTC(p.year, p.month - 1, p.day);
  // Two passes settle the offset on DST-change days.
  let guess = wall - offsetMs(new Date(wall), timezone);
  guess = wall - offsetMs(new Date(guess), timezone);
  return new Date(guess);
}

export function solvedToday(now: Date, timezone: string, latestSolveAt: string | null): boolean {
  return latestSolveAt !== null && Date.parse(latestSolveAt) >= localDayStart(now, timezone).getTime();
}

export function dueDailySlot(now: Date, timezone: string) {
  const { minutes } = localParts(now, timezone);
  return DAILY_SLOTS.find((s) => minutes >= s.minutes && minutes < s.minutes + SLOT_WINDOW_MIN) ?? null;
}

// Rotates through a slot's messages by local date, so none repeats until the
// whole bank has been used, and a retry of the same nudge keeps its message.
export function dailyNudgeBody(slot: (typeof DAILY_SLOTS)[number], localDate: string): string {
  const day = Math.floor(Date.parse(`${localDate}T00:00:00Z`) / 86_400_000);
  return slot.bodies[day % slot.bodies.length];
}

export function inTeamWindow(now: Date, timezone: string): boolean {
  const { minutes } = localParts(now, timezone);
  return minutes >= TEAM_WINDOW.start && minutes < TEAM_WINDOW.end;
}

export function teamNudgeBody(solves: TeammateSolve[]): string {
  const handles = [...new Set(solves.map((s) => s.handle))];
  const first = solves[0];
  if (handles.length === 1) return `${first.handle} solved ${first.label}. Wanna do yours, or just take that?`;
  const others = handles.length - 1;
  return `${first.handle} and ${others} other${others === 1 ? '' : 's'} solved problems. Wanna do yours, or stay the edge case?`;
}

// Decide every nudge to attempt this run. Idempotency (one per slot/day) is
// enforced by notification_log when sending, not here.
export function planNudges(
  now: Date,
  users: NudgeUser[],
  teammateSolves: Map<string, TeammateSolve[]>, // recipient id -> fresh teammate solves
): Nudge[] {
  const nudges: Nudge[] = [];
  for (const user of users) {
    const tz = safeZone(user.timezone);
    if (solvedToday(now, tz, user.latestSolveAt)) continue;
    const { date } = localParts(now, tz);
    const due = user.notifyDaily ? dueDailySlot(now, tz) : null;
    if (due) {
      nudges.push({ userId: user.id, kind: 'daily', localDate: date, slot: due.slot,
        title: due.title, body: dailyNudgeBody(due, date), url: '/dashboard' });
    }
    const dayStart = localDayStart(now, tz).getTime();
    const fresh = (teammateSolves.get(user.id) ?? [])
      .filter((s) => s.solverId !== user.id && Date.parse(s.submittedAt) >= Math.max(dayStart, now.getTime() - TEAM_FRESH_MS))
      .sort((a, b) => Date.parse(a.submittedAt) - Date.parse(b.submittedAt));
    if (user.notifyTeam && fresh.length && inTeamWindow(now, tz)) {
      nudges.push({ userId: user.id, kind: 'team', localDate: date, slot: 'team',
        title: TEAM_TITLE, body: teamNudgeBody(fresh), url: `/teams/${fresh[0].teamId}` });
    }
  }
  return nudges;
}
