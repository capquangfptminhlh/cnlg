'use strict';
// Vé giá sỉ theo link bài đăng (?g=): người bấm từ bài đăng nhóm thấy + mua đúng giá sỉ ghi trong bài.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

process.env.HM_CUSTOMERS_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hm-pass-cust-'));
process.env.HM_POSTREF_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hm-pass-ref-'));
const express = require('express');
const customers = require('../services/customers');
const cp = require('../services/customerPricing');
const postPass = require('../services/postPass');
const postRef = require('../services/postRef');

const full = id => customers.getAll().find(c => c.id === id);
const HUMAN = { 'user-agent': 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/130 Mobile Safari/537.36 Zalo android/24.11' };
let seq = 0;
function approved(name = 'Shop phát vé') {
  seq += 1;
  const v = customers.register({ phone: `09880001${String(seq).padStart(2, '0')}`, password: 'matkhau1', name });
  customers.setStatus(v.id, 'approved');
  return full(v.id);
}
function listen(app) {
  return new Promise(resolve => { const srv = http.createServer(app).listen(0, '127.0.0.1', () => resolve(srv)); });
}
/** Web thu nhỏ: đúng thứ tự middleware của server.js (mã bài → vé giá sỉ → cổng giá). */
function shop() {
  const app = express();
  app.use(postRef.capture);
  app.use(postPass.capture);
  app.use('/api/products', cp.priceResponses(() => ({})));
  app.get('/api/products', (req, res) => res.json({ success: true, data: [{ id: 1, price: 66000, original_price: 150000 }] }));
  app.get('/', (req, res) => res.json({ tier: cp.tierOf(req) }));
  app.get('/sp/:id', (req, res) => res.json({ tier: cp.tierOf(req) }));
  return app;
}
const passCookie = res => {
  const line = (res.headers.getSetCookie ? res.headers.getSetCookie() : []).find(c => c.startsWith(`${postPass.COOKIE}=`));
  return line ? line.split(';')[0] : '';
};

test.afterEach(() => postPass.configure(() => true));

test('chỉ khách sỉ ĐÃ DUYỆT phát được vé; vé chỉ gồm ký tự an toàn trong link', () => {
  const pending = customers.register({ phone: '0988111001', password: 'matkhau1', name: 'Chờ duyệt' });
  assert.equal(postPass.issue(full(pending.id)), null);
  assert.equal(postPass.issue(null), null);
  const c = approved();
  const out = postPass.issue(c);
  assert.match(out.pass, /^[A-Za-z0-9]+-[a-z0-9]+-[a-f0-9]{16}$/);
  assert.equal(out.param, 'g');
  assert.equal(out.view_days, 7);
  assert.ok(Date.parse(out.expires_at) > Date.now() + 29 * 86400e3);
  assert.equal(postPass.issuerOf(out.pass).id, c.id);
});

test('vé giả / sửa / hết hạn / của tài khoản không còn được duyệt đều bị từ chối', () => {
  const c = approved();
  const { pass } = postPass.issue(c);
  const [id, exp36, sig] = pass.split('-');
  assert.equal(postPass.issuerOf(`${id}-${exp36}-${'0'.repeat(16)}`), null, 'chữ ký giả');
  assert.equal(postPass.issuerOf(`${id}-${(parseInt(exp36, 36) + 999).toString(36)}-${sig}`), null, 'sửa hạn');
  assert.equal(postPass.issuerOf(`KSFFFFFFFFFF-${exp36}-${sig}`), null, 'tài khoản khác');
  assert.equal(postPass.issuerOf(''), null);
  assert.equal(postPass.issuerOf('<script>alert(1)</script>'), null);
  assert.equal(postPass.issuerOf(pass, Date.now() + 31 * 86400e3), null, 'quá 30 ngày');
  // vé cũ phát từ 31 ngày trước cũng hết hạn
  assert.equal(postPass.issuerOf(postPass.issue(c, Date.now() - 31 * 86400e3).pass), null);
});

test('khoá tài khoản phát vé hoặc đổi mật khẩu của nó → vé và cookie giá sỉ mất hiệu lực ngay', () => {
  const c = approved();
  const { pass } = postPass.issue(c);
  const cookie = `${postPass.COOKIE}=${postPass.cookieValue(c)}`;
  assert.equal(cp.tierOfCookie(cookie), 'wholesale');
  customers.resetPassword(c.id, 'matkhaumoi9');
  assert.equal(postPass.issuerOf(pass), null);
  assert.equal(cp.tierOfCookie(cookie), 'retail');

  const d = approved();
  const pass2 = postPass.issue(d).pass;
  const cookie2 = `${postPass.COOKIE}=${postPass.cookieValue(d)}`;
  customers.setStatus(d.id, 'disabled');
  assert.equal(postPass.issuerOf(pass2), null);
  assert.equal(cp.tierOfCookie(cookie2), 'retail');
});

test('cookie giá sỉ theo link: giả / sửa / quá 7 ngày không được giá sỉ', () => {
  const c = approved();
  const good = postPass.cookieValue(c);
  const [id, exp, sig] = good.split('.');
  assert.equal(cp.tierOfCookie(`${postPass.COOKIE}=${good}`), 'wholesale');
  assert.equal(cp.tierOfCookie(`${postPass.COOKIE}=${id}.${Number(exp) + 86400}.${sig}`), 'retail');
  assert.equal(cp.tierOfCookie(`${postPass.COOKIE}=${id}.${exp}.${'a'.repeat(24)}`), 'retail');
  assert.equal(cp.tierOfCookie(`${postPass.COOKIE}=${postPass.cookieValue(c, Date.now() - 8 * 86400e3)}`), 'retail');
  assert.equal(postPass.fromCookieHeader(`${postPass.COOKIE}=${good}`).issuer_id, c.id);
});

test('khách bấm link bài đăng có vé: trang đầu tiên đã là giá sỉ, API trả đúng giá trong bài, không cache chung', async () => {
  const c = approved();
  const { pass } = postPass.issue(c);
  const srv = await listen(shop());
  const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    // khách lạ, không vé: giá lẻ (+20%)
    const guest = await fetch(`${base}/api/products`, { headers: HUMAN });
    assert.equal((await guest.json()).data[0].price, 80000);

    // bấm link trong bài (trang tìm hãng) – ngay lượt tải đầu đã là giá sỉ
    const land = await fetch(`${base}/?q=toocki&r=c1a-xyz&g=${pass}`, { headers: HUMAN });
    assert.equal((await land.json()).tier, 'wholesale');
    const cookie = passCookie(land);
    assert.ok(cookie, 'phải ghi cookie giá sỉ');
    assert.match(land.headers.getSetCookie().find(x => x.startsWith(postPass.COOKIE)), /Max-Age=604800/);
    assert.match(land.headers.getSetCookie().find(x => x.startsWith(postPass.COOKIE)), /HttpOnly/);
    assert.match(land.headers.get('cache-control') || '', /private, no-store/);
    // mã bài ?r= vẫn được ghi như cũ (để biết bài nào ra đơn)
    assert.ok(land.headers.getSetCookie().some(x => x.startsWith(`${postRef.COOKIE}=c1a-xyz.`)));

    // các lượt sau (không còn ?g= trên link): vẫn giá sỉ = đúng giá ghi trong bài
    const api = await fetch(`${base}/api/products`, { headers: { ...HUMAN, cookie } });
    assert.equal((await api.json()).data[0].price, 66000);
    assert.match(api.headers.get('cache-control'), /private/);
    const sp = await fetch(`${base}/sp/131600`, { headers: { ...HUMAN, cookie } });
    assert.equal((await sp.json()).tier, 'wholesale');

    // link trang sản phẩm có vé cũng nhận
    const direct = await fetch(`${base}/sp/131600?g=${pass}`, { headers: HUMAN });
    assert.equal((await direct.json()).tier, 'wholesale');
  } finally {
    srv.close();
  }
});

test('không cấp giá sỉ cho: bot xem trước link, vé sai, lời gọi /api/ có ?g=', async () => {
  const c = approved();
  const { pass } = postPass.issue(c);
  const srv = await listen(shop());
  const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    for (const ua of ['facebookexternalhit/1.1', 'Mozilla/5.0 (compatible; Googlebot/2.1)', 'curl/8.4.0', '']) {
      const res = await fetch(`${base}/?g=${pass}`, { headers: { 'user-agent': ua } });
      assert.equal((await res.json()).tier, 'retail', `bot "${ua}" vẫn giá lẻ`);
      assert.equal(passCookie(res), '');
    }
    const bad = await fetch(`${base}/?g=${pass.slice(0, -4)}0000`, { headers: HUMAN });
    assert.equal((await bad.json()).tier, 'retail');
    assert.equal(passCookie(bad), '');
    const api = await fetch(`${base}/api/products?g=${pass}`, { headers: HUMAN });
    assert.equal((await api.json()).data[0].price, 80000);
    assert.equal(passCookie(api), '');
  } finally {
    srv.close();
  }
});

test('công tắc tắt (postLinkWholesale: false): không phát cookie mới, cookie cũ cũng hết giá sỉ', async () => {
  const c = approved();
  const { pass } = postPass.issue(c);
  const cookie = `${postPass.COOKIE}=${postPass.cookieValue(c)}`;
  assert.equal(cp.normalizeRules({}).postLinkWholesale, true);
  assert.equal(cp.normalizeRules({ postLinkWholesale: false }).postLinkWholesale, false);
  postPass.configure(() => cp.normalizeRules({ postLinkWholesale: false }).postLinkWholesale);
  assert.equal(postPass.isEnabled(), false);
  assert.equal(cp.tierOfCookie(cookie), 'retail');
  const srv = await listen(shop());
  try {
    const res = await fetch(`http://127.0.0.1:${srv.address().port}/?g=${pass}`, { headers: HUMAN });
    assert.equal((await res.json()).tier, 'retail');
    assert.equal(passCookie(res), '');
  } finally {
    srv.close();
  }
});

test('khách sỉ đã đăng nhập không bị ảnh hưởng; vé không làm lộ thông tin khách phát vé ngoài mã tài khoản', () => {
  const c = approved('Tên Không Được Lộ');
  const { pass } = postPass.issue(c);
  assert.equal(cp.tierOfCookie(`${customers.COOKIE}=${customers.sessionToken(c)}`), 'wholesale');
  assert.equal(pass.includes(c.phone), false);
  assert.equal(pass.toLowerCase().includes('lộ'), false);
  assert.ok(pass.startsWith(`${c.id}-`));
});

test('server.js: đã nối vé vào cổng giá, lúc đặt đơn, /api/account/me và công tắc trong trang quản trị', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const iRef = src.indexOf('app.use(postRef.capture);');
  const iPass = src.indexOf('app.use(postPass.capture);');
  const iPrice = src.indexOf("customerPricing.priceResponses(() => readConfig().customerPricing)");
  assert.ok(iRef > 0 && iPass > iRef && iPrice > iPass, 'vé phải được nhận trước cổng giá');
  assert.match(src, /postPass\.configure\(\(\) => customerPricing\.normalizeRules\(readConfig\(\)\.customerPricing\)\.postLinkWholesale\)/);
  assert.match(src, /const pricePass = customers\.isWholesale\(buyer\) \? null : postPass\.fromRequest\(req\);/);
  assert.match(src, /price_pass: 'post-link', price_pass_by: pricePass\.issuer_id/);
  assert.match(src, /app\.post\('\/api\/account\/post-pass', sameOrigin, rateLimit\(/);
  assert.match(src, /via: 'post-link'/);
  const adminHtml = fs.readFileSync(path.join(__dirname, '..', 'public', 'admin.html'), 'utf8');
  const adminJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'admin.js'), 'utf8');
  assert.match(adminHtml, /id="cpPostLink"/);
  assert.match(adminJs, /postLinkWholesale: document\.getElementById\('cpPostLink'\)/);
  assert.match(adminJs, /Giá sỉ · link bài đăng/);
});
