// SMS parser for M-Pesa and bank credit alerts (paste-to-parse).
// Pure functions, no network: runs in the treasurer's browser.
// Bank and M-Pesa wording changes over time, so the rules below are deliberately
// loose. Add real (masked) samples to tests/parser.test.mjs and re-run the tests
// whenever a new SMS layout appears.

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };

const pad = (n) => String(n).padStart(2, '0');

function toIso(y, m, d) {
  if (y < 100) y += 2000;
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCMonth() !== m - 1) return null; // e.g. 31/02
  return `${y}-${pad(m)}-${pad(d)}`;
}

// Split a paste that may hold several SMS.
export function splitMessages(text) {
  if (!text) return [];
  const cleaned = text.replace(/\r/g, '').trim();
  // Break before each M-Pesa code that starts a confirmation, and on blank lines.
  const marked = cleaned
    .replace(/\s*(?=\b[A-Z0-9]{10}\s+Confirmed\b)/g, '\n\n')
    .split(/\n\s*\n/)
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter((s) => s.length > 15);
  return marked;
}

export function normalizePhone(raw) {
  if (!raw) return null;
  const s = String(raw).replace(/[\s\-()]/g, '');
  let m = s.match(/^\+?254([17][\d*xX]{8})$/);
  if (m) return '254' + m[1].toUpperCase();
  m = s.match(/^0([17][\d*xX]{8})$/);
  if (m) return '254' + m[1].toUpperCase();
  return null;
}

function findAmount(text) {
  const re = /(?:KES|KSHS?|Ksh|KSh|Kes)\.?\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/gi;
  const hits = [];
  let m;
  while ((m = re.exec(text))) {
    const before = text.slice(Math.max(0, m.index - 30), m.index).toLowerCase();
    const value = Number(m[1].replace(/,/g, ''));
    if (!Number.isFinite(value) || value <= 0) continue;
    const isOther = /(balance|bal\b|bal\.|cost|charge|fee|limit|avail)/.test(before);
    hits.push({ value, isOther });
  }
  const main = hits.find((h) => !h.isOther);
  return main ? main.value : null;
}

function findReference(text) {
  let m = text.match(/(?:^|\s)([A-Z0-9]{10})\s+Confirmed\b/);
  if (m) return m[1];
  m = text.match(/(?:ref(?:erence)?|txn(?:\s?id)?|trans(?:action)?\.?\s?(?:id|ref|code|no)|m-?pesa\s?(?:ref|code))\s*(?:no\.?|number)?\s*[:#.\-]?\s*([A-Z0-9][A-Z0-9\-/]{5,})/i);
  if (m && /\d/.test(m[1])) return m[1].toUpperCase();
  // Fallback: a 10-character code with letters and digits (M-Pesa style).
  m = text.match(/\b(?=[A-Z0-9]{10}\b)(?=[A-Z0-9]*\d)(?=[A-Z0-9]*[A-Z])[A-Z0-9]{10}\b/);
  return m ? m[0] : null;
}

function findDate(text) {
  // 6/12/26, 06/12/2026, 06-12-2026, 06.12.2026 (day first, as in Kenya)
  let m = text.match(/\b(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{2}|\d{4})\b/);
  if (m) {
    const iso = toIso(+m[3], +m[2], +m[1]);
    if (iso) return iso;
  }
  // 2026-12-06
  m = text.match(/\b(20\d{2})-(\d{2})-(\d{2})\b/);
  if (m) {
    const iso = toIso(+m[1], +m[2], +m[3]);
    if (iso) return iso;
  }
  // 06 Dec 2026, 06-Dec-26, 6 December 2026
  m = text.match(/\b(\d{1,2})[\s\-]([A-Za-z]{3,9})[\s\-,]+(\d{2}|\d{4})\b/);
  if (m) {
    const mon = MONTHS[m[2].toLowerCase().slice(0, 3)];
    const iso = mon ? toIso(+m[3], mon, +m[1]) : null;
    if (iso) return iso;
  }
  return null;
}

function findPhone(text) {
  const m = text.match(/(?:\+?254|\b0)\s?([17][\d*xX]{2}\s?[\d*xX]{3}\s?[\d*xX]{3})\b/);
  return m ? normalizePhone('254' + m[1].replace(/\s/g, '')) : null;
}

const NOT_NAMES = /^(M-?PESA|MPESA C2B|C2B|CO-?OP(ERATIVE)?( BANK)?|BANK|ACCOUNT|YOUR ACCOUNT|A\/C|PAYBILL|AGENT)$/i;

function findName(text) {
  const stop = '(?=\\s*(?:\\+?254|0[17]\\d|\\d{6,}|\\son\\s|\\sfor\\s|\\sref|\\sacc|\\sa\\/c|\\.|,|;|$))';
  const patterns = [
    new RegExp(`received from\\s+([A-Za-z][A-Za-z .'\\-]{1,60}?)${stop}`, 'i'),
    new RegExp(`\\bfrom\\s+([A-Za-z][A-Za-z .'\\-]{1,60}?)${stop}`, 'i'),
    new RegExp(`(?:deposited|paid|sent)\\s+by\\s+([A-Za-z][A-Za-z .'\\-]{1,60}?)${stop}`, 'i'),
  ];
  for (const re of patterns) {
    const m = text.match(re);
    if (m) {
      const name = m[1].replace(/\s+/g, ' ').trim().toUpperCase();
      if (name.length >= 2 && !NOT_NAMES.test(name)) return name;
    }
  }
  return null;
}

function findChannel(text) {
  if (/m-?pesa|c2b/i.test(text)) return 'mpesa';
  if (/cash\s*dep|deposited cash|\bcash\b/i.test(text)) return 'cash';
  if (/transfer|\beft\b|rtgs|pesalink|credited|\bft\d/i.test(text)) return 'bank';
  return 'other';
}

// Parse one SMS into the fields the treasurer confirms.
export function parseSms(raw) {
  const text = String(raw || '').replace(/\s+/g, ' ').trim();
  const result = {
    raw: text,
    amount: findAmount(text),
    reference: findReference(text),
    date: findDate(text),
    name: findName(text),
    phone: findPhone(text),
    channel: findChannel(text),
    forwardedByMember: /sent to .{0,40}co-?op(erative)?\s*bank/i.test(text),
    warnings: [],
  };
  if (/\bdebited\b|\bwithdraw(n|al)?\b|you have sent|sent from your (account|a\/c)/i.test(text) && !result.forwardedByMember) {
    result.warnings.push('This looks like money going out, not a contribution.');
  }
  if (result.forwardedByMember) {
    result.warnings.push("A member's own M-Pesa confirmation: choose who sent it.");
  }
  for (const f of ['amount', 'reference', 'date']) {
    if (!result[f]) result.warnings.push(`Could not find the ${f}: please fill it in.`);
  }
  return result;
}

// ---------- Matching a payment to a member ----------

function tokens(s) {
  return String(s || '').toUpperCase().replace(/[^A-Z ]/g, ' ').split(/\s+/).filter(Boolean);
}

function phoneMatches(masked, real) {
  if (!masked || !real || masked.length !== real.length) return false;
  for (let i = 0; i < masked.length; i++) {
    const c = masked[i];
    if (c === '*' || c === 'X') continue;
    if (c !== real[i]) return false;
  }
  return true;
}

function nameScore(sender, fullName) {
  const st = tokens(sender);
  const mt = tokens(fullName);
  if (!st.length || !mt.length) return 0;
  let hit = 0;
  for (const t of st) {
    if (mt.some((m) => m === t || (t.length === 1 && m.startsWith(t)))) hit++;
  }
  if (hit !== st.length) return 0;
  return 50 + Math.round(30 * (hit / Math.max(st.length, mt.length)));
}

// members: [{id, full_name, phone}], aliases: [{member_id, alias}]
// Returns candidates sorted best first: [{member_id, score, why}]
export function matchMember(parsed, members, aliases = []) {
  const scores = new Map();
  const bump = (id, score, why) => {
    const cur = scores.get(id);
    if (!cur || score > cur.score) scores.set(id, { member_id: id, score, why });
  };
  const phone = parsed.phone;
  const name = parsed.name ? parsed.name.toUpperCase().replace(/\s+/g, ' ').trim() : null;

  for (const m of members) {
    const mp = normalizePhone(m.phone) || m.phone;
    if (phone && mp) {
      if (phone === mp) bump(m.id, 100, 'phone number');
      else if (/[*X]/.test(phone) && phoneMatches(phone, mp)) bump(m.id, 80, 'partly hidden phone number');
    }
    if (name) {
      if (name === String(m.full_name).toUpperCase().trim()) bump(m.id, 90, 'full name');
      else {
        const s = nameScore(name, m.full_name);
        if (s) bump(m.id, s, 'name');
      }
    }
  }
  for (const a of aliases) {
    const al = String(a.alias).toUpperCase().replace(/\s+/g, ' ').trim();
    if (name && al === name) bump(a.member_id, 95, 'saved name');
    const ap = normalizePhone(al);
    if (phone && ap && (ap === phone || (/[*X]/.test(phone) && phoneMatches(phone, ap)))) {
      bump(a.member_id, ap === phone ? 100 : 80, 'saved number');
    }
  }
  return [...scores.values()].sort((a, b) => b.score - a.score);
}
