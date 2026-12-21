import {
  computeTasks, computeHeadsUps, badgeCount, occasionsFor, DEFAULT_SETTINGS, STATUS, STATUS_LABEL,
  OCCASION_LABEL, todayIn, fmt, toDate, addDays, prettyDate, relDays, diffDays,
} from './tasks.js';

const cfg = window.GAVEPLAN_CONFIG;
const sb = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseKey, {
  auth: { persistSession: true, autoRefreshToken: true, storageKey: 'gaveplan-auth' },
});

const $ = (s, el = document) => el.querySelector(s);
const view = $('#view');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const kr = (n) => (n == null || n === '' ? '' : `${Number(n).toLocaleString('nb-NO')} kr`);
const isStandalone = () => window.navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
const isIOS = () => /iphone|ipad|ipod/i.test(navigator.userAgent);

let state = { user: null, settings: null, persons: [], gifts: [] };

function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(toast._t); toast._t = setTimeout(() => (t.hidden = true), 2200);
}

// ---------- data ----------
async function load() {
  const [s, p, g] = await Promise.all([
    sb.from('settings').select('*').maybeSingle(),
    sb.from('persons').select('*').eq('active', true).order('name'),
    sb.from('gifts').select('*').order('created_at'),
  ]);
  if (!s.data) {
    const ins = await sb.from('settings').insert({}).select().single();
    state.settings = ins.data;
  } else state.settings = s.data;
  state.persons = p.data || [];
  state.gifts = g.data || [];
  updateBadge();
}
const S = () => ({ ...DEFAULT_SETTINGS, ...(state.settings || {}) });
const tasks = () => computeTasks({ persons: state.persons, gifts: state.gifts, settings: S() });

function updateBadge() {
  const n = badgeCount(tasks(), S());
  if ('setAppBadge' in navigator) (n ? navigator.setAppBadge(n) : navigator.clearAppBadge()).catch(() => {});
}

// ---------- routing ----------
const routes = [
  [/^#?\/?$/, home, 'home'],
  [/^#\/persons$/, personsView, 'persons'],
  [/^#\/person\/new$/, () => personEdit(null), 'persons'],
  [/^#\/person\/([\w-]+)\/edit$/, (id) => personEdit(id), 'persons'],
  [/^#\/person\/([\w-]+)$/, personView, 'persons'],
  [/^#\/settings$/, settingsView, 'settings'],
];
async function render() {
  if (!state.user) return loginView();
  $('#tabs').hidden = false;
  const h = location.hash || '#/';
  for (const [re, fn, tab] of routes) {
    const m = h.match(re);
    if (m) {
      document.querySelectorAll('#tabs a').forEach((a) => a.classList.toggle('on', a.dataset.tab === tab));
      $('#back').hidden = !/person\//.test(h);
      await fn(...m.slice(1));
      return;
    }
  }
  location.hash = '#/';
}
$('#back').onclick = () => history.length > 1 ? history.back() : (location.hash = '#/persons');
window.addEventListener('hashchange', () => { render(); scrollTo(0, 0); });

function setTitle(t) { $('#title').textContent = t; document.title = t === 'Gaveplan' ? t : `${t} · Gaveplan`; }

function duePill(days) {
  const cls = days < 0 ? 'late' : days <= 14 ? 'soon' : 'ok';
  return `<span class="pill ${cls}">${relDays(days)}</span>`;
}
const KIND_ICON = { choose: '💡', buy: '🛒', send: '📦' };

// ---------- views ----------
function loginView() {
  $('#tabs').hidden = true; setTitle('Gaveplan');
  view.innerHTML = `
    <div class="card" style="margin-top:20px">
      <p class="title">Logg inn</p>
      <p class="muted small">Første gang? Skriv e-post og et passord og trykk «Lag konto».</p>
      <label>E-post</label><input id="em" type="email" autocomplete="username" inputmode="email">
      <label>Passord</label><input id="pw" type="password" autocomplete="current-password">
      <div class="actions"><button id="in">Logg inn</button><button id="up" class="soft">Lag konto</button></div>
      <p id="msg" class="small muted"></p>
    </div>`;
  const creds = () => ({ email: $('#em').value.trim(), password: $('#pw').value });
  $('#in').onclick = async () => {
    const { error } = await sb.auth.signInWithPassword(creds());
    $('#msg').textContent = error ? `Feil: ${error.message}` : '';
  };
  $('#up').onclick = async () => {
    const { data, error } = await sb.auth.signUp(creds());
    $('#msg').textContent = error ? `Feil: ${error.message}`
      : data.session ? '' : 'Konto laget. Sjekk e-posten din for å bekrefte, og logg så inn.';
  };
}

async function home() {
  setTitle('Gaveplan');
  const ts = tasks();
  const today = todayIn(S().tz);
  const late = ts.filter((t) => t.days_left < 0);
  const soon = ts.filter((t) => t.days_left >= 0 && t.days_left <= S().badge_window_days);
  const later = ts.filter((t) => t.days_left > S().badge_window_days);
  const heads = computeHeadsUps({ persons: state.persons, settings: S() });

  // upcoming occasions next 90 days
  const upcoming = state.persons.flatMap((p) => occasionsFor(p, today, S()).map((o) => ({ p, o })))
    .filter(({ o }) => diffDays(o.date, today) <= 90).sort((a, b) => a.o.date - b.o.date);

  const xmasYear = occasionsFor({ gives_christmas: true }, today, S())[0].year;
  const xmasPeople = state.persons.filter((p) => p.gives_christmas);
  const xmasDone = xmasPeople.filter((p) => state.gifts.some((g) => g.person_id === p.id && g.occasion === 'christmas' && g.year === xmasYear && ['bought', 'sent', 'given'].includes(g.status)));
  const xmasLocked = xmasPeople.filter((p) => state.gifts.some((g) => g.person_id === p.id && g.occasion === 'christmas' && g.year === xmasYear && g.status !== 'idea'));

  const taskCard = (t) => `
    <a class="card" href="#/person/${t.person_id}">
      <div class="row"><div style="font-size:22px">${KIND_ICON[t.kind]}</div>
        <div class="grow"><div class="title ellipsis">${esc(t.title)}</div>
          <div class="small muted">${OCCASION_LABEL[t.occasion]} ${t.year} · frist ${prettyDate(t.due)}${t.kind === 'choose' && t.ideas ? ` · ${t.ideas} idé${t.ideas > 1 ? 'er' : ''}` : ''}</div></div>
        ${duePill(t.days_left)}</div></a>`;

  view.innerHTML = `
    ${pushNotice()}
    <div class="summary">
      <div class="card"><b>${late.length}</b><span>over frist</span></div>
      <div class="card"><b>${soon.length}</b><span>neste ${S().badge_window_days} dager</span></div>
      <div class="card"><b>${xmasDone.length}/${xmasPeople.length}</b><span>julegaver kjøpt</span></div>
    </div>
    ${xmasPeople.length ? `<p class="small muted center">Jul ${xmasYear}: ${xmasLocked.length} av ${xmasPeople.length} bestemt · alt klart innen ${prettyDate(`${xmasYear}-${S().christmas_ready_by}`)}</p>` : ''}
    ${heads.length ? `<h2>I dag</h2>${heads.map((h) => `<div class="card">🎂 ${esc(h.title)}</div>`).join('')}` : ''}
    ${late.length ? `<h2>Over fristen</h2>${late.map(taskCard).join('')}` : ''}
    ${soon.length ? `<h2>Snart</h2>${soon.map(taskCard).join('')}` : ''}
    ${upcoming.length ? `<h2>Neste 90 dager</h2>${upcoming.map(({ p, o }) => `
      <a class="card" href="#/person/${p.id}"><div class="row">
        <div style="font-size:22px">${o.occasion === 'christmas' ? '🎄' : '🎂'}</div>
        <div class="grow"><div class="title">${esc(p.name)}</div><div class="small muted">${OCCASION_LABEL[o.occasion]} ${prettyDate(o.date)}</div></div>
        <span class="pill">${relDays(diffDays(o.date, today))}</span></div></a>`).join('')}` : ''}
    ${later.length ? `<h2>Senere</h2>${later.slice(0, 30).map(taskCard).join('')}` : ''}
    ${!ts.length && !state.persons.length ? `<div class="empty"><div class="big">🎁</div><p>Ingen personer ennå.</p>
      <p class="small">Legg dem inn her, eller bare fortell Claude om dem.</p><a class="btn" href="#/person/new">Legg til person</a></div>` : ''}
    ${!ts.length && state.persons.length ? `<div class="empty"><div class="big">✨</div><p>Alt er i rute. Godt jobba!</p></div>` : ''}`;
}

function pushNotice() {
  if (localStorage.getItem('gp-push') === 'on') return '';
  if (isIOS() && !isStandalone()) return `<div class="card notice small"><b>Legg appen på hjemskjermen</b> for å få varsler og tall på ikonet:
    <ol class="steps"><li>Trykk Del-knappen <b>⬆︎</b> i Safari</li><li>Velg <b>Legg til på Hjem-skjerm</b></li><li>Åpne Gaveplan fra hjemskjermen og slå på varsler under Innstillinger</li></ol></div>`;
  return `<div class="card notice small row"><div class="grow">Varsler er ikke slått på ennå.</div><a class="btn" href="#/settings" style="padding:7px 12px">Slå på</a></div>`;
}

async function personsView() {
  setTitle('Personer');
  const ts = tasks();
  const year = todayIn(S().tz).getUTCFullYear();
  view.innerHTML = `
    <div class="actions" style="margin:4px 0 14px"><a class="btn" href="#/person/new">+ Ny person</a></div>
    ${state.persons.length ? state.persons.map((p) => {
      const open = ts.filter((t) => t.person_id === p.id);
      const worst = open[0];
      const tags = [p.gives_christmas && '🎄', p.gives_birthday && p.birthday && `🎂 ${prettyDate(p.birthday)}`, (p.delivery === 'post' || p.lives_far) && '📦', p.delivery === 'drive' && '🚗'].filter(Boolean).join(' · ');
      return `<a class="card" href="#/person/${p.id}"><div class="row">
        <div class="grow"><div class="title">${esc(p.name)}</div><div class="small muted ellipsis">${esc(p.relation || '')}${p.relation && tags ? ' · ' : ''}${tags}</div></div>
        ${worst ? duePill(worst.days_left) : '<span class="pill ok">✓</span>'}</div></a>`;
    }).join('') : `<div class="empty"><div class="big">👥</div><p>Ingen personer ennå.</p></div>`}`;
}

async function personView(id) {
  const p = state.persons.find((x) => x.id === id);
  if (!p) { location.hash = '#/persons'; return; }
  setTitle(p.name);
  const today = todayIn(S().tz);
  const occ = occasionsFor(p, today, S());
  const ts = tasks().filter((t) => t.person_id === id);
  const gifts = state.gifts.filter((g) => g.person_id === id);
  const current = new Set(occ.map((o) => `${o.occasion}:${o.year}`));
  const groups = {};
  for (const g of gifts) (groups[`${g.occasion}:${g.year}`] ||= []).push(g);
  for (const o of occ) groups[`${o.occasion}:${o.year}`] ||= [];
  const keys = Object.keys(groups).sort((a, b) => (current.has(b) - current.has(a)) || b.split(':')[1] - a.split(':')[1]);

  const field = (label, val) => val ? `<div style="margin-top:8px"><div class="small muted">${label}</div><div>${esc(val).replace(/\n/g, '<br>')}</div></div>` : '';
  view.innerHTML = `
    <div class="card">
      <div class="row"><div class="grow muted small">${esc(p.relation || '')}</div><a class="small" href="#/person/${id}/edit">Rediger</a></div>
      ${p.interests?.length ? `<div class="chips">${p.interests.map((i) => `<span class="chip">${esc(i)}</span>`).join('')}</div>` : ''}
      ${field('Liker', p.likes)}${field('Liker ikke', p.dislikes)}${field('Størrelser', p.sizes)}
      ${field('Tidligere gaver', p.past_gifts)}${field('Notater', p.notes)}
      <div class="small muted" style="margin-top:10px">
        ${p.gives_christmas ? `🎄 Jul${p.budget_christmas ? ' · ' + kr(p.budget_christmas) : ''}<br>` : ''}
        ${p.gives_birthday && p.birthday ? `🎂 Bursdag ${prettyDate(p.birthday)}${p.budget_birthday ? ' · ' + kr(p.budget_birthday) : ''}<br>` : ''}
        ${p.birthday_note ? `ℹ️ ${esc(p.birthday_note)}<br>` : ''}
        ${p.delivery === 'post' || p.lives_far ? `📦 Sendes i posten${p.address ? ': ' + esc(p.address) : ''}` : p.delivery === 'drive' ? `🚗 Kjøres${p.address ? ': ' + esc(p.address) : ''}` : p.address ? `🏠 ${esc(p.address)}` : ''}
      </div>
    </div>
    ${ts.length ? `<h2>Å gjøre</h2>${ts.map((t) => `<div class="card row"><div style="font-size:20px">${KIND_ICON[t.kind]}</div><div class="grow">${esc(t.title)}<div class="small muted">frist ${prettyDate(t.due)}</div></div>${duePill(t.days_left)}</div>`).join('')}` : ''}
    ${keys.map((k) => {
      const [oc, yr] = k.split(':'); const o = occ.find((x) => x.occasion === oc && String(x.year) === yr);
      const budget = oc === 'christmas' ? p.budget_christmas : oc === 'birthday' ? p.budget_birthday : null;
      const spent = groups[k].filter((g) => g.status !== 'idea').reduce((s, g) => s + (Number(g.price) || 0), 0);
      return `<h2>${OCCASION_LABEL[oc]} ${yr}${o ? ` · klar innen ${prettyDate(o.ready_by)}` : ''}</h2>
        ${budget ? `<p class="small muted" style="margin:-4px 4px 8px">Budsjett ${kr(budget)} · brukt ${kr(spent) || '0 kr'}</p>` : ''}
        ${groups[k].map(giftCard).join('') || '<p class="small muted" style="margin:0 4px 8px">Ingen ideer ennå.</p>'}
        <button class="soft small" data-add="${k}">+ Gaveidé</button>`;
    }).join('')}
    ${!keys.length ? '<p class="muted small">Slå på jul eller bursdag under «Rediger» for å planlegge gaver.</p>' : ''}
    <div style="margin-top:24px"><button class="soft small" data-add="other:${today.getUTCFullYear()}">+ Gave til annen anledning</button></div>`;

  view.querySelectorAll('[data-add]').forEach((b) => (b.onclick = () => giftDialog({ person: p, key: b.dataset.add })));
  view.querySelectorAll('[data-gift]').forEach((el) => wireGift(el, p));
}

function giftCard(g) {
  const nxt = { idea: ['locked', 'Bestem denne'], locked: ['bought', 'Kjøpt ✓'], bought: ['sent', 'Sendt ✓'], sent: ['given', 'Gitt ✓'] }[g.status];
  return `<div class="card" data-gift="${g.id}">
    <div class="row"><div class="grow"><div class="title">${esc(g.title)}</div>
      <div class="small muted">${[g.price && kr(g.price), g.where_to_buy, g.buy_by && g.status === 'locked' && `kjøp innen ${prettyDate(g.buy_by)}`].filter(Boolean).map(esc).join(' · ')}</div></div>
      <span class="pill st-${g.status}">${STATUS_LABEL[g.status]}</span></div>
    ${g.description ? `<div class="small" style="margin-top:6px">${esc(g.description)}</div>` : ''}
    ${g.link ? `<div class="small ellipsis" style="margin-top:4px"><a href="${esc(g.link)}" target="_blank" rel="noopener">${esc(g.link)}</a></div>` : ''}
    <div class="actions">
      ${nxt ? `<button class="small" data-act="next" data-to="${nxt[0]}">${nxt[1]}</button>` : ''}
      ${g.status === 'locked' && g.buy_by ? '<button class="small soft" data-act="ics">📅 I kalender</button>' : ''}
      <button class="small ghost" data-act="edit">Endre</button>
    </div></div>`;
}

function wireGift(el, p) {
  const g = state.gifts.find((x) => x.id === el.dataset.gift);
  el.querySelectorAll('[data-act]').forEach((b) => (b.onclick = async () => {
    const act = b.dataset.act;
    if (act === 'edit') return giftDialog({ person: p, gift: g });
    if (act === 'ics') return downloadIcs(g, p);
    if (act === 'next') {
      const to = b.dataset.to;
      if (to === 'locked') return lockDialog(g, p);
      if (to === 'sent' && !(g.needs_shipping ?? p.lives_far)) return saveGift(g.id, { status: 'given' }, 'Markert som gitt 🎉');
      return saveGift(g.id, { status: to }, `${STATUS_LABEL[to]} ✓`);
    }
  }));
}

async function saveGift(id, patch, msg) {
  const { error } = await sb.from('gifts').update(patch).eq('id', id);
  if (error) return toast('Feil: ' + error.message);
  await load(); toast(msg || 'Lagret'); render();
}

function occFor(p, oc, yr) {
  return occasionsFor(p, todayIn(S().tz), S()).find((o) => o.occasion === oc && o.year === Number(yr));
}

// Lock in a gift: set the purchase plan (buy-by date) and offer to put it in the calendar.
function lockDialog(g, p) {
  const o = occFor(p, g.occasion, g.year);
  const today = todayIn(S().tz);
  const ready = o ? o.ready_by : addDays(today, 30);
  const ship = g.needs_shipping ?? p.lives_far;
  let suggested = ship ? addDays(ready, -7) : ready;
  if (suggested < today) suggested = addDays(today, 3);
  const d = dialog(`
    <p class="title">Bestem: ${esc(g.title)}</p>
    <p class="small muted">Lag en kjøpsplan. Du får varsel hver dag fra fristen til gaven er kjøpt.</p>
    <label>Kjøp innen</label><input type="date" id="bb" value="${fmt(suggested)}">
    <label class="check"><input type="checkbox" id="ns" ${ship ? 'checked' : ''}> Må sendes i posten</label>
    <div id="sbw" ${ship ? '' : 'hidden'}><label>Send innen</label><input type="date" id="sb" value="${o ? fmt(addDays(o.date, -S().ship_days)) : ''}"></div>
    <label class="check"><input type="checkbox" id="cal" checked> Legg kjøpsfristen i kalenderen</label>
    <div class="actions"><button id="ok">Bestem gave</button><button class="ghost" id="cancel">Avbryt</button></div>`);
  $('#ns', d).onchange = (e) => ($('#sbw', d).hidden = !e.target.checked);
  $('#cancel', d).onclick = () => d.close();
  $('#ok', d).onclick = async () => {
    const patch = { status: 'locked', buy_by: $('#bb', d).value || null, needs_shipping: $('#ns', d).checked,
      ship_by: $('#ns', d).checked ? ($('#sb', d).value || null) : null };
    const wantCal = $('#cal', d).checked;
    d.close();
    await saveGift(g.id, patch, 'Gave bestemt 🎁');
    if (wantCal && patch.buy_by) downloadIcs({ ...g, ...patch }, p);
  };
}

function giftDialog({ person: p, gift: g, key }) {
  const [oc, yr] = g ? [g.occasion, g.year] : key.split(':');
  const d = dialog(`
    <p class="title">${g ? 'Endre gave' : 'Ny gaveidé'} · ${esc(p.name)}</p>
    <label>Hva</label><input id="t" value="${esc(g?.title)}" placeholder="F.eks. keramikkurs">
    <label>Beskrivelse</label><textarea id="ds">${esc(g?.description)}</textarea>
    <div class="two"><div><label>Pris (kr)</label><input id="pr" type="number" inputmode="numeric" value="${esc(g?.price)}"></div>
      <div><label>Anledning</label><select id="oc">${Object.entries(OCCASION_LABEL).map(([k, v]) => `<option value="${k}" ${k === oc ? 'selected' : ''}>${v}</option>`).join('')}</select></div></div>
    <div class="two"><div><label>År</label><input id="yr" type="number" value="${esc(yr)}"></div>
      <div><label>Status</label><select id="st">${STATUS.map((s) => `<option value="${s}" ${s === (g?.status || 'idea') ? 'selected' : ''}>${STATUS_LABEL[s]}</option>`).join('')}</select></div></div>
    <label>Hvor kjøpe</label><input id="wb" value="${esc(g?.where_to_buy)}">
    <label>Lenke</label><input id="ln" type="url" value="${esc(g?.link)}">
    ${g ? `<label>Kjøp innen</label><input id="bb" type="date" value="${esc(g.buy_by)}">
      <label>Hvordan ble den tatt imot?</label><textarea id="re">${esc(g.reaction)}</textarea>` : ''}
    <div class="actions"><button id="ok">Lagre</button><button class="ghost" id="cancel">Avbryt</button>
      ${g ? '<button class="danger" id="del" style="margin-left:auto">Slett</button>' : ''}</div>`);
  $('#cancel', d).onclick = () => d.close();
  if (g) $('#del', d).onclick = async () => { if (!confirm('Slette denne gaven?')) return; await sb.from('gifts').delete().eq('id', g.id); d.close(); await load(); render(); };
  $('#ok', d).onclick = async () => {
    const row = { person_id: p.id, title: $('#t', d).value.trim(), description: $('#ds', d).value.trim() || null,
      price: $('#pr', d).value ? Number($('#pr', d).value) : null, occasion: $('#oc', d).value, year: Number($('#yr', d).value),
      status: $('#st', d).value, where_to_buy: $('#wb', d).value.trim() || null, link: $('#ln', d).value.trim() || null };
    if (g) { row.buy_by = $('#bb', d).value || null; row.reaction = $('#re', d).value.trim() || null; }
    if (!row.title) return toast('Skriv hva gaven er');
    const { error } = g ? await sb.from('gifts').update(row).eq('id', g.id) : await sb.from('gifts').insert(row);
    if (error) return toast('Feil: ' + error.message);
    d.close(); await load(); toast('Lagret'); render();
  };
}

async function personEdit(id) {
  const p = id ? state.persons.find((x) => x.id === id) : {};
  if (id && !p) { location.hash = '#/persons'; return; }
  setTitle(id ? 'Rediger' : 'Ny person');
  view.innerHTML = `<div class="card">
    <label>Navn</label><input id="nm" value="${esc(p.name)}">
    <label>Relasjon</label><input id="rl" value="${esc(p.relation)}" placeholder="F.eks. tante, kollega">
    <label class="check"><input type="checkbox" id="gc" ${p.gives_christmas ?? true ? 'checked' : ''}> Gir julegave</label>
    <label class="check"><input type="checkbox" id="gb" ${p.gives_birthday ? 'checked' : ''}> Gir bursdagsgave</label>
    <div class="two"><div><label>Bursdag</label><input id="bd" type="date" value="${esc(p.birthday)}"></div>
      <div><label>Budsjett jul</label><input id="bc" type="number" inputmode="numeric" value="${esc(p.budget_christmas)}"></div></div>
    <label>Budsjett bursdag</label><input id="bbd" type="number" inputmode="numeric" value="${esc(p.budget_birthday)}">
    <label>Bursdag – notat (hvis datoen er usikker)</label><input id="bn" value="${esc(p.birthday_note)}" placeholder="F.eks. ca. 12. jan, sjekk">
    <label>Levering</label><select id="dv">${[['', '–'], ['post', 'Post (sendes)'], ['drive', 'Kjøre'], ['hand', 'Gi selv']].map(([k, v]) => `<option value="${k}" ${k === (p.delivery || '') ? 'selected' : ''}>${v}</option>`).join('')}</select>
    <label>Adresse</label><textarea id="ad" style="min-height:52px">${esc(p.address)}</textarea>
    <label>Interesser (komma mellom)</label><input id="in" value="${esc((p.interests || []).join(', '))}">
    <label>Liker</label><textarea id="lk">${esc(p.likes)}</textarea>
    <label>Liker ikke</label><textarea id="dl">${esc(p.dislikes)}</textarea>
    <label>Størrelser</label><input id="sz" value="${esc(p.sizes)}">
    <label>Tidligere gaver og hvordan de ble tatt imot</label><textarea id="pg">${esc(p.past_gifts)}</textarea>
    <label>Notater</label><textarea id="nt">${esc(p.notes)}</textarea>
    <div class="actions"><button id="ok">Lagre</button>${id ? '<button class="danger" id="del" style="margin-left:auto">Fjern person</button>' : ''}</div></div>`;
  const v = (s) => $(s).value.trim() || null;
  $('#ok').onclick = async () => {
    const row = { name: v('#nm'), relation: v('#rl'), gives_christmas: $('#gc').checked, gives_birthday: $('#gb').checked,
      birthday: v('#bd'), birthday_note: v('#bn'), budget_christmas: v('#bc'), budget_birthday: v('#bbd'),
      delivery: $('#dv').value || null, lives_far: $('#dv').value === 'post', address: v('#ad'),
      interests: ($('#in').value || '').split(',').map((s) => s.trim()).filter(Boolean), likes: v('#lk'), dislikes: v('#dl'),
      sizes: v('#sz'), past_gifts: v('#pg'), notes: v('#nt') };
    if (!row.name) return toast('Skriv et navn');
    const res = id ? await sb.from('persons').update(row).eq('id', id).select().single() : await sb.from('persons').insert(row).select().single();
    if (res.error) return toast('Feil: ' + res.error.message);
    await load(); toast('Lagret'); location.hash = `#/person/${res.data.id}`;
  };
  if (id) $('#del').onclick = async () => {
    if (!confirm(`Fjerne ${p.name} fra lista?`)) return;
    await sb.from('persons').update({ active: false }).eq('id', id); await load(); location.hash = '#/persons';
  };
}

async function settingsView() {
  setTitle('Innstillinger');
  const s = S();
  const feed = `${cfg.supabaseUrl}/functions/v1/calendar?token=${state.settings?.calendar_token}`;
  const webcal = feed.replace(/^https:/, 'webcal:');
  const pushOn = localStorage.getItem('gp-push') === 'on' && Notification?.permission === 'granted';
  view.innerHTML = `
    <h2>Varsler</h2>
    <div class="card">
      ${isIOS() && !isStandalone() ? '<p class="small">På iPhone må appen ligge på hjemskjermen før varsler kan slås på (Del → Legg til på Hjem-skjerm).</p>' : ''}
      <p class="small muted">${pushOn ? 'Varsler er på for denne enheten.' : 'Varsler er av på denne enheten.'} Du får varsel kl. ${String(s.notify_hour).padStart(2, '0')}:00 hver dag det er noe som haster – og hver dag fra en frist går ut til det er gjort.</p>
      <div class="actions"><button id="pushOn">${pushOn ? 'Koble til på nytt' : 'Slå på varsler'}</button><button class="soft" id="pushTest">Send testvarsel</button></div>
    </div>
    <h2>Kalender</h2>
    <div class="card"><p class="small">Abonner på Gaveplan-kalenderen. Bursdager, «gave klar»-frister og kjøpsfrister dukker opp i iPhone-kalenderen med påminnelser, og oppdaterer seg selv.</p>
      <div class="actions"><a class="btn" href="${webcal}">📅 Abonner i Kalender</a><button class="soft" id="copyFeed">Kopier lenke</button></div></div>
    <h2>Frister</h2>
    <div class="card">
      <div class="two"><div><label>Julegaver klare innen (MM-DD)</label><input id="cr" value="${esc(s.christmas_ready_by)}"></div>
        <div><label>Bursdager senest (MM-DD)</label><input id="ba" value="${esc(s.birthday_all_by)}"></div></div>
      <div class="two"><div><label>Bursdagsgave klar dager før</label><input id="bl" type="number" value="${s.birthday_lead_days}"></div>
        <div><label>Bestem gave dager før klar-frist</label><input id="cl" type="number" value="${s.choose_lead_days}"></div></div>
      <div class="two"><div><label>Send i posten dager før</label><input id="sd" type="number" value="${s.ship_days}"></div>
        <div><label>Varselstime (0–23)</label><input id="nh" type="number" min="0" max="23" value="${s.notify_hour}"></div></div>
      <label>Påminn så mange dager før (komma)</label><input id="rd" value="${s.remind_days.join(', ')}">
      <label>Tall på ikonet: frister innen dager</label><input id="bw" type="number" value="${s.badge_window_days}">
    </div>
    <h2>Meg som giver</h2>
    <div class="card"><p class="small muted">Hva liker du å gi, hva kan du lage selv, hva har du tilgang til? Claude bruker dette når dere finner på gaver.</p>
      <textarea id="gp" style="min-height:110px">${esc(s.giver_profile)}</textarea></div>
    <div class="actions"><button id="save">Lagre innstillinger</button></div>
    <h2>Konto</h2>
    <div class="card row"><div class="grow small muted">${esc(state.user.email)}</div><button class="ghost" id="out">Logg ut</button></div>`;

  $('#copyFeed').onclick = async () => { await navigator.clipboard.writeText(feed); toast('Lenke kopiert'); };
  $('#pushOn').onclick = enablePush;
  $('#pushTest').onclick = testPush;
  $('#out').onclick = async () => { await sb.auth.signOut(); };
  $('#save').onclick = async () => {
    const num = (s) => Number($(s).value);
    const patch = { christmas_ready_by: $('#cr').value.trim(), birthday_all_by: $('#ba').value.trim(), birthday_lead_days: num('#bl'),
      choose_lead_days: num('#cl'), ship_days: num('#sd'), notify_hour: num('#nh'), badge_window_days: num('#bw'),
      remind_days: $('#rd').value.split(',').map((x) => Number(x.trim())).filter((x) => Number.isFinite(x)),
      giver_profile: $('#gp').value.trim() || null };
    if (!/^\d\d-\d\d$/.test(patch.christmas_ready_by) || !/^\d\d-\d\d$/.test(patch.birthday_all_by)) return toast('Datoer må skrives som MM-DD');
    const { error } = await sb.from('settings').update(patch).eq('user_id', state.user.id);
    if (error) return toast('Feil: ' + error.message);
    await load(); toast('Lagret');
  };
}

// ---------- push ----------
const b64ToBytes = (b64) => {
  const pad = '='.repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
};
async function enablePush() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
    return toast(isIOS() ? 'Åpne appen fra hjemskjermen først' : 'Denne nettleseren støtter ikke varsler');
  }
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') return toast('Varsler ble ikke tillatt');
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(cfg.vapidPublicKey) });
  const j = sub.toJSON();
  const { error } = await sb.from('push_subscriptions').upsert({ endpoint: j.endpoint, p256dh: j.keys.p256dh, auth: j.keys.auth,
    device: navigator.userAgent.slice(0, 120) }, { onConflict: 'endpoint' });
  if (error) return toast('Feil: ' + error.message);
  localStorage.setItem('gp-push', 'on');
  toast('Varsler er på 🔔'); render();
}
async function testPush() {
  const { data: { session } } = await sb.auth.getSession();
  const r = await fetch(`${cfg.supabaseUrl}/functions/v1/reminders`, { method: 'POST',
    headers: { Authorization: `Bearer ${session.access_token}`, apikey: cfg.supabaseKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ test: true }) });
  const j = await r.json().catch(() => ({}));
  toast(j.sent ? 'Testvarsel sendt' : j.skipped === 'no devices' ? 'Slå på varsler først' : 'Kunne ikke sende varsel');
}

// ---------- calendar (.ics for a single buy-by date) ----------
function downloadIcs(g, p) {
  const d = g.buy_by.replace(/-/g, '');
  const end = fmt(addDays(toDate(g.buy_by), 1)).replace(/-/g, '');
  const stamp = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15) + 'Z';
  const txt = (s) => String(s).replace(/[\\;,]/g, (c) => '\\' + c).replace(/\n/g, '\\n');
  const summary = `🛒 Kjøp ${g.title} til ${p.name}`;
  const ics = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Gaveplan//NO', 'BEGIN:VEVENT', `UID:buy-${g.id}@gaveplan`, `DTSTAMP:${stamp}`,
    `DTSTART;VALUE=DATE:${d}`, `DTEND;VALUE=DATE:${end}`, `SUMMARY:${txt(summary)}`,
    `DESCRIPTION:${txt([g.where_to_buy, g.link, g.price && kr(g.price)].filter(Boolean).join('\n'))}`,
    'BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${txt(summary)}`, 'TRIGGER:-P3D', 'END:VALARM',
    'BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${txt(summary)}`, 'TRIGGER:PT9H', 'END:VALARM',
    'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
  const url = URL.createObjectURL(new Blob([ics], { type: 'text/calendar' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: `kjop-${p.name}.ics` });
  document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 5000);
}

// ---------- dialog helper ----------
function dialog(html) {
  const d = document.createElement('dialog');
  d.innerHTML = html; document.body.append(d);
  d.addEventListener('close', () => d.remove());
  d.showModal(); return d;
}

// ---------- boot ----------
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');

let channel;
function subscribeRealtime() {
  channel?.unsubscribe();
  channel = sb.channel('gaveplan')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'persons' }, refresh)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'gifts' }, refresh)
    .subscribe();
}
let refreshT;
function refresh() {
  clearTimeout(refreshT);
  refreshT = setTimeout(async () => {
    if (document.querySelector('dialog[open]') || /\/edit$|\/new$/.test(location.hash)) { await load(); return; }
    await load(); render();
  }, 400);
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && state.user) refresh(); });

sb.auth.onAuthStateChange(async (_e, session) => {
  const was = state.user?.id;
  state.user = session?.user || null;
  if (state.user && state.user.id !== was) { await load(); subscribeRealtime(); render(); }
  if (!state.user) { channel?.unsubscribe(); render(); }
});
