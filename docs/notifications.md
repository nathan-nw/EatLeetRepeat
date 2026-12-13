# Browser push nudges

Opt-in Web Push notifications that nudge a user to solve when they **haven't
solved anything yet today** (in their own timezone). Off by default.

## What gets sent, and when

| Kind | When | Cap |
|------|------|-----|
| Daily nudge | 12:00, 18:00, 20:00, 22:00, 23:00, 23:30 local | One per slot per day; skipped once you've solved today |
| Teammate nudge | A teammate's new solve is detected (submitted within the last 2 h, today) | One per day; only 9:00–23:00 local |

Each daily slot has its own title and a bank of five messages, escalating toward
midnight. Messages rotate by local date, so one repeats every fifth day. The copy
lives in `DAILY_SLOTS` (`lib/notify-schedule.ts`). The teammate nudge names
the solver and problem (or "alice and 2 others") and opens that team.
The two kinds are independent.

## How it works

- **No new scheduler.** `/api/poll` (cron-job.org, every 30 min) polls every
  user, then calls `sendNudges` (`lib/notify.ts`) before the enrichment sweep.
  "Solved today" uses the newest submission LeetCode returned *in this run*, so a
  solve made minutes earlier suppresses the nudge. No extra LeetCode requests.
- **Only freshly polled users** are eligible. A user whose poll failed (or who was
  skipped after a 429) gets no nudge that tick, rather than one based on stale data.
- **Slot windows.** A daily slot is due from its start for 25 minutes
  (`lib/notify-schedule.ts`), so a :00/:30 tick hits each slot once, and a very
  late tick never sends a stale noon nudge in the evening. Zones with :45 offsets
  can miss slots; acceptable.
- **Idempotent.** Each nudge first inserts into `notification_log`
  (`user_id, kind, local_date, slot` primary key, teammate slot = `team`). Only a
  fresh insert sends, so re-running the poll never repeats a nudge. If no device
  accepts it, the claim is released so a later tick can retry.
- **Delivery.** `lib/push.ts` uses `web-push` with VAPID. Subscriptions that the
  push service reports gone (404/410) are deleted. Payload TTL is 30 minutes.
- **Privacy.** Teammate nudges only reveal what the team page already shares with
  current members: a handle and a problem label.

## Data

Migration `supabase/migrations/202612130001_notifications.sql` (mirrored in
`schema.sql`):

- `profiles.timezone` (IANA, default `UTC`), `notify_daily`, `notify_team`
  (default `false`). Users edit these through Settings (own-row RLS update).
- `push_subscriptions`: one row per device. Users can read their own rows; all
  writes go through server actions using the service role.
- `notification_log`: service-role only.

## Setup

1. Generate keys: `npx web-push generate-vapid-keys`.
2. Set `NEXT_PUBLIC_VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, and
   `VAPID_SUBJECT=mailto:you@example.com` in `.env.local` and in Vercel (all
   environments that should send). Without them the poller runs normally and sends
   nothing. Changing keys invalidates existing subscriptions; users re-enable.
3. Apply the migration in the Supabase SQL editor **before** deploying.
4. In the app: Settings → Notifications → Enable notifications → Send test.

The service worker is `public/sw.js` (push + click only, no caching). The PWA
manifest (`app/manifest.ts`) and icons (`app/icon.tsx`, `app/apple-icon.tsx`) are
excluded from the auth proxy so browsers can fetch them without a session.

**iOS:** Safari only supports push for home-screen apps (iOS 16.4+). Settings
tells iPhone users to Add to Home Screen first.

## Testing

`npm test` covers slot boundaries, DST day starts, the teammate window, the
nudge planner (solved, stale, own and quiet-hour cases), RLS on
`push_subscriptions`, and the log's double-claim guard. To try it end to end:
enable on a device, set your timezone so a slot is due now, then
`curl -H "Authorization: Bearer $CRON_SECRET" http://localhost:3000/api/poll`
twice. The first response shows `notified: 1`; the second sends nothing.
