const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
process.env.DROPBUY_STOP_FILE = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'interest-')), 'stop.json');
const { createInterestCheck } = require('../services/interestCheck');
const syncMode = require('../services/dropbuySyncMode');

function setup() {
  const calls = [];
  let t = 1e12;
  const c = createInterestCheck({ now: () => t, liveCheck: async ids => { calls.push(ids[0]); return { ok: true, changed: [] }; } });
  return { c, calls, wait: ms => { t += ms; } };
}

test('Mỗi món chỉ kiểm tra 1 lần trong 6 giờ, kể cả nhiều khách bấm cùng lúc', async () => {
  const { c, calls, wait } = setup();
  await Promise.all([c.check(1), c.check(1), c.check(1)]);
  wait(5.9 * 3600e3);
  assert.equal((await c.check(1)).reason, 'recent');
  wait(0.2 * 3600e3);
  await c.check(1);
  assert.deepEqual(calls, [1, 1]);
});

test('Cả cửa hàng tối đa 60 món/giờ; biến môi trường chỉ giảm được, không tăng được', async () => {
  const { c, calls, wait } = setup();
  process.env.DROPBUY_CLICK_CHECKS_PER_HOUR = '9999';
  for (let i = 0; i < 100; i++) await c.check(i);
  assert.equal(calls.length, 60);
  wait(3600e3);
  process.env.DROPBUY_CLICK_CHECKS_PER_HOUR = '5';
  for (let i = 200; i < 220; i++) await c.check(i);
  assert.equal(calls.length, 65);
  delete process.env.DROPBUY_CLICK_CHECKS_PER_HOUR;
});

test('Tắt bằng biến môi trường hoặc DropBuy đã cảnh báo → không gọi', async () => {
  const { c, calls } = setup();
  process.env.DROPBUY_CLICK_CHECKS = '0';
  assert.equal((await c.check(1)).reason, 'off');
  delete process.env.DROPBUY_CLICK_CHECKS;
  syncMode.stop('Cảnh cáo lần 4');
  assert.equal((await c.check(1)).reason, 'stopped');
  assert.equal(calls.length, 0);
});
