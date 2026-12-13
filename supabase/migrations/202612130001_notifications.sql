-- Browser push nudges. Additive only; existing tables, data, and policies are
-- unchanged. Safe to reapply. See docs/notifications.md.

-- Personal timezone ("today" for nudges) and per-type opt-ins (off by default).
-- Users may update their own profile row (profiles_update_own); the timezone is
-- validated by the settings action and re-validated by the sender.
alter table public.profiles add column if not exists timezone     text    not null default 'UTC';
alter table public.profiles add column if not exists notify_daily boolean not null default false;
alter table public.profiles add column if not exists notify_team  boolean not null default false;

-- One row per browser/device push subscription. Users can read their own;
-- every write goes through the service role (server actions, poller cleanup).
create table if not exists public.push_subscriptions (
  id              uuid primary key default gen_random_uuid(),
  user_id         uuid not null references public.profiles(id) on delete cascade,
  endpoint        text not null unique check (endpoint ~ '^https://'),
  p256dh          text not null,
  auth            text not null,
  user_agent      text,
  created_at      timestamptz not null default now(),
  last_success_at timestamptz
);
create index if not exists push_subscriptions_user_idx on public.push_subscriptions(user_id);

-- Idempotency for nudges: a row is inserted before sending, and only a fresh
-- insert sends. Daily slots are 'HH:MM'; the teammate nudge uses slot 'team',
-- which caps it at one per local day.
create table if not exists public.notification_log (
  user_id    uuid not null references public.profiles(id) on delete cascade,
  kind       text not null check (kind in ('daily', 'team')),
  local_date date not null,
  slot       text not null,
  sent_at    timestamptz not null default now(),
  primary key (user_id, kind, local_date, slot)
);

alter table public.push_subscriptions enable row level security;
alter table public.notification_log   enable row level security; -- no policies: service-role only

drop policy if exists push_subscriptions_select_own on public.push_subscriptions;
create policy push_subscriptions_select_own on public.push_subscriptions
  for select using (auth.uid() = user_id);

revoke insert, update, delete on public.push_subscriptions from anon, authenticated;
revoke all on public.notification_log from anon, authenticated;
