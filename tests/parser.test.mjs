// Run with:  node tests/parser.test.mjs
// The samples below are ILLUSTRATIVE, written to look like typical Kenyan SMS.
// Replace or extend them with real SMS from the chama account (mask names and numbers).
import assert from 'node:assert/strict';
import { splitMessages, parseSms, matchMember, normalizePhone } from '../js/parser.js';

let passed = 0;
const test = (name, fn) => { fn(); passed++; console.log('ok -', name); };

const memberConfirmation = 'QAB1C2D3E4 Confirmed. Ksh3,500.00 sent to CO-OPERATIVE BANK for account 01100000000000 on 10/1/27 at 7:45 PM New M-PESA balance is Ksh12,300.50. Transaction cost, Ksh0.00.';
const bankMpesaCredit = 'Dear Customer, your A/C 0110****0000 has been credited with KES 3,500.00 on 12-01-2027 from JANE WANJIRU 254712345678 via MPESA. Ref: QAB9Z8Y7X6. Avail Bal KES 245,000.00';
const bankTransfer = 'Co-op Bank: KES 7,000.00 received from PETER OTIENO on 05 Feb 2027. Transaction Ref FT27036ABC12. Your available balance is KES 252,000.00';
const debit = 'Your A/C 0110****0000 has been debited with KES 50,000.00 on 01/03/2027. Ref: FT27060XYZ99.';
const maskedPhone = 'RKX7Q2W9P1 Confirmed. You have received Ksh3,500.00 from MARY ACHIENG 0722***678 on 14/1/27 at 9:10 AM';

test('M-Pesa member confirmation', () => {
  const p = parseSms(memberConfirmation);
  assert.equal(p.amount, 3500);
  assert.equal(p.reference, 'QAB1C2D3E4');
  assert.equal(p.date, '2027-01-10');
  assert.equal(p.channel, 'mpesa');
  assert.equal(p.forwardedByMember, true);
});

test('bank credit alert for an M-Pesa payment', () => {
  const p = parseSms(bankMpesaCredit);
  assert.equal(p.amount, 3500); // not the available balance
  assert.equal(p.reference, 'QAB9Z8Y7X6');
  assert.equal(p.date, '2027-01-12');
  assert.equal(p.name, 'JANE WANJIRU');
  assert.equal(p.phone, '254712345678');
  assert.equal(p.channel, 'mpesa');
  assert.equal(p.warnings.length, 0);
});

test('bank-to-bank transfer with month name date', () => {
  const p = parseSms(bankTransfer);
  assert.equal(p.amount, 7000);
  assert.equal(p.reference, 'FT27036ABC12');
  assert.equal(p.date, '2027-02-05');
  assert.equal(p.name, 'PETER OTIENO');
  assert.equal(p.channel, 'bank');
});

test('debit alert is flagged', () => {
  const p = parseSms(debit);
  assert.ok(p.warnings.some((w) => w.includes('money going out')));
});

test('masked phone is kept and matched', () => {
  const p = parseSms(maskedPhone);
  assert.equal(p.phone, '254722***678');
  assert.equal(p.name, 'MARY ACHIENG');
  const members = [
    { id: 1, full_name: 'Mary Achieng Odhiambo', phone: '254722111678' },
    { id: 2, full_name: 'Jane Wanjiru', phone: '254712345678' },
  ];
  const c = matchMember(p, members, []);
  assert.equal(c[0].member_id, 1);
});

test('missing fields produce warnings, not crashes', () => {
  const p = parseSms('Thank you for banking with us. Have a nice day.');
  assert.equal(p.amount, null);
  assert.ok(p.warnings.length >= 3);
});

test('several SMS in one paste are split', () => {
  const parts = splitMessages(memberConfirmation + ' ' + maskedPhone + '\n\n' + bankTransfer);
  assert.equal(parts.length, 3);
});

test('matching by phone, alias and initials', () => {
  const members = [
    { id: 4, full_name: 'Jane Wanjiru', phone: '0712345678' },
    { id: 5, full_name: 'Janet Wambui', phone: '254700000005' },
  ];
  assert.equal(matchMember({ phone: '254712345678', name: null }, members)[0].member_id, 4);
  assert.equal(matchMember({ phone: null, name: 'JANE W' }, members)[0].member_id, 4);
  assert.equal(matchMember({ phone: null, name: 'J W MUGO' }, members, [{ member_id: 5, alias: 'J W MUGO' }])[0].member_id, 5);
  assert.equal(matchMember({ phone: null, name: 'PETER OTIENO' }, members).length, 0);
});

test('phone normalisation', () => {
  assert.equal(normalizePhone('0712 345 678'), '254712345678');
  assert.equal(normalizePhone('+254 110 000 000'), '254110000000');
  assert.equal(normalizePhone('12345'), null);
});

console.log(`\n${passed} tests passed`);
