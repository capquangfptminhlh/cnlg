'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.HM_CUSTOMERS_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hm-remind-'));
const customers = require('../services/customers');
const postRef = require('../services/postRef');
const rem = require('../services/customerReminder');

const TRUA = Date.parse('2026-12-31T05:00:00Z'); // 12h trưa giờ VN
const khach = (o = {}) => ({ id: 'KS1', name: 'Chị Hoa', shop_name: 'Hoa Store', phone: '0977000222', status: 'pending', created_at: new Date(TRUA - 45 * 60e3).toISOString(), ...o });

test('chỉ nhắc khách chờ duyệt quá 30 phút, chưa nhắc, trong 8h–21h giờ Việt Nam', () => {
  assert.equal(rem.dueReminders([khach()], TRUA).length, 1);
  assert.equal(rem.dueReminders([khach({ created_at: new Date(TRUA - 20 * 60e3).toISOString() })], TRUA).length, 0);
  assert.equal(rem.dueReminders([khach({ created_at: new Date(TRUA - 8 * 86400e3).toISOString() })], TRUA).length, 0);
  assert.equal(rem.dueReminders([khach({ status: 'approved' })], TRUA).length, 0);
  assert.equal(rem.dueReminders([khach({ reminded_at: 'x' })], TRUA).length, 0);
  const luc = h => Date.parse('2026-12-31T00:00:00Z') + (h - 7) * 3600e3; // h = giờ VN
  const cu = khach({ created_at: '2026-12-30T00:00:00Z' });
  assert.deepEqual([7, 8, 20, 21].map(h => rem.dueReminders([cu], luc(h)).length), [0, 1, 1, 0]);
});

test('tin nhắc che số điện thoại, ghi rõ chờ bao lâu, khách chờ lâu đứng trước', () => {
  const due = rem.dueReminders([khach(), khach({ id: 'KS2', name: 'Anh Nam', shop_name: '', phone: '0912345678', ref: 'k7f2', created_at: new Date(TRUA - 5 * 3600e3).toISOString() })], TRUA);
  const t = rem.reminderText(due, TRUA);
  assert.doesNotMatch(t, /0977000222|0912345678/);
  assert.match(t, /^2 khách sỉ đang chờ duyệt/);
  assert.match(t, /Anh Nam – .*chờ 5 giờ, từ bài đăng\n- Chị Hoa \(Hoa Store\) – .*chờ 45 phút\n/);
});

test('mỗi khách nhắc đúng một lần; gửi hỏng thì lượt sau thử lại', async () => {
  const c = customers.register({ phone: '0977000666', password: 'matkhau1', name: 'Shop Chờ' });
  const now = Date.parse(c.created_at) + 3600e3;
  const trua = Date.parse(new Date(now + 7 * 3600e3).toISOString().slice(0, 10) + 'T05:00:00Z') + 86400e3;
  const gui = [];
  assert.equal(await rem.runOnce({ customers, alert: async () => false, now: trua }), 0);
  assert.equal(await rem.runOnce({ customers, alert: async t => { gui.push(t); return true; }, now: trua }), 1);
  assert.equal(await rem.runOnce({ customers, alert: async t => { gui.push(t); return true; }, now: trua + 600e3 }), 0);
  assert.equal(gui.length, 1);
});

test('đăng ký từ bài đăng: giữ mã bài, chỉ admin thấy; thống kê chỉ có số đếm', () => {
  const a = customers.register({ phone: '0977000777', password: 'matkhau1', name: 'Từ Bài', ref: { code: 'k7f2', clicked_at: '2026-12-31T04:00:00Z' } });
  customers.register({ phone: '0977000888', password: 'matkhau1', name: 'Tự Vào', ref: null });
  const full = customers.getAll().find(c => c.id === a.id);
  assert.equal('ref' in a, false);
  assert.equal(customers.adminView(full).ref, 'k7f2');
  assert.equal(JSON.stringify(customers.adminView(full)).includes(full.pass.hash), false);
  customers.setStatus(a.id, 'approved');
  const rep = postRef.report([], new Date(Date.now() - 3600e3).toISOString(), Date.now(), customers.getAll());
  assert.deepEqual(rep.signups, { k7f2: { signups: 1, approved: 1 } });
  assert.doesNotMatch(JSON.stringify(rep), /Từ Bài|0977000777/);
  assert.deepEqual(postRef.report([], new Date(Date.now() + 3600e3).toISOString(), Date.now(), customers.getAll()).signups, {});
});

test('khách quay lại sau khi được duyệt: ghi giờ một lần; khách cũ không bị báo "chưa quay lại"', () => {
  const v = customers.register({ phone: '0977000999', password: 'matkhau1', name: 'Quay Lại' });
  const lay = () => customers.getAll().find(c => c.id === v.id);
  assert.equal(customers.markSeenApproved(lay()).seen_approved_at, undefined); // đang chờ duyệt thì không ghi
  customers.setStatus(v.id, 'approved');
  assert.equal(customers.adminView(lay()).seen_approved_at, null);
  const gio = customers.markSeenApproved(lay()).seen_approved_at;
  assert.ok(Date.parse(gio));
  assert.equal(customers.markSeenApproved(lay()).seen_approved_at, gio);
  customers.setStatus(v.id, 'disabled'); customers.setStatus(v.id, 'approved');
  assert.equal(lay().seen_approved_at, gio);
  assert.equal(customers.markSeenApproved(null), null);
  const cu = customers.createByAdmin({ phone: '0966000111', name: 'Khách Cũ' }).customer;
  assert.equal(customers.adminView(customers.getAll().find(c => c.id === cu.id)).seen_approved_at, undefined);
});
