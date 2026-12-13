import 'server-only';
import { db } from './db';
import { pushConfigured, pushToSubscriptions, subscriptionsFor } from './push';
import { planNudges, TEAM_FRESH_MS, type NudgeUser, type TeammateSolve } from './notify-schedule';

export type NewRow = { id: string; title: string; title_slug: string; submitted_at: string };

// Runs at the end of each poll. Only users polled successfully this run are
// eligible, so "solved today" is always fresh. Best-effort: callers catch.
export async function sendNudges(
  polled: Map<string, string | null>, // user id -> newest accepted submission (this run)
  newRowsByUser: Map<string, NewRow[]>,
  now = new Date(),
): Promise<number> {
  if (!pushConfigured() || polled.size === 0) return 0;

  const { data: profiles, error } = await db.from('profiles')
    .select('id, timezone, notify_daily, notify_team')
    .in('id', [...polled.keys()])
    .or('notify_daily.eq.true,notify_team.eq.true');
  if (error) throw new Error(`load notification prefs: ${error.message}`);
  if (!profiles?.length) return 0;

  const subs = await subscriptionsFor(profiles.map((p) => p.id));
  const users: NudgeUser[] = profiles.filter((p) => subs.has(p.id)).map((p) => ({
    id: p.id, timezone: p.timezone, notifyDaily: p.notify_daily, notifyTeam: p.notify_team,
    latestSolveAt: polled.get(p.id) ?? null,
  }));
  if (!users.length) return 0;

  const teammateSolves = await loadTeammateSolves(users.filter((u) => u.notifyTeam).map((u) => u.id), newRowsByUser, now);
  let sent = 0;
  for (const nudge of planNudges(now, users, teammateSolves)) {
    const key = { user_id: nudge.userId, kind: nudge.kind, local_date: nudge.localDate, slot: nudge.slot };
    // Claim the slot first; only a fresh insert sends, so re-runs never repeat.
    const { data: claimed, error: claimError } = await db.from('notification_log')
      .upsert(key, { onConflict: 'user_id,kind,local_date,slot', ignoreDuplicates: true })
      .select('user_id');
    if (claimError || !claimed?.length) continue;
    const delivered = await pushToSubscriptions(subs.get(nudge.userId) ?? [],
      { title: nudge.title, body: nudge.body, url: nudge.url, tag: nudge.kind });
    if (delivered > 0) sent++;
    else {
      // Nothing reached a device: release the claim so a later tick can retry.
      await db.from('notification_log').delete().match(key);
    }
  }
  return sent;
}

// recipient id -> fresh new solves by people who share a team with them.
async function loadTeammateSolves(recipients: string[], newRowsByUser: Map<string, NewRow[]>, now: Date) {
  const result = new Map<string, TeammateSolve[]>();
  const cutoff = now.getTime() - TEAM_FRESH_MS;
  const fresh = new Map([...newRowsByUser]
    .map(([id, rows]) => [id, rows.filter((r) => Date.parse(r.submitted_at) >= cutoff)] as const)
    .filter(([, rows]) => rows.length > 0));
  if (!recipients.length || !fresh.size) return result;

  const people = [...new Set([...recipients, ...fresh.keys()])];
  const { data: memberships, error } = await db.from('team_members').select('team_id, user_id').in('user_id', people);
  if (error) throw new Error(`load team memberships: ${error.message}`);
  const teamsOf = new Map<string, string[]>();
  for (const m of memberships ?? []) teamsOf.set(m.user_id, [...(teamsOf.get(m.user_id) ?? []), m.team_id]);

  const solverIds = [...fresh.keys()];
  const slugs = [...new Set([...fresh.values()].flat().map((r) => r.title_slug))];
  const [{ data: handles }, { data: problems }] = await Promise.all([
    db.from('profiles').select('id, leetcode_username').in('id', solverIds),
    db.from('problems').select('title_slug, title, frontend_id').in('title_slug', slugs),
  ]);
  const handleOf = new Map((handles ?? []).map((h) => [h.id, h.leetcode_username]));
  const problemOf = new Map((problems ?? []).map((p) => [p.title_slug, p]));

  for (const recipient of recipients) {
    const mine = new Set(teamsOf.get(recipient) ?? []);
    if (!mine.size) continue;
    const solves: TeammateSolve[] = [];
    for (const [solverId, rows] of fresh) {
      if (solverId === recipient) continue;
      const shared = (teamsOf.get(solverId) ?? []).find((t) => mine.has(t));
      if (!shared) continue;
      for (const row of rows) {
        const p = problemOf.get(row.title_slug);
        // Rule 7 display format; title-only until enrichment lands.
        const label = p?.frontend_id ? `#${p.frontend_id} · ${p.title}` : (p?.title ?? row.title);
        solves.push({ solverId, handle: handleOf.get(solverId) ?? 'A teammate', label, submittedAt: row.submitted_at, teamId: shared });
      }
    }
    if (solves.length) result.set(recipient, solves);
  }
  return result;
}
