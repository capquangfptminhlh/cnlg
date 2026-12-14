'use strict';
const { test, describe, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hm-cod5-'));
process.env.HM_ORDERS_FILE = path.join(tmp, 'orders.json');
process.env.HM_PAYMENTS_FILE = path.join(tmp, 'payments.json');

const orderStore = require('../services/orderStore');
const payments = require('../services/payments');
const relay = require('../services/dropbuyRelay');
const fulfillment = require('../services/dropbuyOrderFulfillment');
const { buildCustomerMessage } = require('../services/customerMessage');

const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

after(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe('COD cọc trước 5% & Zalo hỗ trợ 0769888839', () => {
  test('tính đúng 5% tiền cọc COD và kiểm tra số tiền cần chuyển khoản', () => {
    assert.equal(payments.COD_DEPOSIT_PERCENT, 5);
    assert.equal(payments.ORDER_SUPPORT_ZALO, '0769888839');
    assert.equal(payments.codDepositAmount(200000), 10000);
    assert.equal(payments.codDepositAmount(169000), 8450);
    // 200.000đ tiền hàng + 30.000đ ship = 230.000đ -> cọc 5% tiền hàng (10.000đ) + 30.000đ ship = 40.000đ
    assert.equal(payments.codDepositAmount(230000, 5, 30000), 40000);
    assert.equal(payments.dueAmountForOrder({ payment_method: 'COD', total_amount: 230000, deposit_amount: 40000 }), 40000);
    assert.equal(payments.dueAmountForOrder({ payment_method: 'COD', total_amount: 200000, deposit_amount: 10000 }), 10000);
    assert.equal(payments.dueAmountForOrder({ payment_method: 'BANK', total_amount: 200000 }), 200000);
  });

  test('webhook ngân hàng nhận đúng cọc 5% cho đơn COD → chuyển sang CONFIRMED và không cho nhận trùng', () => {
    const order = orderStore.createOrder({
      customer: { name: 'Anh Minh', phone: '0912345678', address: '12 Nguyễn Trãi' },
      items: [{ id: 1, name: 'Cáp sạc', price: 170000, quantity: 1 }],
      total_amount: 200000,
      payment_method: 'COD',
      deposit_percent: 5,
      deposit_amount: 10000,
      cod_amount: 190000
    });
    assert.equal(order.status, 'PENDING_PAYMENT');
    assert.equal(order.deposit_amount, 10000);
    assert.equal(order.cod_amount, 190000);

    const emitted = [];
    const io = { to: () => ({ emit: (ev, payload) => emitted.push({ ev, payload }) }) };
    const sepay = (id, amount, content) => payments.fromSepay({
      id,
      transferType: 'in',
      transferAmount: amount,
      content,
      gateway: 'TPBank',
      transactionDate: '2026-12-03 10:15:00'
    })[0];

    // Thiếu cọc: mới chuyển 4.000đ trên mức cọc 10.000đ
    const under = payments.handleTransaction(sepay(101, 4000, `HOANGMINH ${order.id}`), {
      confirm: (id) => relay.confirmPayment(id, io)
    });
    assert.equal(under.result, 'UNDERPAID');
    assert.equal(orderStore.getOrderById(order.id).status, 'PENDING_PAYMENT');

    // Chuyển nốt 6.000đ -> đủ 10.000đ (5%) -> CONFIRMED
    const done = payments.handleTransaction(sepay(102, 6000, `HOANGMINH ${order.id}`), {
      confirm: (id) => relay.confirmPayment(id, io)
    });
    assert.equal(done.result, 'CONFIRMED_MULTI');
    const confirmedOrder = orderStore.getOrderById(order.id);
    assert.equal(confirmedOrder.status, 'CONFIRMED');
    assert.ok(confirmedOrder.deposit_paid_at);
    assert.equal(emitted[0].ev, 'PAYMENT_CONFIRMED');
    assert.equal(emitted[0].payload.status, 'CONFIRMED');

    // Giao dịch mới đến sau khi đã nhận cọc -> ALREADY_PAID
    const extra = payments.handleTransaction(sepay(103, 10000, `HOANGMINH ${order.id}`), {
      confirm: (id) => relay.confirmPayment(id, io)
    });
    assert.equal(extra.result, 'ALREADY_PAID');
  });

  test('chia tiền thu hộ (COD) sang DropBuy tự trừ đi tiền đã cọc 5%', () => {
    const order = {
      payment_method: 'COD',
      total_amount: 200000,
      shipping_fee: 30000,
      deposit_amount: 10000,
      cod_amount: 190000,
      items: [{ variation_id: 'v1', price: 50000, quantity: 1 }, { variation_id: 'v2', price: 120000, quantity: 1 }]
    };
    const depots = [
      { code: 'DP-1', lines: [{ variation_id: 'v1', quantity: 1 }] },
      { code: 'DP-2', lines: [{ variation_id: 'v2', quantity: 1 }] }
    ];
    const cods = fulfillment.codPerDepot(order, depots);
    assert.deepEqual(cods, [70000, 120000]);
    assert.equal(cods.reduce((a, b) => a + b, 0), 190000);
  });

  test('tin nhắn gửi khách có đủ cọc 5%, COD còn lại và Zalo hỗ trợ 0769888839', () => {
    const msg = buildCustomerMessage({
      id: 'HM12345678',
      status: 'CONFIRMED',
      payment_method: 'COD',
      total_amount: 200000,
      deposit_amount: 10000,
      cod_amount: 190000,
      customer: { name: 'Lan' },
      items: [{ name: 'Tai nghe', quantity: 1 }]
    }, { trackUrl: 'https://besi.com.vn/?tra-cuu=HM12345678' });
    assert.match(msg.text, /đã cọc trước 5%: 10\.000đ/);
    assert.match(msg.text, /thanh toán khi nhận hàng: 190\.000đ/);
    assert.match(msg.text, /0769888839/);
  });
});

describe('Giao diện khách hàng & Quản trị xử lý đơn hàng', () => {
  test('cú pháp JS mặt khách và admin đều hợp lệ', () => {
    for (const file of ['public/app.js', 'public/account.js', 'public/admin.js']) {
      assert.doesNotThrow(() => new vm.Script(read(file), { filename: file }));
    }
  });

  test('trang khách hàng có thông báo cọc 5% COD thân thiện và Zalo hỗ trợ đơn hàng 0769888839', () => {
    const html = read('public/index.html');
    const app = read('public/app.js');
    const account = read('public/account.js');
    assert.match(html, /id="codDepositBox"/);
    assert.match(html, /id="summaryCodGoodsDeposit"/);
    assert.match(html, /id="summaryCodShip"/);
    assert.match(html, /Cọc trước 5%/);
    assert.match(read('server.js'), /codDepositAmount\(total_amount,\s*depositPercent,\s*netShippingFee\)/);
    assert.match(app, /checkoutEstimatedShipping/);
    assert.doesNotMatch(html, /bom hàng/i); // Không dùng từ nặng lời trước mặt khách
    assert.match(html, /https:\/\/zalo\.me\/0769888839/);
    assert.match(html, /0769888839/);
    assert.match(app, /0769888839/);
    assert.match(account, /0769888839/);
  });

  test('trang admin có đầy đủ nút Xử lý đơn hàng, Đơn hàng đã hoàn thành, Huỷ đơn hàng và chọn Tình trạng đơn hàng', () => {
    const adminHtml = read('public/admin.html');
    const adminJs = read('public/admin.js');
    assert.match(adminHtml, /Tình trạng đơn hàng/);
    assert.match(adminHtml, /Xử lý đơn hàng/);
    assert.match(adminHtml, /id="payCodDeposit"/);
    assert.match(adminJs, /Xử lý đơn hàng/);
    assert.match(adminJs, /Đơn hàng đã hoàn thành/);
    assert.match(adminJs, /Huỷ đơn hàng/);
    assert.match(adminJs, /handleOrderStatusSelect/);
    assert.match(adminJs, /ord-status-select/);
    assert.match(adminJs, /Đã nhận cọc/);
  });
});
