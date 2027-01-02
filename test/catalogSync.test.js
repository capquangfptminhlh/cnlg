const test = require('node:test');
const assert = require('node:assert/strict');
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

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
process.env.WHOLESALE_CURSOR_FILE = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'wholesale-')), 'cursor.json');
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

test('Quét tồn kho nền không gửi phiên đăng nhập; kiểm tra lúc đặt đơn vẫn dùng phiên', async () => {
  catalog = [product(1)];
  const opts = [];
  scraper.fetchStockMap = async (ids, config, o = {}) => { opts.push(!!o.anonymous); return new Map(ids.map(id => [id, true])); };
  await realtimeSync.runStockSync();
  await realtimeSync.liveCheck([1]);
  assert.deepEqual(opts, [true, false]);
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
