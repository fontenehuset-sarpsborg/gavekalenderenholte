// Read-only calendar feed (webcal) with birthdays, deadlines and buy-by dates.
// Subscribe once on the iPhone; it updates itself. URL: .../functions/v1/calendar?token=XXXX
import { createClient } from 'npm:@supabase/supabase-js@2';
import { computeTasks, occasionsFor, DEFAULT_SETTINGS, todayIn, fmt } from './tasks.js';

const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  auth: { persistSession: false },
});

const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\n/g, '\\n');
const d8 = (iso: string) => iso.replace(/-/g, '');
const next = (iso: string) => { const d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + 1); return fmt(d); };

function event(uid: string, date: string, summary: string, desc: string, alarms: string[]) {
  return [
    'BEGIN:VEVENT', `UID:${uid}@gaveplan`, `DTSTAMP:${new Date().toISOString().replace(/[-:]/g, '').slice(0, 15)}Z`,
    `DTSTART;VALUE=DATE:${d8(date)}`, `DTEND;VALUE=DATE:${d8(next(date))}`,
    `SUMMARY:${esc(summary)}`, `DESCRIPTION:${esc(desc)}`, 'TRANSP:TRANSPARENT',
    ...alarms.flatMap((t) => ['BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${esc(summary)}`, `TRIGGER:${t}`, 'END:VALARM']),
    'END:VEVENT',
  ];
}

Deno.serve(async (req) => {
  const token = new URL(req.url).searchParams.get('token');
  if (!token) return new Response('missing token', { status: 400 });
  const { data: s } = await db.from('settings').select('*').eq('calendar_token', token).maybeSingle();
  if (!s) return new Response('not found', { status: 404 });
  const [{ data: persons }, { data: gifts }] = await Promise.all([
    db.from('persons').select('*').eq('user_id', s.user_id).eq('active', true),
    db.from('gifts').select('*').eq('user_id', s.user_id),
  ]);
  const settings = { ...DEFAULT_SETTINGS, ...s };
  const today = todayIn(s.tz);
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Gaveplan//NO', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
    'X-WR-CALNAME:Gaveplan 🎁', 'X-WR-TIMEZONE:Europe/Oslo', 'REFRESH-INTERVAL;VALUE=DURATION:PT6H', 'X-PUBLISHED-TTL:PT6H'];

  for (const p of persons ?? []) {
    for (const o of occasionsFor(p, today, settings)) {
      if (o.occasion === 'birthday') {
        lines.push(...event(`bday-${p.id}-${o.year}`, fmt(o.date), `🎂 ${p.name} har bursdag`, 'Gaveplan', ['-P60D', '-P30D', '-P7D', 'PT9H']));
      }
      lines.push(...event(`ready-${p.id}-${o.occasion}-${o.year}`, fmt(o.ready_by),
        `🎁 Gave klar: ${p.name} (${o.occasion === 'christmas' ? 'jul' : 'bursdag'})`, 'Siste frist for at gaven skal være klar.', ['-P14D', 'PT9H']));
    }
  }
  for (const t of computeTasks({ persons: persons ?? [], gifts: gifts ?? [], settings, today })) {
    if (t.kind === 'choose') continue; // covered by the "ready" event
    lines.push(...event(`task-${t.key}`, t.due, (t.kind === 'buy' ? '🛒 ' : '📦 ') + t.title, 'Gaveplan-frist', ['-P3D', 'PT9H']));
  }
  lines.push('END:VCALENDAR');
  return new Response(lines.join('\r\n'), {
    headers: { 'Content-Type': 'text/calendar; charset=utf-8', 'Cache-Control': 'max-age=1800' },
  });
});
