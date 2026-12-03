const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tmpFile = path.join(os.tmpdir(), `hm-vouchers-${process.pid}-${Date.now()}.json`);
process.env.VOUCHER_STORE_PATH = tmpFile;

const vouchers = require('../services/vouchers');

const read = rel => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');

test.after(() => {
  try { fs.unlinkSync(tmpFile); } catch (e) {}
});

test('Voucher CRUD, evaluation rules, caps, expiry, and usage limits work accurately', () => {
  assert.throws(() => vouchers.upsertVoucher({ code: 'a', type: 'fixed', value: 10000 }), /3–24 ký tự/);
  assert.throws(() => vouchers.upsertVoucher({ code: 'BADPCT', type: 'percent', value: 95 }), /1% đến 90%/);

  const vPct = vouchers.upsertVoucher({
    code: 'besi10',
    title: 'Giảm 10% tối đa 30K',
    type: 'percent',
    value: 10,
    max_discount: 30000,
    min_order: 150000,
    max_uses: 2,
    public_hint: true
  });
  assert.equal(vPct.code, 'BESI10');

  vouchers.upsertVoucher({
    code: 'VIP50K',
    type: 'fixed',
    value: 50000,
    min_order: 100000,
    public_hint: false,
    expires_at: '2099-12-31'
  });

  vouchers.upsertVoucher({
    code: 'OLD2020',
    type: 'fixed',
    value: 20000,
    public_hint: true,
    expires_at: '2020-01-01'
  });

  // Min order rejected
  const failMin = vouchers.evaluateVoucher({ code: 'besi10', subtotal: 100000 });
  assert.equal(failMin.ok, false);
  assert.match(failMin.error, /150\.000/);

  // Percent cap respected (10% of 500k = 50k -> capped at 30k)
  const okPct = vouchers.evaluateVoucher({ code: 'BESI10', subtotal: 500000 });
  assert.equal(okPct.ok, true);
  assert.equal(okPct.discount, 30000);
  assert.equal(okPct.discounted_subtotal, 470000);

  // Public list returns only BESI10 (excludes private VIP50K and expired OLD2020)
  const pub = vouchers.listPublicVouchers();
  assert.deepEqual(pub.map(v => v.code), ['BESI10']);

  // Expired voucher rejected
  const failExp = vouchers.evaluateVoucher({ code: 'OLD2020', subtotal: 200000 });
  assert.equal(failExp.ok, false);
  assert.match(failExp.error, /hết hạn/);

  // Consume until max_uses reached
  vouchers.consumeVoucher('BESI10');
  assert.equal(vouchers.evaluateVoucher({ code: 'BESI10', subtotal: 200000 }).ok, true);
  vouchers.consumeVoucher('BESI10');
  const failUses = vouchers.evaluateVoucher({ code: 'BESI10', subtotal: 200000 });
  assert.equal(failUses.ok, false);
  assert.match(failUses.error, /hết lượt/);
  assert.equal(vouchers.listPublicVouchers().length, 0);

  // Never drops subtotal below 1.000đ floor
  vouchers.upsertVoucher({ code: 'BIGFIX', type: 'fixed', value: 200000, min_order: 0 });
  const floorCheck = vouchers.evaluateVoucher({ code: 'BIGFIX', subtotal: 50000 });
  assert.equal(floorCheck.ok, true);
  assert.equal(floorCheck.discount, 49000);
  assert.equal(floorCheck.discounted_subtotal, 1000);

  // Toggle and delete
  const toggled = vouchers.toggleVoucher('VIP50K', false);
  assert.equal(toggled.active, false);
  assert.equal(vouchers.evaluateVoucher({ code: 'VIP50K', subtotal: 200000 }).ok, false);
  assert.equal(vouchers.deleteVoucher('VIP50K'), true);
});

test('Shopee-style scope, freeship, per-phone limit, new customer, and schedule work accurately', () => {
  const cartLines = [
    { id: 101, category: 'Phụ kiện điện thoại', price: 100000, quantity: 2 },
    { id: 202, category: 'Gia dụng', price: 80000, quantity: 1 }
  ];

  // Product scope
  vouchers.upsertVoucher({
    code: 'SP101',
    scope: 'product',
    product_ids: [101],
    type: 'percent',
    value: 10,
    min_order: 150000
  });
  const okProd = vouchers.evaluateVoucher({ code: 'SP101', subtotal: 280000, lines: cartLines });
  assert.equal(okProd.ok, true);
  assert.equal(okProd.discount, 20000); // 10% of 200k only
  const noProd = vouchers.evaluateVoucher({ code: 'SP101', subtotal: 80000, lines: [cartLines[1]] });
  assert.equal(noProd.ok, false);

  // Category scope
  vouchers.upsertVoucher({
    code: 'GIADUNG15K',
    scope: 'category',
    categories: ['Gia dụng'],
    type: 'fixed',
    value: 15000,
    min_order: 50000
  });
  const okCat = vouchers.evaluateVoucher({ code: 'GIADUNG15K', subtotal: 280000, lines: cartLines });
  assert.equal(okCat.ok, true);
  assert.equal(okCat.discount, 15000);

  // Freeship voucher
  vouchers.upsertVoucher({
    code: 'SHIP20K',
    type: 'shipping',
    value: 20000,
    min_order: 100000
  });
  const shipPending = vouchers.evaluateVoucher({ code: 'SHIP20K', subtotal: 280000 });
  assert.equal(shipPending.ok, true);
  assert.equal(shipPending.pending_shipping, true);
  assert.equal(shipPending.shipping_discount, 0);

  const shipApplied = vouchers.evaluateVoucher({ code: 'SHIP20K', subtotal: 280000, shippingFee: 16500 });
  assert.equal(shipApplied.ok, true);
  assert.equal(shipApplied.shipping_discount, 16500);
  assert.equal(shipApplied.goods_discount, 0);
  assert.equal(shipApplied.discount, 16500);

  // Per-phone limit + new customer only
  vouchers.upsertVoucher({
    code: 'NEWUSER1',
    type: 'fixed',
    value: 15000,
    per_user_limit: 1,
    new_customer_only: true
  });
  const failReturning = vouchers.evaluateVoucher({ code: 'NEWUSER1', subtotal: 100000, phone: '0901234567', isReturningCustomer: true });
  assert.equal(failReturning.ok, false);
  assert.match(failReturning.error, /khách hàng mới/);

  vouchers.consumeVoucher('NEWUSER1', { phone: '0901234567', discountGiven: 15000 });
  const failPhoneLimit = vouchers.evaluateVoucher({ code: 'NEWUSER1', subtotal: 100000, phone: '+84901234567', isReturningCustomer: false });
  assert.equal(failPhoneLimit.ok, false);
  assert.match(failPhoneLimit.error, /đã dùng hết/);

  // Upcoming start date
  vouchers.upsertVoucher({
    code: 'FUTURE1',
    type: 'fixed',
    value: 10000,
    starts_at: '2099-01-01T00:00'
  });
  const upcoming = vouchers.evaluateVoucher({ code: 'FUTURE1', subtotal: 100000 });
  assert.equal(upcoming.ok, false);
  assert.match(upcoming.error, /sẽ mở lúc/);
});

test('Storefront, Admin, and Server expose Shopee-style voucher builder & shelf without duplicate IDs', () => {
  const indexHtml = read('public/index.html');
  const appJs = read('public/app.js');
  const adminHtml = read('public/admin.html');
  const adminJs = read('public/admin.js');
  const serverJs = read('server.js');

  assert.match(indexHtml, /id="storeVoucherShelf"/);
  assert.match(indexHtml, /id="checkoutVoucherBox"/);
  assert.match(indexHtml, /id="voucherInput"/);
  assert.match(indexHtml, /id="summaryVoucherRow"/);

  const ids = [...indexHtml.matchAll(/\bid="([^"]+)"/g)].map(m => m[1]);
  assert.equal(new Set(ids).size, ids.length, 'index.html duplicate IDs');

  assert.match(appJs, /hm_saved_voucher/);
  assert.match(appJs, /loadStoreVoucherShelf/);
  assert.match(appJs, /\/api\/vouchers\/validate/);

  assert.match(adminHtml, /id="spvTypeCards"/);
  assert.match(adminHtml, /id="spvPrevTitle"/);
  assert.match(adminHtml, /id="spvProductPicker"/);
  assert.match(adminHtml, /id="spvCategoryPicker"/);
  assert.match(adminJs, /selectVoucherMode/);
  assert.match(adminJs, /applyVoucherPreset/);
  assert.match(adminJs, /generateRandomVoucherCode/);

  assert.match(serverJs, /\/api\/admin\/vouchers\/catalog-lookup/);
  assert.match(serverJs, /isReturningCustomerPhone/);
});
