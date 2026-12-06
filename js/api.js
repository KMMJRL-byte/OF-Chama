// Data access. Everything the screens need goes through here.
// Open the app with ?demo in the address to try it with sample data and no Supabase.
import { SUPABASE_URL, SUPABASE_ANON_KEY } from './config.js';

const DEMO = new URLSearchParams(location.search).has('demo');

const must = ({ data, error }) => {
  if (error) throw new Error(error.message || String(error));
  return data;
};

async function supabaseApi() {
  const { createClient } = await import('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm');
  const sb = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
  });
  return {
    demo: false,
    async session() { return must(await sb.auth.getSession()).session; },
    onAuth(cb) { sb.auth.onAuthStateChange((_e, s) => cb(s)); },
    async signIn(email) {
      must(await sb.auth.signInWithOtp({
        email,
        options: { emailRedirectTo: location.origin + location.pathname },
      }));
    },
    async signOut() { await sb.auth.signOut(); },
    async me(email) {
      const rows = must(await sb.from('members').select('*').ilike('email', email).eq('status', 'active'));
      return rows[0] || null;
    },
    async settings() { return must(await sb.from('settings').select('*').single()); },
    async summary() { return must(await sb.rpc('chama_summary')); },
    async members() { return must(await sb.from('members').select('*').order('member_no', { nullsFirst: false }).order('full_name')); },
    async balances() { return must(await sb.from('member_balances').select('*').order('member_no', { nullsFirst: false })); },
    async balance(id) { return must(await sb.from('member_balances').select('*').eq('id', id).single()); },
    async statement(memberId) {
      const [dues, fines, payments] = await Promise.all([
        sb.from('due_status').select('*').eq('member_id', memberId).order('due_date', { ascending: false }),
        sb.from('fine_status').select('*').eq('member_id', memberId).order('fine_date', { ascending: false }),
        sb.from('payments').select('*').eq('member_id', memberId).order('paid_on', { ascending: false }),
      ]);
      return { dues: must(dues), fines: must(fines), payments: must(payments) };
    },
    async saveMember(m) {
      const { id, ...fields } = m;
      if (id) return must(await sb.from('members').update(fields).eq('id', id).select().single());
      return must(await sb.from('members').insert(fields).select().single());
    },
    async aliases() { return must(await sb.from('member_aliases').select('*')); },
    async addAlias(member_id, alias) {
      const { error } = await sb.from('member_aliases').insert({ member_id, alias });
      if (error && !/duplicate|unique/i.test(error.message)) throw new Error(error.message);
    },
    async deleteAlias(id) { must(await sb.from('member_aliases').delete().eq('id', id)); },
    async inbox() { return must(await sb.from('sms_inbox').select('*').eq('status', 'pending').order('created_at')); },
    async queueSms(raw, parsed) { must(await sb.from('sms_inbox').insert({ raw, parsed })); },
    async ignoreSms(id) { must(await sb.from('sms_inbox').update({ status: 'ignored' }).eq('id', id)); },
    async paymentByRef(ref) {
      const rows = must(await sb.from('payments').select('id, member_id, amount, paid_on')
        .ilike('reference', ref).eq('reversed', false));
      return rows[0] || null;
    },
    async recordPayment(p) {
      return must(await sb.rpc('record_payment', {
        p_member_id: p.member_id, p_amount: p.amount, p_paid_on: p.paid_on, p_channel: p.channel,
        p_reference: p.reference || null, p_raw_sms: p.raw_sms || null, p_note: p.note || null,
        p_inbox_id: p.inbox_id || null,
      }));
    },
    async reversePayment(id, reason) { must(await sb.rpc('reverse_payment', { p_payment_id: id, p_reason: reason })); },
    async waiveFine(id, reason) { must(await sb.rpc('waive_fine', { p_fine_id: id, p_reason: reason })); },
    async addCharge(member_id, kind, amount, date, note) {
      must(await sb.rpc('add_charge', { p_member_id: member_id, p_kind: kind, p_amount: amount, p_date: date, p_note: note }));
    },
    async audit() { return must(await sb.from('audit_log').select('*').order('at', { ascending: false }).limit(100)); },
  };
}

// ---------------------------------------------------------------------------
// Demo mode: sample data held in memory, so the screens can be tried out.
// ---------------------------------------------------------------------------
function demoApi() {
  const role = new URLSearchParams(location.search).get('role') || 'treasurer';
  const members = [
    { id: 1, member_no: 1, full_name: 'Grace Akinyi', phone: '254700000001', email: 'chair@example.com', role: 'chair', status: 'active', opening_deposits: 0 },
    { id: 2, member_no: 2, full_name: 'Tom Odhiambo', phone: '254700000002', email: 'treasurer@example.com', role: 'treasurer', status: 'active', opening_deposits: 0 },
    { id: 3, member_no: 3, full_name: 'Ruth Njeri', phone: '254700000003', email: 'secretary@example.com', role: 'secretary', status: 'active', opening_deposits: 0 },
    { id: 4, member_no: 4, full_name: 'Jane Wanjiru', phone: '254712345678', email: 'jane@example.com', role: 'member', status: 'active', opening_deposits: 0 },
    { id: 5, member_no: 5, full_name: 'Peter Otieno', phone: '254722111678', email: 'peter@example.com', role: 'member', status: 'active', opening_deposits: 0 },
  ];
  const bal = { 1: [7000, 0, 0], 2: [7000, 0, 0], 3: [3500, 3500, 500], 4: [7000, 0, 1000], 5: [0, 7000, 1500] };
  const balances = () => members.map((m) => ({
    ...m, deposits: bal[m.id]?.[0] || 0, arrears: bal[m.id]?.[1] || 0, due_soon: 0,
    fines_owed: bal[m.id]?.[2] || 0, credit: 0,
  }));
  const payments = [
    { id: 1, member_id: 4, amount: 7500, paid_on: '2027-02-20', channel: 'mpesa', reference: 'QAB1C2D3E4', reversed: false },
  ];
  const aliases = [{ id: 1, member_id: 4, alias: 'JANE W' }];
  const inbox = [];
  const meRow = members.find((m) => m.role === role) || members[3];
  let nextId = 100;
  return {
    demo: true,
    async session() { return { user: { email: meRow.email } }; },
    onAuth() {},
    async signIn() {},
    async signOut() { location.search = ''; },
    async me() { return meRow; },
    async settings() { return { chama_name: 'Demo Family Chama', contribution: 3500, due_day: 15, fine_amount: 500, fine_repeats: true, start_month: '2027-01-01', bank_name: 'Co-op Bank' }; },
    async summary() {
      const b = balances();
      return { members: b.length, total_deposits: b.reduce((s, x) => s + x.deposits, 0), fines_collected: 500,
        total_received: 25000, arrears: b.reduce((s, x) => s + x.arrears, 0), members_in_arrears: b.filter((x) => x.arrears > 0).length };
    },
    async members() { return members; },
    async balances() { return meRow.role === 'member' ? balances().filter((b) => b.id === meRow.id) : balances(); },
    async balance(id) { return balances().find((b) => b.id === id); },
    async statement(memberId) {
      const dues = [
        { id: 2, member_id: memberId, period: '2027-02-01', kind: 'contribution', amount: 3500, due_date: '2027-02-15', paid: 3500, balance: 0, paid_on: '2027-02-20' },
        { id: 1, member_id: memberId, period: '2027-01-01', kind: 'contribution', amount: 3500, due_date: '2027-01-15', paid: 3500, balance: 0, paid_on: '2027-02-20' },
      ];
      const fines = [
        { id: 3, member_id: memberId, fine_date: '2027-02-16', amount: 500, reason: 'Late contribution for Feb 2027', paid: 0, balance: 500, waived: false, cleared: false },
        { id: 2, member_id: memberId, fine_date: '2027-02-16', amount: 500, reason: 'Late contribution for Jan 2027', paid: 0, balance: 500, waived: false, cleared: false },
        { id: 1, member_id: memberId, fine_date: '2027-01-16', amount: 500, reason: 'Late contribution for Jan 2027', paid: 500, balance: 0, waived: false, cleared: false },
      ];
      return { dues, fines, payments: payments.filter((p) => p.member_id === memberId) };
    },
    async saveMember(m) {
      if (m.id) Object.assign(members.find((x) => x.id === m.id), m);
      else members.push({ ...m, id: nextId++ });
      return m;
    },
    async aliases() { return aliases; },
    async addAlias(member_id, alias) { aliases.push({ id: nextId++, member_id, alias }); },
    async deleteAlias(id) { aliases.splice(aliases.findIndex((a) => a.id === id), 1); },
    async inbox() { return inbox.filter((i) => i.status === 'pending'); },
    async queueSms(raw, parsed) { inbox.push({ id: nextId++, raw, parsed, status: 'pending', created_at: new Date().toISOString() }); },
    async ignoreSms(id) { inbox.find((i) => i.id === id).status = 'ignored'; },
    async paymentByRef(ref) { return payments.find((p) => p.reference?.toUpperCase() === ref.toUpperCase() && !p.reversed) || null; },
    async recordPayment(p) {
      if (p.reference && (await this.paymentByRef(p.reference))) throw new Error(`Duplicate: reference ${p.reference} is already recorded`);
      payments.push({ ...p, id: nextId++, reversed: false });
      if (p.inbox_id) inbox.find((i) => i.id === p.inbox_id).status = 'saved';
      return nextId;
    },
    async reversePayment(id) { payments.find((p) => p.id === id).reversed = true; },
    async waiveFine() {},
    async addCharge() {},
    async audit() { return [{ id: 1, at: new Date().toISOString(), actor: 'treasurer@example.com', table_name: 'payments', action: 'INSERT', row_id: 1 }]; },
  };
}

export async function createApi() {
  if (DEMO) return demoApi();
  if (SUPABASE_URL.includes('YOUR-PROJECT')) return null; // not configured yet
  return supabaseApi();
}
