'use server';

import { revalidatePath } from 'next/cache';
import { requireUser } from '@/lib/auth';
import { db } from '@/lib/db';
import { isValidTimeZone } from '@/lib/notify-schedule';
import { pushConfigured, pushToSubscriptions, subscriptionsFor } from '@/lib/push';

export type NotifyResult = { error?: string; success?: boolean };
type BrowserSubscription = { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } };

// Push subscriptions are written with the service role (no client write access,
// rule 11), always scoped to the session user.
export async function savePushSubscription(sub: BrowserSubscription, userAgent: string): Promise<NotifyResult> {
  const { user } = await requireUser();
  const endpoint = typeof sub?.endpoint === 'string' ? sub.endpoint : '';
  const p256dh = typeof sub?.keys?.p256dh === 'string' ? sub.keys.p256dh : '';
  const auth = typeof sub?.keys?.auth === 'string' ? sub.keys.auth : '';
  if (!/^https:\/\/\S+$/.test(endpoint) || endpoint.length > 1000 || !p256dh || !auth || p256dh.length > 200 || auth.length > 100) {
    return { error: 'This browser returned an invalid push subscription.' };
  }
  // Upsert on endpoint: a shared browser that switches accounts moves to the new user.
  const { error } = await db.from('push_subscriptions').upsert(
    { endpoint, p256dh, auth, user_id: user.id, user_agent: String(userAgent ?? '').slice(0, 300) || null },
    { onConflict: 'endpoint' },
  );
  if (error) {
    console.error('Push subscription save failed', { code: error.code });
    return { error: 'Could not save this device. Please try again.' };
  }
  return { success: true };
}

export async function removePushSubscription(endpoint: string): Promise<NotifyResult> {
  const { user } = await requireUser();
  if (typeof endpoint !== 'string' || !endpoint) return { success: true };
  const { error } = await db.from('push_subscriptions').delete().eq('endpoint', endpoint).eq('user_id', user.id);
  return error ? { error: 'Could not remove this device. Please try again.' } : { success: true };
}

export async function saveNotificationPrefs(prefs: { timezone: string; notifyDaily: boolean; notifyTeam: boolean }): Promise<NotifyResult> {
  if (typeof prefs?.timezone !== 'string' || prefs.timezone.length > 64 || !isValidTimeZone(prefs.timezone)) {
    return { error: 'Choose a valid timezone.' };
  }
  const { supabase, user } = await requireUser();
  const { error } = await supabase.from('profiles').update({
    timezone: prefs.timezone,
    notify_daily: prefs.notifyDaily === true,
    notify_team: prefs.notifyTeam === true,
    updated_at: new Date().toISOString(),
  }).eq('id', user.id);
  if (error) return { error: 'Could not save notification settings. Please try again.' };
  revalidatePath('/settings');
  return { success: true };
}

export async function sendTestNotification(): Promise<NotifyResult> {
  const { user } = await requireUser();
  if (!pushConfigured()) return { error: 'Push is not configured on this server.' };
  const subs = (await subscriptionsFor([user.id])).get(user.id) ?? [];
  if (!subs.length) return { error: 'Enable notifications on this device first.' };
  const delivered = await pushToSubscriptions(subs,
    { title: 'Eat Leet Repeat', body: 'Notifications are working.', url: '/settings', tag: 'test' });
  return delivered ? { success: true } : { error: 'No device accepted the test. Try disabling and re-enabling.' };
}
