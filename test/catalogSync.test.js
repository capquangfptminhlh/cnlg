const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
process.env.WHOLESALE_CURSOR_FILE = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'wholesale-')), 'cursor.json');
process.env.DAILY_STOCK_FILE = path.join(path.dirname(process.env.WHOLESALE_CURSOR_FILE), 'stock.json');
process.env.DROPBUY_STOP_FILE = path.join(path.dirname(process.env.WHOLESALE_CURSOR_FILE), 'stop.json');
const scraper = require('../services/dropbuyScraper');
const dropbuySession = require('../services/dropbuySession');

// Catalog giả trong bộ nhớ – không đụng data/products.json
let catalog = [];
scraper.getProducts = () => catalog;
scraper.saveProducts = list => { catalog = list; };
scraper.getConfig = () => ({ dropbuy: { cookieHeader: 'x=1' } });
scraper.fetchWholesalePrices = async () => new Map();
dropbuySession.ensureSession = async () => ({ sid: 's' });

const item = id => ({ product_id: id, unique_id: `v${id}`, product_name: `SP ${id}`, slug: `sp-${id}`, price_public: 100000, product_type: 'P' });
const product = id => ({ id, variation_id: `v${id}`, name: `SP ${id}`, price: 115000, public_price: 100000, dropbuy_cost: 100000, in_stock: true });

const realFetchStockMap = scraper.fetchStockMap;
scraper.fetchStockMap = async () => new Map();
const realtimeSync = require('../services/realtimeSync');

test('Quét đủ nhưng kho tụt hẳn (mất phiên → chỉ thấy kho công khai) → không gỡ SP nào', async () => {
  catalog = Array.from({ length: 100 }, (_, i) => product(i + 1));
  scraper.fetchAllSearchItems = async () => ({ items: Array.from({ length: 10 }, (_, i) => item(i + 1)), totalRecords: 10, complete: true });
  await realtimeSync.runPriceSync();
  assert.equal(catalog.filter(p => p.removed_from_dropbuy).length, 0);
});

test('Quét đủ, kho bình thường → SP không còn trên DropBuy bị gỡ, SP quay lại được mở bán', async () => {
  catalog = Array.from({ length: 100 }, (_, i) => product(i + 1));
  catalog[0].removed_from_dropbuy = true;
  scraper.fetchAllSearchItems = async () => ({ items: Array.from({ length: 95 }, (_, i) => item(i + 1)), totalRecords: 95, complete: true });
  await realtimeSync.runPriceSync();
  assert.equal(catalog.filter(p => p.removed_from_dropbuy).length, 5);
  assert.ok(!catalog.find(p => p.id === 1).removed_from_dropbuy);
});

test('Quét thiếu trang → không gỡ SP nào', async () => {
  catalog = Array.from({ length: 100 }, (_, i) => product(i + 1));
  scraper.fetchAllSearchItems = async () => ({ items: Array.from({ length: 90 }, (_, i) => item(i + 1)), totalRecords: 100, complete: false });
  await realtimeSync.runPriceSync();
  assert.equal(catalog.filter(p => p.removed_from_dropbuy).length, 0);
});

test('liveCheck: searchBySku không thấy và stock = false → tự động đánh dấu removed_from_dropbuy', async () => {
  catalog = [product(1), product(2)];
  scraper.fetchStockMap = async () => new Map([[1, false], [2, true]]);
  scraper.searchBySku = async sku => (sku === 'DB-2' ? { unique_id: 'v2', price_public: 100000 } : null);
  const res = await realtimeSync.liveCheck([1, 2]);
  assert.ok(res.ok);
  assert.equal(catalog.find(p => p.id === 1).removed_from_dropbuy, true);
  assert.equal(catalog.find(p => p.id === 1).in_stock, false);
  assert.equal(catalog.find(p => p.id === 2).removed_from_dropbuy, undefined);
  assert.equal(catalog.find(p => p.id === 2).in_stock, true);
});

test('Vòng giá sỉ: mỗi lượt 1 lô 50 SP, lỗi thì thử lại đúng lô, hết kho thì quay lại đầu', async () => {
  catalog = Array.from({ length: 120 }, (_, i) => product(i + 1));
  const asked = [];
  let fail = false;
  scraper.fetchWholesalePrices = async items => {
    asked.push([items[0].product_id, items.length]);
    const map = new Map(fail ? [] : items.map(i => [i.unique_id, { cost: 80000, public_price: 100000, source: 'F1', fs_program_code: null }]));
    map.failedBatches = fail ? 1 : 0;
    return map;
  };
  assert.equal(await realtimeSync.runWholesaleSync(), 50);
  assert.equal(catalog[0].wholesale_price, 80000);
  assert.equal(catalog[0].dropbuy_cost, 80000);
  assert.equal(catalog[50].wholesale_price, undefined);
  fail = true;
  await assert.rejects(realtimeSync.runWholesaleSync());
  fail = false;
  await realtimeSync.runWholesaleSync();
  await realtimeSync.runWholesaleSync();
  assert.equal(await realtimeSync.runWholesaleSync(), 0);
  assert.deepEqual(asked, [[1, 50], [51, 50], [51, 50], [101, 20], [1, 50]]);
});

test('Quét danh sách định kỳ: chỉ hỏi giá sỉ của SP mới hoặc đổi giá công khai, SP khác giữ giá sỉ cũ', async () => {
  catalog = Array.from({ length: 10 }, (_, i) => ({ ...product(i + 1), wholesale_price: 80000 }));
  const items = Array.from({ length: 11 }, (_, i) => item(i + 1));
  items[2].price_public = 120000;
  scraper.fetchAllSearchItems = async () => ({ items, totalRecords: 11, complete: true });
  let asked = [];
  scraper.fetchWholesalePrices = async list => { asked = list.map(i => i.product_id); return new Map(); };
  await realtimeSync.runPriceSync({ allWholesale: false });
  assert.deepEqual(asked, [3, 11]);
  assert.equal(catalog.find(p => p.id === 5).wholesale_price, 80000);
  await realtimeSync.runPriceSync();
  assert.equal(asked.length, 11);
});

test('Quét nền mặc định tắt: khởi động và "Quét ngay" không gọi DropBuy', async () => {
  delete process.env.DROPBUY_BACKGROUND_SYNC;
  let calls = 0;
  const hit = async () => { calls++; return new Map(); };
  scraper.fetchStockMap = hit; scraper.fetchWholesalePrices = hit;
  scraper.fetchAllSearchItems = async () => { calls++; return { items: [], totalRecords: 0 }; };
  realtimeSync.startRealtimeSync(null);
  await realtimeSync.runFullSync5Min(null);
  const st = realtimeSync.getSyncStatus();
  assert.equal(calls, 0);
  assert.equal(st.active, false);
  assert.equal(st.enabled, false);
});

test('Đặt đơn khi DropBuy từ chối tra cứu: không gỡ SP, dùng dữ liệu đã lưu thay vì báo ngừng kinh doanh', async () => {
  catalog = [product(1)];
  scraper.searchBySku = async () => { throw new Error('lấy quá nhiều sản phẩm'); };
  scraper.fetchStockMap = async () => new Map();
  scraper.fetchWholesalePrices = async () => new Map();
  await realtimeSync.liveCheck([1]);
  assert.ok(!catalog[0].removed_from_dropbuy);
  const detailScraper = require('../services/dropbuyDetailScraper');
  const orig = detailScraper.fetchProductFullDetail;
  detailScraper.fetchProductFullDetail = async () => ({ variations: [] });
  try {
    const r = await require('../services/variants').checkLine(catalog[0], null, { dropbuy: { cookieHeader: 'x=1' } });
    assert.equal(r.ok, true);
    assert.equal(r.live, false);
    assert.equal(r.price, 115000);
  } finally { detailScraper.fetchProductFullDetail = orig; }
});

test('cacheOnly: mở trang SP chưa có bản lưu không gọi DropBuy', async () => {
  const orig = global.fetch;
  let calls = 0;
  global.fetch = async () => { calls++; throw new Error('không được gọi'); };
  try {
    const d = await require('../services/dropbuyDetailScraper').fetchProductFullDetail(product(987654321), false, { cacheOnly: true });
    assert.equal(calls, 0);
    assert.deepEqual(d.variations, []);
  } finally { global.fetch = orig; }
});

test('Vòng quét 1 lần/ngày không bị nhân đôi vào ban đêm', () => {
  const day = 86400e3;
  const RealDate = Date;
  global.Date = class extends RealDate { constructor(...a) { super(...(a.length ? a : ['2027-01-01T19:00:00Z'])); } }; // 02h VN
  try {
    assert.ok(realtimeSync.computeNextDelay({ name: 'price', baseMs: day, failures: 0 }) <= day * 1.2);
    assert.ok(realtimeSync.computeNextDelay({ name: 'stock', baseMs: 300e3, failures: 0 }) >= 300e3 * 2.4);
  } finally { global.Date = RealDate; }
});

test('Lô 50 SP cập nhật cả tồn kho của đúng lô đó', async () => {
  catalog = Array.from({ length: 60 }, (_, i) => product(5000 + i));
  let askedStock = [];
  scraper.fetchWholesalePrices = async () => Object.assign(new Map(), { failedBatches: 0 });
  scraper.fetchStockMap = async ids => { askedStock = ids; return new Map(ids.map(id => [id, id !== 5000])); };
  await realtimeSync.runWholesaleSync();
  assert.equal(askedStock.length, 50);
  assert.equal(catalog[0].in_stock, false);
  assert.equal(catalog[0].price, 115000);
  assert.equal(catalog[1].in_stock, true);
});

test('Nhịp quét không thể đặt dày hơn 50 SP / 5 phút', () => {
  const out = require('node:child_process').execFileSync(process.execPath, ['-e', "const s=require('./services/realtimeSync').getSyncStatus();console.log(s.wholesale.intervalSeconds, s.price.intervalSeconds)"],
    { cwd: path.join(__dirname, '..'), env: { ...process.env, WHOLESALE_SYNC_SECONDS: '5', PRICE_SYNC_SECONDS: '60' } }).toString();
  assert.match(out, /300 86400/);
});

test('Chỉ lấy hàng mới: 1 trang, chỉ hỏi chi tiết SP chưa có, không gỡ và không quét hàng cũ', async () => {
  const detailScraper = require('../services/dropbuyDetailScraper');
  const orig = detailScraper.fetchProductFullDetail;
  process.env.DROPBUY_NEW_PRODUCTS = '1';
  catalog = Array.from({ length: 150 }, (_, i) => ({ ...product(7000 + i), wholesale_price: 80000 }));
  let opts; const details = []; let priced = [];
  scraper.fetchAllSearchItems = async (c, o) => { opts = o; return { items: [7000, 7001, 8000, 8001].map(item), totalRecords: 14000, complete: false }; };
  scraper.fetchWholesalePrices = async l => { priced = l.map(i => i.product_id); return new Map(); };
  detailScraper.fetchProductFullDetail = async p => { details.push(p.id); return {}; };
  try {
    await realtimeSync.runNewProductsSync({ gapMs: 0 });
    const mode = require('../services/dropbuySyncMode');
    assert.equal(mode.newProducts(), true);
    assert.equal(mode.enabled(), false);
  } finally { detailScraper.fetchProductFullDetail = orig; delete process.env.DROPBUY_NEW_PRODUCTS; }
  assert.equal(opts.maxPages, 1);
  assert.deepEqual(priced, [8000, 8001]);
  assert.deepEqual(details, [8000, 8001]);
  assert.equal(catalog.length, 152);
  assert.equal(catalog.filter(p => p.removed_from_dropbuy).length, 0);
});

test('Tồn kho 1 vòng/ngày: mỗi lượt 1 lô 700, xong thì nghỉ tới hôm sau, không gửi phiên đăng nhập', async () => {
  catalog = Array.from({ length: 1000 }, (_, i) => product(i + 1));
  catalog[1].in_stock = false;
  const calls = [];
  scraper.fetchStockMap = async (ids, c, size, o) => { calls.push([ids.length, o.anonymous]); return new Map(ids.map(id => [id, id !== 1])); };
  const t = Date.parse('2027-01-03T00:00:00Z'); const h = 3600e3;
  assert.equal(await realtimeSync.runDailyStock({ now: t }), 2);
  assert.equal(catalog[0].in_stock, false);
  assert.equal(catalog[1].in_stock, true);
  await realtimeSync.runDailyStock({ now: t + h });
  await realtimeSync.runDailyStock({ now: t + 2 * h });
  await realtimeSync.runDailyStock({ now: t + 23 * h });
  assert.deepEqual(calls, [[700, true], [300, true]]);
  scraper.fetchStockMap = async ids => new Map(ids.map(id => [id, false]));
  await assert.rejects(realtimeSync.runDailyStock({ now: t + 25 * h }), /bất thường/);
  assert.equal(catalog[5].in_stock, true);
});

test('DropBuy cảnh báo → dừng hẳn, không thử lại, khởi động lại vẫn dừng', async () => {
  const mode = require('../services/dropbuySyncMode');
  process.env.DROPBUY_BACKGROUND_SYNC = '1';
  const orig = global.fetch;
  let calls = 0;
  let told = '';
  mode.onStop(r => { told = r; });
  assert.equal(mode.enabled(), true);
  global.fetch = async () => { calls++; return { ok: false, status: 400, json: async () => ({ success: false, message: 'Cảnh cáo lần 3: anh/chị lấy quá nhiều sản phẩm trong một giờ.' }) }; };
  try {
    await assert.rejects(realFetchStockMap([1], { dropbuy: {} }));
  } finally { global.fetch = orig; }
  assert.equal(calls, 1);
  assert.match(told, /Cảnh cáo/);
  assert.equal(mode.enabled(), false);
  assert.ok(fs.existsSync(process.env.DROPBUY_STOP_FILE));
  delete process.env.DROPBUY_BACKGROUND_SYNC;
});
