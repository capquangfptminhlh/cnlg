const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
process.env.DROPBUY_STOP_FILE = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'view-')), 'stop.json');
const { createViewRefresh } = require('../services/viewRefresh');
const syncMode = require('../services/dropbuySyncMode');
const UA = 'Mozilla/5.0 (Windows NT 10.0) Chrome/130';
const range = (a, n) => Array.from({ length: n }, (_, i) => a + i);

function setup() {
  const calls = [];
  let t = 1e12;
  const v = createViewRefresh({ now: () => t, delayMs: 1e6, refresh: async ids => { calls.push(ids); } });
  return { v, calls, wait: ms => { t += ms; } };
}

test('Mặc định tắt; bot không kích hoạt', async () => {
  const { v, calls } = setup();
  delete process.env.DROPBUY_VIEW_REFRESH;
  v.seen([1], UA); await v.flush();
  process.env.DROPBUY_VIEW_REFRESH = '1';
  v.seen([1], 'Googlebot/2.1'); v.seen([1], ''); await v.flush();
  assert.equal(calls.length, 0);
});

test('Khách xem tới đâu cập nhật tới đó; món đã cập nhật trong 24 giờ thì bỏ qua', async () => {
  const { v, calls, wait } = setup();
  v.seen(range(1, 24), UA); await v.flush();
  v.seen(range(1, 24), UA); await v.flush();
  v.seen(range(25, 24), UA); await v.flush();
  assert.deepEqual(calls.map(c => [c[0], c.length]), [[1, 24], [25, 24]]);
  wait(25 * 3600e3);
  v.seen([1], UA); await v.flush();
  assert.deepEqual(calls[2], [1]);
});

test('Tối đa 50 món mỗi lô, 200 món và 10 lô mỗi giờ; hết lượt không dồn sang giờ sau', async () => {
  const { v, calls, wait } = setup();
  for (let i = 0; i < 8; i++) { v.seen(range(1000 * (i + 1), 100), UA); await v.flush(); }
  assert.ok(calls.every(c => c.length <= 50));
  assert.equal(calls.flat().length, 200);
  wait(3600e3); await v.flush();
  assert.equal(calls.flat().length, 200);
  for (let i = 0; i < 20; i++) { v.seen([50000 + i], UA); await v.flush(); }
  assert.equal(calls.length, 14);
});

test('DropBuy cảnh báo → dừng', async () => {
  const { v, calls } = setup();
  syncMode.stop('Cảnh cáo');
  v.seen([1], UA); await v.flush();
  assert.equal(calls.length, 0);
});
