import 'server-only';
import webpush from 'web-push';
import { db } from './db';

export type PushPayload = { title: string; body: string; url: string; tag: string };
type Subscription = { id: string; endpoint: string; p256dh: string; auth: string };

let configured: boolean | null = null;

// VAPID keys are optional: without them the poller still runs and simply sends
// no notifications. Generate with `npx web-push generate-vapid-keys`.
export function pushConfigured(): boolean {
  if (configured !== null) return configured;
  const publicKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
  const privateKey = process.env.VAPID_PRIVATE_KEY;
  const subject = process.env.VAPID_SUBJECT;
  configured = Boolean(publicKey && privateKey && subject);
  if (configured) webpush.setVapidDetails(subject!, publicKey!, privateKey!);
  return configured;
}

// Send to each subscription; returns how many accepted it. Expired subscriptions
// (404/410 from the push service) are deleted. Never throws.
export async function pushToSubscriptions(subs: Subscription[], payload: PushPayload): Promise<number> {
  if (!pushConfigured() || subs.length === 0) return 0;
  const body = JSON.stringify(payload);
  const results = await Promise.allSettled(subs.map((s) =>
    webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, body,
      { TTL: 30 * 60, timeout: 10_000 })));
  const ok: string[] = [];
  const dead: string[] = [];
  results.forEach((result, i) => {
    if (result.status === 'fulfilled') ok.push(subs[i].id);
    else {
      const status = (result.reason as { statusCode?: number })?.statusCode;
      if (status === 404 || status === 410) dead.push(subs[i].id);
      else console.error('Push send failed', { status: status ?? 'network' });
    }
  });
  try {
    if (dead.length) await db.from('push_subscriptions').delete().in('id', dead);
    if (ok.length) await db.from('push_subscriptions').update({ last_success_at: new Date().toISOString() }).in('id', ok);
  } catch {
    // bookkeeping only
  }
  return ok.length;
}

export async function subscriptionsFor(userIds: string[]): Promise<Map<string, Subscription[]>> {
  const byUser = new Map<string, Subscription[]>();
  if (userIds.length === 0) return byUser;
  const { data, error } = await db.from('push_subscriptions')
    .select('id, user_id, endpoint, p256dh, auth').in('user_id', userIds);
  if (error) throw new Error(`load push subscriptions: ${error.message}`);
  for (const row of data ?? []) {
    byUser.set(row.user_id, [...(byUser.get(row.user_id) ?? []), row]);
  }
  return byUser;
}
