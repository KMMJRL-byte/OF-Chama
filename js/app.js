import { createApi } from './api.js';
import { splitMessages, parseSms, matchMember } from './parser.js';

// ---------- small helpers ----------
const $ = (sel, root = document) => root.querySelector(sel);
const app = () => $('#app');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const kes = (n) => 'KES ' + Number(n || 0).toLocaleString('en-KE', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
const fmtDate = (d) => d ? new Date(d + (d.length === 10 ? 'T00:00:00' : '')).toLocaleDateString('en-KE', { day: 'numeric', month: 'short', year: 'numeric' }) : '';
const month = (d) => new Date(d + 'T00:00:00').toLocaleDateString('en-KE', { month: 'short', year: 'numeric' });
const todayIso = () => new Date(Date.now() + 3 * 3600e3).toISOString().slice(0, 10); // Kenya time
const CHANNELS = { mpesa: 'M-Pesa', bank: 'Bank transfer', cash: 'Cash deposit', other: 'Other' };
const ROLES = { member: 'Member', treasurer: 'Treasurer', secretary: 'Secretary', chair: 'Chair' };

let api = null;
let me = null;
let settings = null;
const isOfficial = () => me && ['treasurer', 'secretary', 'chair'].includes(me.role);
const isTreasurer = () => me && me.role === 'treasurer';
const canWaive = () => me && ['chair', 'secretary'].includes(me.role);

function toast(msg, bad = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'toast show' + (bad ? ' bad' : '');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => (t.className = 'toast'), 3500);
}

function render(html) { app().innerHTML = html; window.scrollTo(0, 0); }
function loading() { render('<p class="muted center pad">Loading…</p>'); }

function downloadCsv(name, rows) {
  const csv = rows.map((r) => r.map((v) => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',')).join('\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
  a.download = name;
  a.click();
}

// ---------- navigation ----------
function nav() {
  const tabs = [['#/home', 'Home'], ['#/statement', 'Statement']];
  if (isOfficial()) tabs.push(['#/members', 'Members'], ['#/arrears', 'Arrears']);
  if (isTreasurer()) tabs.push(['#/paste', 'Paste SMS']);
  tabs.push(['#/more', 'More']);
  const cur = location.hash.split('/').slice(0, 2).join('/') || '#/home';
  $('#nav').innerHTML = tabs.map(([h, l]) => `<a href="${h}" class="${cur === h ? 'on' : ''}">${l}</a>`).join('');
  $('#nav').hidden = false;
}

async function route() {
  if (!me) return;
  nav();
  const [, page, id] = (location.hash || '#/home').split('/');
  try {
    switch (page) {
      case 'statement': return await showStatement(id ? Number(id) : me.id);
      case 'members': if (isOfficial()) return await showMembers(); break;
      case 'member': if (isOfficial()) return await showMemberEdit(id ? Number(id) : null); break;
      case 'arrears': if (isOfficial()) return await showArrears(); break;
      case 'paste': if (isTreasurer()) return await showPaste(); break;
      case 'more': return await showMore();
      case 'audit': if (isOfficial()) return await showAudit(); break;
    }
    return await showHome();
  } catch (e) {
    console.error(e);
    render(`<div class="card bad">Something went wrong: ${esc(e.message)}</div>`);
  }
}

// ---------- sign in ----------
function showSignIn(message = '') {
  $('#nav').hidden = true;
  render(`
    <div class="card narrow">
      <h1>Sign in</h1>
      <p class="muted">Enter the email address the chama has on record. We'll email you a sign-in link.</p>
      ${message ? `<p class="note">${esc(message)}</p>` : ''}
      <form id="signin">
        <label>Email<input type="email" name="email" required autocomplete="email" inputmode="email"></label>
        <button class="primary" type="submit">Email me a sign-in link</button>
      </form>
    </div>`);
  $('#signin').onsubmit = async (e) => {
    e.preventDefault();
    const email = new FormData(e.target).get('email').trim();
    try {
      await api.signIn(email);
      render(`<div class="card narrow"><h1>Check your email</h1><p>We sent a link to <b>${esc(email)}</b>. Open it on this phone to sign in.</p></div>`);
    } catch (err) { toast(err.message, true); }
  };
}

// ---------- home ----------
async function showHome() {
  loading();
  let b, s;
  try {
    [b, s] = await Promise.all([api.balance(me.id), api.summary()]);
    localStorage.setItem('chama-home', JSON.stringify({ b, s, at: new Date().toISOString() }));
  } catch (e) {
    const cached = JSON.parse(localStorage.getItem('chama-home') || 'null');
    if (!cached) throw e;
    ({ b, s } = cached);
    toast('Offline: showing figures from ' + fmtDate(cached.at.slice(0, 10)), true);
  }
  const owed = Number(b.arrears) + Number(b.fines_owed);
  // Next due date, worked out on the calendar date only (no time-zone shifts).
  let [yy, mm, dd] = todayIso().split('-').map(Number);
  if (dd > settings.due_day) { mm += 1; if (mm > 12) { mm = 1; yy += 1; } }
  const dueIso = `${yy}-${String(mm).padStart(2, '0')}-${String(settings.due_day).padStart(2, '0')}`;
  render(`
    <h1>Hello, ${esc(me.full_name.split(' ')[0])}</h1>
    <div class="card ${owed > 0 ? 'warn' : 'good'}">
      <div class="big">${owed > 0 ? kes(owed) + ' owed' : 'All paid up'}</div>
      <div class="muted">${owed > 0 ? `${kes(b.arrears)} contributions · ${kes(b.fines_owed)} fines` : 'Thank you!'}</div>
    </div>
    <div class="grid">
      <div class="card stat"><div class="label">My deposits</div><div class="value">${kes(b.deposits)}</div></div>
      <div class="card stat"><div class="label">Next contribution</div><div class="value">${kes(settings.contribution)}</div><div class="muted small">due ${fmtDate(dueIso)}</div></div>
      ${Number(b.credit) > 0 ? `<div class="card stat"><div class="label">Paid in advance</div><div class="value">${kes(b.credit)}</div></div>` : ''}
      ${Number(b.due_soon) > 0 ? `<div class="card stat"><div class="label">Due this month</div><div class="value">${kes(b.due_soon)}</div></div>` : ''}
    </div>
    ${s ? `<h2>${esc(settings.chama_name)}</h2>
    <div class="grid">
      <div class="card stat"><div class="label">Members</div><div class="value">${s.members}</div></div>
      <div class="card stat"><div class="label">Total deposits</div><div class="value">${kes(s.total_deposits)}</div></div>
      <div class="card stat"><div class="label">Fines collected</div><div class="value">${kes(s.fines_collected)}</div></div>
      <div class="card stat"><div class="label">Members behind</div><div class="value">${s.members_in_arrears}</div></div>
    </div>` : ''}
    <p class="center"><a class="button" href="#/statement">See my statement</a></p>`);
}

// ---------- statement ----------
async function showStatement(memberId) {
  loading();
  const [b, st] = await Promise.all([api.balance(memberId), api.statement(memberId)]);
  const lines = [
    ...st.dues.map((d) => ({ date: d.due_date, kind: 'due', text: d.kind === 'opening_arrears' ? `Opening arrears${d.note ? ' – ' + d.note : ''}` : `Contribution for ${month(d.period)}`, charge: d.amount, status: Number(d.balance) <= 0 ? `Paid ${fmtDate(d.paid_on)}` : `${kes(d.balance)} unpaid`, row: d })),
    ...st.fines.map((f) => ({ date: f.fine_date, kind: 'fine', text: `Fine: ${f.reason}`, charge: f.amount, status: f.waived ? `Waived: ${f.waived_reason || ''}` : f.cleared ? 'Cancelled: paid on time' : Number(f.balance) <= 0 ? 'Paid' : `${kes(f.balance)} unpaid`, row: f })),
    ...st.payments.map((p) => ({ date: p.paid_on, kind: 'pay', text: `${CHANNELS[p.channel] || p.channel}${p.reference ? ' · ' + p.reference : ''}`, paid: p.amount, status: p.reversed ? `Reversed: ${p.reversed_reason || ''}` : '', row: p })),
  ].sort((a, b) => (b.date || '').localeCompare(a.date || '') || (a.kind === 'pay' ? -1 : 1));

  render(`
    <h1>${memberId === me.id ? 'My statement' : esc(b.full_name)}</h1>
    <div class="grid">
      <div class="card stat"><div class="label">Deposits</div><div class="value">${kes(b.deposits)}</div></div>
      <div class="card stat"><div class="label">Arrears</div><div class="value ${Number(b.arrears) > 0 ? 'red' : ''}">${kes(b.arrears)}</div></div>
      <div class="card stat"><div class="label">Fines owed</div><div class="value ${Number(b.fines_owed) > 0 ? 'red' : ''}">${kes(b.fines_owed)}</div></div>
      <div class="card stat"><div class="label">In advance</div><div class="value">${kes(b.credit)}</div></div>
    </div>
    <div class="row">
      <button id="csv">Download (Excel CSV)</button>
      ${memberId !== me.id && isOfficial() ? `<a class="button" href="#/member/${memberId}">Edit member</a>` : ''}
    </div>
    ${isTreasurer() && memberId !== null ? `
      <details class="card"><summary>Add a charge (opening arrears or a manual fine)</summary>
        <form id="charge" class="stack">
          <label>Type<select name="kind"><option value="opening_arrears">Opening arrears (unpaid contributions before the app)</option><option value="fine">Manual fine</option></select></label>
          <label>Amount (KES)<input name="amount" type="number" min="1" step="0.01" required></label>
          <label>Date<input name="date" type="date" required value="${todayIso()}"></label>
          <label>Note<input name="note" placeholder="e.g. Arrears Jul–Dec 2026"></label>
          <button class="primary">Add charge</button>
        </form>
      </details>` : ''}
    <div class="list">
      ${lines.length ? lines.map((l, i) => `
        <div class="item ${l.kind} ${l.row.reversed || l.row.waived || l.row.cleared ? 'struck' : ''}">
          <div class="item-main">
            <div>${esc(l.text)}</div>
            <div class="muted small">${fmtDate(l.date)}${l.status ? ' · ' + esc(l.status) : ''}</div>
          </div>
          <div class="amt ${l.kind === 'pay' ? 'green' : ''}">${l.kind === 'pay' ? '+' + kes(l.paid) : kes(l.charge)}</div>
          ${l.kind === 'pay' && isTreasurer() && !l.row.reversed ? `<button class="link" data-reverse="${l.row.id}">Reverse</button>` : ''}
          ${l.kind === 'fine' && canWaive() && !l.row.waived && !l.row.cleared && Number(l.row.balance) > 0 ? `<button class="link" data-waive="${l.row.id}">Waive</button>` : ''}
        </div>`).join('') : '<p class="muted pad">Nothing yet.</p>'}
    </div>`);

  $('#csv').onclick = () => downloadCsv(`statement-${b.full_name.replace(/\W+/g, '-')}.csv`,
    [['Date', 'Item', 'Charged (KES)', 'Paid (KES)', 'Status'], ...lines.map((l) => [l.date, l.text, l.charge ?? '', l.paid ?? '', l.status])]);

  app().querySelectorAll('[data-reverse]').forEach((btn) => btn.onclick = async () => {
    const reason = prompt('Why is this payment being reversed? (e.g. wrong member, duplicate)');
    if (!reason) return;
    try { await api.reversePayment(Number(btn.dataset.reverse), reason); toast('Payment reversed'); showStatement(memberId); }
    catch (e) { toast(e.message, true); }
  });
  app().querySelectorAll('[data-waive]').forEach((btn) => btn.onclick = async () => {
    const reason = prompt('Reason for waiving this fine:');
    if (!reason) return;
    try { await api.waiveFine(Number(btn.dataset.waive), reason); toast('Fine waived'); showStatement(memberId); }
    catch (e) { toast(e.message, true); }
  });
  const charge = $('#charge');
  if (charge) charge.onsubmit = async (e) => {
    e.preventDefault();
    const f = new FormData(charge);
    try {
      await api.addCharge(memberId, f.get('kind'), Number(f.get('amount')), f.get('date'), f.get('note'));
      toast('Charge added'); showStatement(memberId);
    } catch (err) { toast(err.message, true); }
  };
}

// ---------- members ----------
async function showMembers() {
  loading();
  const rows = await api.balances();
  render(`
    <h1>Members <span class="muted">(${rows.length})</span></h1>
    <div class="row"><a class="button primary" href="#/member">Add member</a><button id="csv">Download all balances</button></div>
    <input id="filter" placeholder="Search by name" class="search">
    <div class="list" id="mlist">
      ${rows.map((r) => `
        <a class="item" href="#/statement/${r.id}" data-name="${esc(r.full_name.toLowerCase())}">
          <div class="item-main">
            <div>${r.member_no ? `<span class="muted">#${r.member_no}</span> ` : ''}${esc(r.full_name)} ${r.role !== 'member' ? `<span class="tag">${ROLES[r.role]}</span>` : ''} ${r.status !== 'active' ? '<span class="tag grey">Inactive</span>' : ''}</div>
            <div class="muted small">Deposits ${kes(r.deposits)}</div>
          </div>
          <div class="amt ${Number(r.arrears) + Number(r.fines_owed) > 0 ? 'red' : 'green'}">${Number(r.arrears) + Number(r.fines_owed) > 0 ? kes(Number(r.arrears) + Number(r.fines_owed)) + ' owed' : 'Up to date'}</div>
        </a>`).join('')}
    </div>`);
  $('#filter').oninput = (e) => {
    const q = e.target.value.toLowerCase();
    app().querySelectorAll('#mlist .item').forEach((el) => { el.hidden = !el.dataset.name.includes(q); });
  };
  $('#csv').onclick = () => downloadCsv('member-balances.csv',
    [['No', 'Name', 'Role', 'Deposits', 'Arrears', 'Fines owed', 'Paid in advance'],
      ...rows.map((r) => [r.member_no, r.full_name, ROLES[r.role], r.deposits, r.arrears, r.fines_owed, r.credit])]);
}

async function showMemberEdit(id) {
  loading();
  const [members, aliases] = await Promise.all([api.members(), api.aliases()]);
  const m = id ? members.find((x) => x.id === id) : { full_name: '', phone: '', email: '', role: 'member', status: 'active', opening_deposits: 0, member_no: Math.max(0, ...members.map((x) => x.member_no || 0)) + 1, joined_on: todayIso() };
  if (!m) return render('<p class="pad">Member not found.</p>');
  const mine = aliases.filter((a) => a.member_id === id);
  render(`
    <h1>${id ? 'Edit member' : 'Add member'}</h1>
    <form id="mform" class="card stack">
      <label>Member number<input name="member_no" type="number" min="1" value="${esc(m.member_no ?? '')}"></label>
      <label>Full name<input name="full_name" required value="${esc(m.full_name)}"></label>
      <label>Phone (M-Pesa number)<input name="phone" inputmode="tel" placeholder="0712 345 678" value="${esc(m.phone ?? '')}"></label>
      <label>Email (used to sign in)<input name="email" type="email" value="${esc(m.email ?? '')}"></label>
      <label>Role<select name="role">${Object.entries(ROLES).map(([k, v]) => `<option value="${k}" ${m.role === k ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
      <label>Status<select name="status"><option value="active" ${m.status === 'active' ? 'selected' : ''}>Active</option><option value="inactive" ${m.status === 'inactive' ? 'selected' : ''}>Inactive</option></select></label>
      <label>Joined on<input name="joined_on" type="date" value="${esc(m.joined_on ?? '')}"></label>
      <label>Deposits before the app (KES)<input name="opening_deposits" type="number" min="0" step="0.01" value="${esc(m.opening_deposits ?? 0)}"></label>
      <button class="primary">Save</button>
    </form>
    ${id ? `
    <div class="card">
      <h2>Names and numbers in SMS</h2>
      <p class="muted small">How this member's name or number appears in bank or M-Pesa messages, so payments match automatically.</p>
      <div>${mine.map((a) => `<span class="chip">${esc(a.alias)} <button class="link" data-del="${a.id}" aria-label="Remove">×</button></span>`).join('') || '<span class="muted small">None yet.</span>'}</div>
      <form id="aform" class="row"><input name="alias" placeholder="e.g. JANE W" required><button>Add</button></form>
    </div>` : ''}`);

  $('#mform').onsubmit = async (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target));
    const phone = (f.phone || '').replace(/\s/g, '');
    const rec = {
      ...(id ? { id } : {}),
      member_no: f.member_no ? Number(f.member_no) : null,
      full_name: f.full_name.trim(),
      phone: phone ? phone.replace(/^0/, '254').replace(/^\+/, '') : null,
      email: f.email ? f.email.trim().toLowerCase() : null,
      role: f.role, status: f.status, joined_on: f.joined_on || todayIso(),
      opening_deposits: Number(f.opening_deposits || 0),
    };
    try { await api.saveMember(rec); toast('Saved'); location.hash = '#/members'; }
    catch (err) { toast(err.message, true); }
  };
  const aform = $('#aform');
  if (aform) {
    aform.onsubmit = async (e) => {
      e.preventDefault();
      const alias = new FormData(aform).get('alias').trim().toUpperCase();
      try { await api.addAlias(id, alias); showMemberEdit(id); } catch (err) { toast(err.message, true); }
    };
    app().querySelectorAll('[data-del]').forEach((b) => b.onclick = async () => {
      try { await api.deleteAlias(Number(b.dataset.del)); showMemberEdit(id); } catch (err) { toast(err.message, true); }
    });
  }
}

// ---------- arrears ----------
async function showArrears() {
  loading();
  const rows = (await api.balances())
    .filter((r) => Number(r.arrears) > 0 || Number(r.fines_owed) > 0)
    .sort((a, b) => (Number(b.arrears) + Number(b.fines_owed)) - (Number(a.arrears) + Number(a.fines_owed)));
  const total = rows.reduce((s, r) => s + Number(r.arrears) + Number(r.fines_owed), 0);
  render(`
    <h1>Arrears</h1>
    <p class="muted">${rows.length} member${rows.length === 1 ? '' : 's'} behind · ${kes(total)} in total</p>
    <div class="row"><button id="csv">Download (Excel CSV)</button></div>
    <div class="list">
      ${rows.map((r) => `
        <a class="item" href="#/statement/${r.id}">
          <div class="item-main"><div>${esc(r.full_name)}</div>
            <div class="muted small">Contributions ${kes(r.arrears)} · Fines ${kes(r.fines_owed)}</div></div>
          <div class="amt red">${kes(Number(r.arrears) + Number(r.fines_owed))}</div>
        </a>`).join('') || '<p class="muted pad">Everyone is up to date.</p>'}
    </div>`);
  $('#csv').onclick = () => downloadCsv(`arrears-${todayIso()}.csv`,
    [['Name', 'Phone', 'Contributions owed', 'Fines owed', 'Total'],
      ...rows.map((r) => [r.full_name, r.phone, r.arrears, r.fines_owed, Number(r.arrears) + Number(r.fines_owed)])]);
}

// ---------- paste SMS ----------
let pasteCards = []; // parsed SMS waiting on screen

async function showPaste() {
  loading();
  const [members, aliases, inbox] = await Promise.all([api.members(), api.aliases(), api.inbox()]);
  const active = members.filter((m) => m.status === 'active');
  render(`
    <h1>Record payments</h1>
    <div class="card">
      <label>Paste one or more SMS<textarea id="sms" rows="5" placeholder="Paste the Co-op Bank alert or the member's M-Pesa message here"></textarea></label>
      <div class="row">
        <button class="primary" id="parse">Read SMS</button>
        <button id="manual">Enter by hand (cash deposit)</button>
      </div>
    </div>
    <div id="cards"></div>
    ${inbox.length ? `<h2>Unmatched queue (${inbox.length})</h2>
      <div class="list">${inbox.map((i) => `
        <div class="item"><div class="item-main"><div class="small">${esc(i.raw.slice(0, 140))}${i.raw.length > 140 ? '…' : ''}</div>
          <div class="muted small">Queued ${fmtDate(i.created_at.slice(0, 10))}</div></div>
          <button class="link" data-open="${i.id}">Open</button><button class="link" data-ignore="${i.id}">Ignore</button></div>`).join('')}</div>` : ''}`);

  const drawCards = () => {
    $('#cards').innerHTML = pasteCards.map((c, i) => cardHtml(c, i, active)).join('');
    pasteCards.forEach((c, i) => wireCard(c, i, active, drawCards));
  };
  const addCards = (texts, inboxId = null) => {
    for (const t of texts) {
      const p = parseSms(t);
      const cands = matchMember(p, active, aliases);
      pasteCards.push({ p, cands, member_id: cands[0]?.score >= 80 ? cands[0].member_id : '', inbox_id: inboxId });
    }
    drawCards();
  };
  $('#parse').onclick = () => {
    const parts = splitMessages($('#sms').value);
    if (!parts.length) return toast('Paste an SMS first', true);
    addCards(parts);
    $('#sms').value = '';
  };
  $('#manual').onclick = () => {
    pasteCards.push({ p: { raw: '', amount: null, reference: '', date: todayIso(), channel: 'cash', warnings: [] }, cands: [], member_id: '', manual: true });
    drawCards();
  };
  app().querySelectorAll('[data-open]').forEach((b) => b.onclick = () => {
    const item = inbox.find((x) => x.id === Number(b.dataset.open));
    addCards([item.raw], item.id);
    b.closest('.item').remove();
  });
  app().querySelectorAll('[data-ignore]').forEach((b) => b.onclick = async () => {
    if (!confirm('Ignore this SMS? It will leave the queue.')) return;
    await api.ignoreSms(Number(b.dataset.ignore)); showPaste();
  });
  drawCards();
}

function cardHtml(c, i, members) {
  const p = c.p;
  const suggest = c.cands.slice(0, 3).map((x) => {
    const m = members.find((mm) => mm.id === x.member_id);
    return m ? `<button type="button" class="chip pick" data-pick="${m.id}">${esc(m.full_name)} <span class="muted">(${x.why})</span></button>` : '';
  }).join('');
  return `
  <form class="card stack paycard" data-i="${i}">
    ${p.raw ? `<div class="raw">${esc(p.raw)}</div>` : '<div class="muted small">Manual entry: note the deposit slip number as the reference.</div>'}
    ${p.warnings?.length ? `<div class="note">${p.warnings.map(esc).join('<br>')}</div>` : ''}
    ${p.name || p.phone ? `<div class="muted small">In the SMS: ${esc([p.name, p.phone].filter(Boolean).join(' · '))}</div>` : ''}
    <label>Member
      <select name="member_id" required>
        <option value="">Choose member…</option>
        ${members.map((m) => `<option value="${m.id}" ${String(c.member_id) === String(m.id) ? 'selected' : ''}>${esc(m.full_name)}</option>`).join('')}
      </select>
    </label>
    ${suggest ? `<div class="small">Suggested: ${suggest}</div>` : (p.raw ? '<div class="small muted">No match found: choose the member, and tick "remember" below.</div>' : '')}
    <div class="grid2">
      <label>Amount (KES)<input name="amount" type="number" min="1" step="0.01" required value="${p.amount ?? ''}"></label>
      <label>Date paid<input name="paid_on" type="date" required max="${todayIso()}" value="${p.date ?? ''}"></label>
      <label>Reference<input name="reference" value="${esc(p.reference ?? '')}" ${c.manual ? '' : 'required'}></label>
      <label>Channel<select name="channel">${Object.entries(CHANNELS).map(([k, v]) => `<option value="${k}" ${p.channel === k ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
    </div>
    <label>Note<input name="note" placeholder="Optional"></label>
    ${p.name || (p.phone && !/[*X]/.test(p.phone)) ? `<label class="check"><input type="checkbox" name="remember" ${c.cands[0]?.score >= 90 ? '' : 'checked'}> Remember "${esc(p.name || p.phone)}" for this member</label>` : ''}
    <div class="row">
      <button class="primary" type="submit">Save payment</button>
      ${p.raw && !c.inbox_id ? '<button type="button" data-queue>Save for later</button>' : ''}
      <button type="button" data-drop>Discard</button>
    </div>
  </form>`;
}

function wireCard(c, i, members, redraw) {
  const form = app().querySelector(`.paycard[data-i="${i}"]`);
  const drop = () => { pasteCards.splice(i, 1); redraw(); };
  form.querySelectorAll('[data-pick]').forEach((b) => b.onclick = () => { form.member_id.value = b.dataset.pick; c.member_id = b.dataset.pick; });
  form.member_id.onchange = () => { c.member_id = form.member_id.value; };
  form.querySelector('[data-drop]').onclick = drop;
  const q = form.querySelector('[data-queue]');
  if (q) q.onclick = async () => {
    try { await api.queueSms(c.p.raw, c.p); toast('Saved to the queue'); drop(); }
    catch (e) { toast(e.message, true); }
  };
  form.onsubmit = async (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(form));
    const memberId = Number(f.member_id);
    const ref = (f.reference || '').trim().toUpperCase();
    try {
      if (ref) {
        const dup = await api.paymentByRef(ref);
        if (dup) {
          const who = members.find((m) => m.id === dup.member_id)?.full_name || 'a member';
          return toast(`Already recorded: ${ref} (${kes(dup.amount)} for ${who})`, true);
        }
      }
      await api.recordPayment({
        member_id: memberId, amount: Number(f.amount), paid_on: f.paid_on, channel: f.channel,
        reference: ref || null, raw_sms: c.p.raw || null, note: f.note || null, inbox_id: c.inbox_id || null,
      });
      if (f.remember) {
        const alias = c.p.name || c.p.phone;
        if (alias) await api.addAlias(memberId, alias.toUpperCase());
      }
      toast(`Saved ${kes(f.amount)} for ${members.find((m) => m.id === memberId)?.full_name}`);
      drop();
    } catch (err) { toast(err.message, true); }
  };
}

// ---------- more ----------
async function showMore() {
  render(`
    <h1>More</h1>
    <div class="card">
      <h2>Chama rules</h2>
      <table class="rules">
        <tr><td>Monthly contribution</td><td>${kes(settings.contribution)}</td></tr>
        <tr><td>Due by</td><td>${settings.due_day}th of each month</td></tr>
        <tr><td>Late fine</td><td>${kes(settings.fine_amount)} ${settings.fine_repeats ? 'for each month unpaid' : 'once per late month'}</td></tr>
        <tr><td>Bank</td><td>${esc(settings.bank_name)}</td></tr>
        <tr><td>Contributions counted from</td><td>${month(settings.start_month)}</td></tr>
      </table>
    </div>
    <div class="card">
      <p>Signed in as <b>${esc(me.full_name)}</b> (${ROLES[me.role]})<br><span class="muted small">${esc(me.email)}</span></p>
      ${isOfficial() ? '<p><a href="#/audit">Change history (audit log)</a></p>' : ''}
      <p class="muted small">To install: in Safari tap Share → Add to Home Screen; in Chrome tap ⋮ → Install app.</p>
      <button id="out">Sign out</button>
    </div>`);
  $('#out').onclick = async () => { await api.signOut(); location.hash = ''; location.reload(); };
}

async function showAudit() {
  loading();
  const rows = await api.audit();
  render(`
    <h1>Change history</h1>
    <p class="muted small">The last 100 changes. Nothing in the chama's records can be changed without appearing here.</p>
    <div class="list">${rows.map((r) => `
      <div class="item"><div class="item-main"><div>${esc(r.action.toLowerCase())} · ${esc(r.table_name)} #${r.row_id ?? ''}</div>
      <div class="muted small">${new Date(r.at).toLocaleString('en-KE')} · ${esc(r.actor)}</div></div></div>`).join('')}</div>`);
}

// ---------- start ----------
async function start() {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {});
  api = await createApi();
  if (!api) {
    $('#nav').hidden = true;
    return render(`<div class="card narrow"><h1>Almost there</h1><p>The app is not connected to its database yet. Put the Supabase URL and key in <code>js/config.js</code> (see README).</p><p><a href="?demo">Try the demo with sample data</a></p></div>`);
  }
  if (api.demo) $('#demo').hidden = false;

  const load = async (session) => {
    if (!session) { me = null; return showSignIn(); }
    try {
      me = await api.me(session.user.email);
      if (!me) {
        await api.signOut();
        return showSignIn(`${session.user.email} is not on the chama's member list. Ask the treasurer to add it.`);
      }
      settings = await api.settings();
      $('#title').textContent = settings.chama_name;
      route();
    } catch (e) {
      render(`<div class="card bad">Could not load: ${esc(e.message)}</div>`);
    }
  };
  api.onAuth((s) => { if (!me && s) load(s); });
  await load(await api.session());
  window.addEventListener('hashchange', route);
}

start();
