'use client';

import { useEffect, useState, useTransition } from 'react';
import {
  removePushSubscription, saveNotificationPrefs, savePushSubscription, sendTestNotification,
} from '@/app/(app)/settings/notification-actions';

const VAPID_PUBLIC_KEY = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY ?? '';
const button = 'rounded-lg border border-zinc-300 px-3 py-2 text-sm font-medium transition-colors hover:bg-zinc-100 disabled:opacity-60 dark:border-zinc-700 dark:hover:bg-zinc-900';
const primary = 'rounded-lg bg-zinc-900 px-3 py-2 text-sm font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-60 dark:bg-white dark:text-zinc-900';

type Device = 'loading' | 'unsupported' | 'ios-install' | 'denied' | 'off' | 'on';

function keyBytes(base64: string): Uint8Array<ArrayBuffer> {
  const padded = (base64 + '='.repeat((4 - (base64.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(padded);
  const bytes = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

function detectDevice(): Promise<Device> | Device {
  if (typeof window === 'undefined') return 'loading';
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent);
  const standalone = window.matchMedia('(display-mode: standalone)').matches;
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    return ios && !standalone ? 'ios-install' : 'unsupported';
  }
  if (Notification.permission === 'denied') return 'denied';
  return navigator.serviceWorker.getRegistration('/').then(async (reg) =>
    (await reg?.pushManager.getSubscription()) ? 'on' : 'off');
}

export function NotificationSettings({ initial }: {
  initial: { timezone: string; notifyDaily: boolean; notifyTeam: boolean };
}) {
  const [device, setDevice] = useState<Device>('loading');
  const [timezone, setTimezone] = useState(initial.timezone);
  const [zones, setZones] = useState<string[]>([initial.timezone]);
  const [notifyDaily, setNotifyDaily] = useState(initial.notifyDaily);
  const [notifyTeam, setNotifyTeam] = useState(initial.notifyTeam);
  const [message, setMessage] = useState<{ error?: string; ok?: string }>({});
  const [pending, start] = useTransition();

  // Browser-only facts (push support, zone list) load after hydration.
  useEffect(() => {
    let cancelled = false;
    Promise.resolve(detectDevice()).catch((): Device => 'unsupported').then((detected) => {
      if (cancelled) return;
      const browserZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
      const all = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : [];
      setZones([...new Set([initial.timezone, browserZone, 'UTC', ...all])].sort());
      // Profiles default to UTC; suggest the browser's zone until the user saves.
      if (initial.timezone === 'UTC' && browserZone) setTimezone(browserZone);
      setDevice(detected);
    });
    return () => { cancelled = true; };
  }, [initial.timezone]);

  const run = (task: () => Promise<{ error?: string; ok?: string }>) => start(async () => {
    setMessage({});
    try { setMessage(await task()); } catch { setMessage({ error: 'Something went wrong. Please try again.' }); }
  });

  const enable = () => run(async () => {
    if (!VAPID_PUBLIC_KEY) return { error: 'Push is not configured on this server.' };
    const permission = await Notification.requestPermission();
    if (permission !== 'granted') { setDevice(permission === 'denied' ? 'denied' : 'off'); return { error: 'Notifications were not allowed.' }; }
    const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
    await navigator.serviceWorker.ready;
    const sub = (await reg.pushManager.getSubscription())
      ?? await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(VAPID_PUBLIC_KEY) });
    const result = await savePushSubscription(sub.toJSON(), navigator.userAgent);
    if (result.error) return { error: result.error };
    setDevice('on');
    return { ok: 'Notifications enabled on this device.' };
  });

  const disable = () => run(async () => {
    const sub = await (await navigator.serviceWorker.getRegistration('/'))?.pushManager.getSubscription();
    if (sub) {
      await removePushSubscription(sub.endpoint);
      await sub.unsubscribe();
    }
    setDevice('off');
    return { ok: 'Notifications disabled on this device.' };
  });

  const save = () => run(async () => {
    const result = await saveNotificationPrefs({ timezone, notifyDaily, notifyTeam });
    return result.error ? { error: result.error } : { ok: 'Saved.' };
  });

  const test = () => run(async () => {
    const result = await sendTestNotification();
    return result.error ? { error: result.error } : { ok: 'Test sent. It should arrive in a few seconds.' };
  });

  return (
    <div className="mt-4 flex max-w-md flex-col gap-4">
      <div className="flex flex-col gap-2 text-sm">
        {device === 'loading' && <p className="text-zinc-500">Checking this browser…</p>}
        {device === 'unsupported' && <p className="text-zinc-500">This browser doesn&apos;t support push notifications.</p>}
        {device === 'ios-install' && <p className="text-zinc-500">On iPhone/iPad, tap Share → Add to Home Screen, then open the app from your home screen to enable notifications (iOS 16.4+).</p>}
        {device === 'denied' && <p className="text-zinc-500">Notifications are blocked for this site. Allow them in your browser&apos;s site settings, then reload.</p>}
        {(device === 'off' || device === 'on') && (
          <div className="flex flex-wrap items-center gap-2">
            <span className={device === 'on' ? 'text-emerald-600 dark:text-emerald-400' : 'text-zinc-500'}>
              {device === 'on' ? 'Enabled on this device' : 'Off on this device'}
            </span>
            {device === 'off'
              ? <button type="button" className={primary} disabled={pending} onClick={enable}>Enable notifications</button>
              : <>
                <button type="button" className={button} disabled={pending} onClick={test}>Send test</button>
                <button type="button" className={button} disabled={pending} onClick={disable}>Disable on this device</button>
              </>}
          </div>
        )}
      </div>

      <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); save(); }}>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-0.5 accent-emerald-600" checked={notifyDaily} onChange={(e) => setNotifyDaily(e.target.checked)} />
          <span>
            <span className="font-medium">Daily nudges</span>
            <span className="block text-zinc-500 dark:text-zinc-400">If you haven&apos;t solved yet today: 12 PM, 6 PM, 8 PM, 10 PM, 11 PM and 11:30 PM.</span>
          </span>
        </label>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-0.5 accent-emerald-600" checked={notifyTeam} onChange={(e) => setNotifyTeam(e.target.checked)} />
          <span>
            <span className="font-medium">Teammate nudges</span>
            <span className="block text-zinc-500 dark:text-zinc-400">When a teammate solves and you haven&apos;t yet today. At most once a day, 9 AM–11 PM.</span>
          </span>
        </label>
        <label className="flex flex-col gap-1.5 text-sm font-medium">
          Your timezone
          <select aria-label="Your timezone" value={timezone} onChange={(e) => setTimezone(e.target.value)}
            className="rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm font-normal outline-none focus:border-zinc-500 dark:border-zinc-700 dark:bg-zinc-950">
            {zones.map((zone) => <option key={zone} value={zone}>{zone.replace(/_/g, ' ')}</option>)}
          </select>
          <span className="text-xs font-normal text-zinc-500 dark:text-zinc-400">Defines &quot;today&quot; and the nudge times.</span>
        </label>
        <div><button type="submit" className={primary} disabled={pending}>{pending ? 'Saving…' : 'Save'}</button></div>
      </form>

      {(notifyDaily || notifyTeam) && device === 'off' && (
        <p className="text-xs text-zinc-500">Nudges only arrive on devices where notifications are enabled.</p>
      )}
      {message.error && <p role="alert" className="text-sm text-red-600">{message.error}</p>}
      {message.ok && <p role="status" className="text-sm text-emerald-600 dark:text-emerald-400">{message.ok}</p>}
    </div>
  );
}
