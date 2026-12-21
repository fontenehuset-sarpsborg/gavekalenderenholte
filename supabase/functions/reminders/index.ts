// Sends daily push reminders and keeps the app badge up to date.
// Called hourly by pg_cron (header x-cron-secret) or by the app for a test push (Bearer user token).
import webpush from 'npm:web-push@3.6.7';
import { createClient } from 'npm:@supabase/supabase-js@2';
import { computeTasks, computeHeadsUps, badgeCount, shouldNotify, relDays } from './tasks.js';

const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  auth: { persistSession: false },
});
// Keys live in private.app_secrets, read through a service-role-only function.
let secrets: Record<string, string> | null = null;
async function init() {
  if (secrets) return secrets;
  const { data, error } = await db.rpc('get_app_secrets');
  if (error) throw error;
  secrets = data as Record<string, string>;
  webpush.setVapidDetails(secrets.vapid_subject, secrets.vapid_public, secrets.vapid_private);
  return secrets;
}

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, content-type, apikey, x-client-info, x-cron-secret',
};
const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

const localHour = (tz: string) =>
  Number(new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', hour12: false }).format(new Date())) % 24;
const localDate = (tz: string) => new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date());

async function push(sub: any, payload: unknown) {
  try {
    await webpush.sendNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
      JSON.stringify(payload), { TTL: 60 * 60 * 12 });
    return true;
  } catch (e: any) {
    if (e?.statusCode === 404 || e?.statusCode === 410) await db.from('push_subscriptions').delete().eq('id', sub.id);
    console.error('push failed', e?.statusCode, e?.body);
    return false;
  }
}

async function runForUser(userId: string, opts: { force?: boolean; test?: boolean }) {
  const [{ data: settings }, { data: persons }, { data: gifts }, { data: subs }] = await Promise.all([
    db.from('settings').select('*').eq('user_id', userId).maybeSingle(),
    db.from('persons').select('*').eq('user_id', userId).eq('active', true),
    db.from('gifts').select('*').eq('user_id', userId),
    db.from('push_subscriptions').select('*').eq('user_id', userId),
  ]);
  const s = settings ?? {};
  const tz = s.tz ?? 'Europe/Oslo';
  if (!opts.force && localHour(tz) !== (s.notify_hour ?? 9)) return { skipped: 'not notify hour' };
  if (!subs?.length) return { skipped: 'no devices' };

  const tasks = computeTasks({ persons: persons ?? [], gifts: gifts ?? [], settings: s });
  const heads = computeHeadsUps({ persons: persons ?? [], settings: s });
  const badge = badgeCount(tasks, s);
  const today = localDate(tz);

  let messages: { key: string; title: string; body: string; url: string }[] = [];
  if (opts.test) {
    messages.push({ key: `test:${Date.now()}`, title: 'Gaveplan 🎁', body: `Varsler virker! ${tasks.length} ting på lista, ${badge} haster.`, url: './' });
  } else {
    for (const t of tasks.filter((t) => shouldNotify(t, s))) {
      messages.push({ key: t.key, title: t.title, url: `./#/person/${t.person_id}`,
        body: t.days_left < 0 ? `Fristen var for ${-t.days_left} dager siden – gjør det i dag!` : `Frist ${relDays(t.days_left)}.` });
    }
    for (const h of heads) messages.push({ key: h.key, title: h.title, body: 'Har du gaven klar?', url: './' });
    // skip anything already sent today
    const { data: sent } = await db.from('notification_log').select('key').eq('user_id', userId).eq('sent_on', today);
    const done = new Set((sent ?? []).map((r) => r.key));
    messages = messages.filter((m) => !done.has(m.key));
    // bundle into one push if there are many
    if (messages.length > 3) {
      const keys = messages.map((m) => m.key);
      messages = [{ key: keys.join('|'), title: `${messages.length} gaveting å gjøre`,
        body: messages.slice(0, 4).map((m) => '• ' + m.title).join('\n'), url: './' }];
    }
  }

  let ok = 0;
  for (const m of messages) {
    for (const sub of subs) if (await push(sub, { ...m, badge })) ok++;
    if (!opts.test) {
      const rows = m.key.split('|').map((key) => ({ user_id: userId, key, sent_on: today }));
      await db.from('notification_log').upsert(rows, { ignoreDuplicates: true });
    }
  }
  // silent badge refresh even when there's nothing new to say
  if (messages.length === 0) for (const sub of subs) await push(sub, { badgeOnly: true, badge });
  return { sent: ok, messages: messages.length, badge };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  const sec = await init();
  const cron = req.headers.get('x-cron-secret');
  if (cron && cron === sec.cron_secret) {
    const { data: users } = await db.from('settings').select('user_id');
    const results: Record<string, unknown> = {};
    for (const u of users ?? []) results[u.user_id] = await runForUser(u.user_id, {});
    return json(results);
  }
  const token = (req.headers.get('authorization') ?? '').replace('Bearer ', '');
  const { data: { user } } = await db.auth.getUser(token);
  if (!user) return json({ error: 'unauthorized' }, 401);
  const body = await req.json().catch(() => ({}));
  return json(await runForUser(user.id, { force: true, test: body.test !== false }));
});
