// Shared deadline logic. Used by the web app and the reminders edge function.
// All dates are plain calendar dates (YYYY-MM-DD) in the user's local time.

export const STATUS = ['idea', 'locked', 'bought', 'sent', 'given'];
export const STATUS_LABEL = {
  idea: 'Idé', locked: 'Bestemt', bought: 'Kjøpt', sent: 'Sendt', given: 'Gitt',
};
export const OCCASION_LABEL = { christmas: 'Jul', birthday: 'Bursdag', other: 'Annet' };

export const DEFAULT_SETTINGS = {
  christmas_ready_by: '08-31',   // all Christmas gifts done by this date
  birthday_lead_days: 60,        // birthday gifts done this many days before
  birthday_all_by: '06-30',      // ...and all birthdays later in the year done by this date
  choose_lead_days: 30,          // lock in a gift this many days before it must be ready
  ship_days: 14,                 // post far-away gifts this many days before the day
  remind_days: [60, 30, 14, 7, 3, 1],
  badge_window_days: 14,
  plan_from: null,               // YYYY-MM-DD; Christmases whose deadline passed before this are skipped
};

const DAY = 86400000;
export const toDate = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)); };
export const fmt = (d) => d.toISOString().slice(0, 10);
export const addDays = (d, n) => new Date(d.getTime() + n * DAY);
export const diffDays = (a, b) => Math.round((toDate(fmt(a)) - toDate(fmt(b))) / DAY);
export const todayIn = (tz = 'Europe/Oslo') =>
  toDate(new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date()));
const md = (year, mmdd) => toDate(`${year}-${mmdd}`);
const minDate = (...ds) => new Date(Math.min(...ds.filter(Boolean).map((d) => d.getTime())));

const NO_MONTHS = ['jan', 'feb', 'mar', 'apr', 'mai', 'jun', 'jul', 'aug', 'sep', 'okt', 'nov', 'des'];
export const prettyDate = (d) => {
  const x = typeof d === 'string' ? toDate(d) : d;
  return `${x.getUTCDate()}. ${NO_MONTHS[x.getUTCMonth()]}`;
};
export const relDays = (n) => {
  if (n === 0) return 'i dag';
  if (n === 1) return 'i morgen';
  if (n === -1) return 'i går';
  return n > 0 ? `om ${n} dager` : `${-n} dager over fristen`;
};

// Next occurrences of each occasion for a person, relative to today.
export function occasionsFor(person, today, s) {
  const out = [];
  const y = today.getUTCFullYear();
  if (person.gives_christmas) {
    let year = y;
    // A Christmas cycle is "current" until Dec 26.
    if (today > md(y, '12-26')) year = y + 1;
    // When the plan started after this year's "ready by" date, start with next Christmas.
    if (s.plan_from && md(year, s.christmas_ready_by) < toDate(s.plan_from)) year += 1;
    const date = md(year, '12-24');
    out.push({ occasion: 'christmas', year, date, ready_by: minDate(md(year, s.christmas_ready_by), date) });
  }
  if (person.gives_birthday && person.birthday) {
    const mmdd = person.birthday.slice(5);
    let year = y;
    let date = md(year, mmdd === '02-29' ? '02-28' : mmdd);
    if (date < today) { year = y + 1; date = md(year, mmdd === '02-29' ? '02-28' : mmdd); }
    const allBy = md(year, s.birthday_all_by);
    const lead = addDays(date, -s.birthday_lead_days);
    const ready_by = date > allBy ? minDate(allBy, lead) : lead;
    out.push({ occasion: 'birthday', year, date, ready_by });
  }
  return out;
}

// Everything that still needs doing, with a due date. Sorted soonest first.
export function computeTasks({ persons, gifts, settings, today }) {
  const s = { ...DEFAULT_SETTINGS, ...(settings || {}) };
  today = today || todayIn(s.tz);
  const tasks = [];
  for (const p of persons) {
    for (const o of occasionsFor(p, today, s)) {
      const g = gifts.filter((x) => x.person_id === p.id && x.occasion === o.occasion && x.year === o.year);
      const chosen = g.filter((x) => x.status !== 'idea');
      const base = { person_id: p.id, person: p.name, occasion: o.occasion, year: o.year, event_date: fmt(o.date), ready_by: fmt(o.ready_by) };
      if (chosen.length === 0) {
        const due = addDays(o.ready_by, -s.choose_lead_days);
        tasks.push({ ...base, kind: 'choose', due: fmt(due), key: `choose:${p.id}:${o.occasion}:${o.year}`,
          title: `Bestem gave til ${p.name}`, ideas: g.length });
      }
      for (const gift of chosen) {
        if (gift.status === 'locked') {
          const due = gift.buy_by ? toDate(gift.buy_by) : o.ready_by;
          tasks.push({ ...base, kind: 'buy', due: fmt(due), gift_id: gift.id, key: `buy:${gift.id}`,
            title: `Kjøp ${gift.title} til ${p.name}` });
        }
        const needsShip = gift.needs_shipping ?? p.lives_far;
        if (needsShip && (gift.status === 'locked' || gift.status === 'bought')) {
          const due = gift.ship_by ? toDate(gift.ship_by) : addDays(o.date, -s.ship_days);
          if (gift.status === 'bought' || diffDays(due, today) <= 14) {
            tasks.push({ ...base, kind: 'send', due: fmt(due), gift_id: gift.id, key: `send:${gift.id}`,
              title: `Send ${gift.title} til ${p.name}` });
          }
        }
      }
    }
  }
  for (const t of tasks) t.days_left = diffDays(toDate(t.due), today);
  tasks.sort((a, b) => a.days_left - b.days_left);
  return tasks;
}

// Upcoming birthdays/Christmas heads-ups (60, 30, 14, 7 ... days before the day itself).
export function computeHeadsUps({ persons, settings, today }) {
  const s = { ...DEFAULT_SETTINGS, ...(settings || {}) };
  today = today || todayIn(s.tz);
  const out = [];
  for (const p of persons) {
    for (const o of occasionsFor(p, today, s)) {
      if (o.occasion !== 'birthday') continue;
      const n = diffDays(o.date, today);
      if (s.remind_days.includes(n) || n === 0) {
        out.push({ key: `bday:${p.id}:${o.year}:${n}`, person: p.name, days_left: n,
          title: n === 0 ? `${p.name} har bursdag i dag 🎂` : `${p.name} har bursdag ${relDays(n)} (${prettyDate(o.date)})` });
      }
    }
  }
  return out;
}

export function badgeCount(tasks, settings) {
  const w = { ...DEFAULT_SETTINGS, ...(settings || {}) }.badge_window_days;
  return tasks.filter((t) => t.days_left <= w).length;
}

// Should a task trigger a push today? Daily once due/overdue, otherwise on remind days.
export function shouldNotify(task, settings) {
  const s = { ...DEFAULT_SETTINGS, ...(settings || {}) };
  return task.days_left <= 0 || s.remind_days.includes(task.days_left);
}
