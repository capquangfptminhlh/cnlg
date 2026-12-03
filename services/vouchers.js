const fs = require('fs');
const path = require('path');

const DEFAULT_PATH = path.join(__dirname, '../data/vouchers.json');
const CODE_RE = /^[A-Z0-9_-]{3,24}$/;
const SCOPES = ['shop', 'product', 'category'];
const TYPES = ['percent', 'fixed', 'shipping'];

function storePath() {
  return process.env.VOUCHER_STORE_PATH || DEFAULT_PATH;
}

function readAll() {
  try {
    const file = storePath();
    if (!fs.existsSync(file)) return [];
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    return Array.isArray(raw) ? raw : [];
  } catch (e) {
    return [];
  }
}

function writeAll(list) {
  const file = storePath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp.${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(list, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

function normalizeCode(raw) {
  return String(raw || '').trim().toUpperCase();
}

function normalizePhone(raw) {
  const digits = String(raw || '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('84') && digits.length >= 10) return '0' + digits.slice(2);
  return digits;
}

function parseVnTimestamp(raw, endOfDay = false) {
  const s = String(raw || '').trim();
  if (!s) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    return Date.parse(`${s}${endOfDay ? 'T23:59:59.999+07:00' : 'T00:00:00.000+07:00'}`);
  }
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(s)) {
    return Date.parse(`${s}:00+07:00`);
  }
  const ts = Date.parse(s);
  return Number.isFinite(ts) ? ts : null;
}

function startTimestamp(startsAt) {
  return parseVnTimestamp(startsAt, false);
}

function expiryTimestamp(expiresAt) {
  return parseVnTimestamp(expiresAt, true);
}

function isNotStarted(voucher, nowMs = Date.now()) {
  const ts = startTimestamp(voucher?.starts_at);
  return ts != null && nowMs < ts;
}

function isExpired(voucher, nowMs = Date.now()) {
  const ts = expiryTimestamp(voucher?.expires_at);
  return ts != null && nowMs > ts;
}

function voucherStatus(voucher, nowMs = Date.now()) {
  if (!voucher || !voucher.active) return 'disabled';
  if (isNotStarted(voucher, nowMs)) return 'upcoming';
  if (isExpired(voucher, nowMs)) return 'expired';
  const maxUses = Number(voucher.max_uses) || 0;
  const usedCount = Number(voucher.used_count) || 0;
  if (maxUses > 0 && usedCount >= maxUses) return 'exhausted';
  return 'active';
}

function isAvailable(voucher, nowMs = Date.now()) {
  return voucherStatus(voucher, nowMs) === 'active';
}

function sanitizeRecord(v) {
  const scope = SCOPES.includes(v?.scope) ? v.scope : 'shop';
  const type = TYPES.includes(v?.type) ? v.type : 'fixed';
  return {
    ...v,
    scope,
    type,
    product_ids: Array.isArray(v?.product_ids) ? [...new Set(v.product_ids.map(Number).filter(n => Number.isInteger(n) && n > 0))] : [],
    categories: Array.isArray(v?.categories) ? [...new Set(v.categories.map(c => String(c || '').trim()).filter(Boolean))] : [],
    starts_at: v?.starts_at || null,
    expires_at: v?.expires_at || null,
    per_user_limit: Math.max(0, Math.round(Number(v?.per_user_limit) || 0)),
    new_customer_only: Boolean(v?.new_customer_only),
    used_count: Math.max(0, Math.round(Number(v?.used_count) || 0)),
    total_discount_given: Math.max(0, Math.round(Number(v?.total_discount_given) || 0)),
    phone_usage: (v?.phone_usage && typeof v.phone_usage === 'object' && !Array.isArray(v.phone_usage)) ? v.phone_usage : {},
    status: voucherStatus(v)
  };
}

function listVouchers() {
  const orderRank = { active: 0, upcoming: 1, exhausted: 2, expired: 3, disabled: 4 };
  return readAll()
    .map(sanitizeRecord)
    .sort((a, b) => {
      const ra = orderRank[a.status] ?? 9;
      const rb = orderRank[b.status] ?? 9;
      if (ra !== rb) return ra - rb;
      return String(b.updated_at || b.created_at || '').localeCompare(String(a.updated_at || a.created_at || ''));
    });
}

function listPublicVouchers(nowMs = Date.now()) {
  return readAll()
    .map(sanitizeRecord)
    .filter(v => v.public_hint === true && voucherStatus(v, nowMs) === 'active')
    .map(v => ({
      code: v.code,
      title: v.title,
      scope: v.scope,
      type: v.type,
      value: v.value,
      max_discount: v.max_discount || 0,
      min_order: v.min_order || 0,
      product_ids: v.scope === 'product' ? v.product_ids : [],
      categories: v.scope === 'category' ? v.categories : [],
      per_user_limit: v.per_user_limit || 0,
      new_customer_only: !!v.new_customer_only,
      starts_at: v.starts_at || null,
      expires_at: v.expires_at || null
    }));
}

function upsertVoucher(input) {
  const code = normalizeCode(input?.code);
  if (!CODE_RE.test(code)) {
    throw new Error('Mã voucher phải dài 3–24 ký tự, chỉ gồm chữ in hoa, số, gạch ngang (-) hoặc gạch dưới (_).');
  }
  const scope = SCOPES.includes(input?.scope) ? input.scope : 'shop';
  const type = TYPES.includes(input?.type) ? input.type : '';
  if (!type) throw new Error('Loại giảm giá phải là %, số tiền cố định hoặc hỗ trợ phí vận chuyển.');

  const value = Math.round(Number(input?.value) || 0);
  if (type === 'percent' && (value < 1 || value > 90)) {
    throw new Error('Mức giảm theo % phải từ 1% đến 90%.');
  }
  if ((type === 'fixed' || type === 'shipping') && (value < 1000 || value > 50000000)) {
    throw new Error(type === 'shipping' ? 'Mức hỗ trợ ship phải từ 1.000đ trở lên.' : 'Mức giảm cố định phải từ 1.000đ trở lên.');
  }

  const productIds = scope === 'product'
    ? [...new Set((Array.isArray(input?.product_ids) ? input.product_ids : []).map(Number).filter(n => Number.isInteger(n) && n > 0))]
    : [];
  const categories = scope === 'category'
    ? [...new Set((Array.isArray(input?.categories) ? input.categories : []).map(c => String(c || '').trim()).filter(Boolean))]
    : [];
  if (scope === 'product' && !productIds.length) {
    throw new Error('Voucher theo sản phẩm phải chọn ít nhất 1 sản phẩm áp dụng.');
  }
  if (scope === 'category' && !categories.length) {
    throw new Error('Voucher theo ngành hàng phải chọn ít nhất 1 danh mục áp dụng.');
  }

  const maxDiscount = Math.max(0, Math.round(Number(input?.max_discount) || 0));
  const minOrder = Math.max(0, Math.round(Number(input?.min_order) || 0));
  const maxUses = Math.max(0, Math.round(Number(input?.max_uses) || 0));
  const perUserLimit = Math.max(0, Math.round(Number(input?.per_user_limit) || 0));

  const rawStart = String(input?.starts_at || '').trim();
  if (rawStart && startTimestamp(rawStart) == null) throw new Error('Thời gian bắt đầu không hợp lệ.');
  const rawExp = String(input?.expires_at || '').trim();
  if (rawExp && expiryTimestamp(rawExp) == null) throw new Error('Thời gian kết thúc không hợp lệ.');
  if (rawStart && rawExp && startTimestamp(rawStart) >= expiryTimestamp(rawExp)) {
    throw new Error('Thời gian kết thúc phải sau thời gian bắt đầu.');
  }

  const defaultTitle = type === 'percent'
    ? `Giảm ${value}%${maxDiscount > 0 ? ` tối đa ${maxDiscount.toLocaleString('vi-VN')}đ` : ''}`
    : type === 'shipping'
      ? `Freeship tối đa ${value.toLocaleString('vi-VN')}đ`
      : `Giảm ${value.toLocaleString('vi-VN')}đ`;
  const title = String(input?.title || '').trim().slice(0, 120) || defaultTitle;

  const now = new Date().toISOString();
  const list = readAll();
  const idx = list.findIndex(v => v.code === code);
  const existing = idx >= 0 ? list[idx] : null;
  const record = {
    code,
    title,
    scope,
    type,
    value,
    max_discount: maxDiscount,
    min_order: minOrder,
    max_uses: maxUses,
    per_user_limit: perUserLimit,
    new_customer_only: Boolean(input?.new_customer_only),
    product_ids: productIds,
    categories,
    used_count: existing ? Number(existing.used_count) || 0 : 0,
    total_discount_given: existing ? Number(existing.total_discount_given) || 0 : 0,
    phone_usage: existing?.phone_usage && typeof existing.phone_usage === 'object' ? existing.phone_usage : {},
    starts_at: rawStart || null,
    expires_at: rawExp || null,
    active: input?.active !== false,
    public_hint: Boolean(input?.public_hint),
    created_at: existing?.created_at || now,
    updated_at: now
  };
  if (idx >= 0) list[idx] = record;
  else list.unshift(record);
  writeAll(list);
  return sanitizeRecord(record);
}

function toggleVoucher(rawCode, active) {
  const code = normalizeCode(rawCode);
  const list = readAll();
  const idx = list.findIndex(v => v.code === code);
  if (idx === -1) return null;
  list[idx].active = active === undefined ? !list[idx].active : Boolean(active);
  list[idx].updated_at = new Date().toISOString();
  writeAll(list);
  return sanitizeRecord(list[idx]);
}

function deleteVoucher(rawCode) {
  const code = normalizeCode(rawCode);
  const list = readAll();
  const next = list.filter(v => v.code !== code);
  if (next.length === list.length) return false;
  writeAll(next);
  return true;
}

function computeEligibleSubtotal(voucher, subtotal, lines) {
  const goodsTotal = Math.max(0, Math.round(Number(subtotal) || 0));
  if (voucher.scope === 'shop' || !Array.isArray(lines) || !lines.length) {
    if (voucher.scope === 'product' && (!Array.isArray(lines) || !lines.length)) return 0;
    if (voucher.scope === 'category' && (!Array.isArray(lines) || !lines.length)) return 0;
    return goodsTotal;
  }
  if (voucher.scope === 'product') {
    const idSet = new Set((voucher.product_ids || []).map(Number));
    return Math.round(lines.reduce((s, l) => s + (idSet.has(Number(l.id)) ? (Number(l.price) || 0) * (Number(l.quantity) || 1) : 0), 0));
  }
  if (voucher.scope === 'category') {
    const catSet = new Set((voucher.categories || []).map(c => String(c || '').trim().toLowerCase()));
    return Math.round(lines.reduce((s, l) => s + (catSet.has(String(l.category || '').trim().toLowerCase()) ? (Number(l.price) || 0) * (Number(l.quantity) || 1) : 0), 0));
  }
  return goodsTotal;
}

function evaluateVoucher({
  code: rawCode,
  subtotal,
  shippingFee = null,
  lines = null,
  phone = '',
  isReturningCustomer = null,
  nowMs = Date.now()
}) {
  const code = normalizeCode(rawCode);
  if (!code) return { ok: false, error: 'Vui lòng nhập mã giảm giá.' };
  if (!CODE_RE.test(code)) return { ok: false, error: 'Mã giảm giá không đúng định dạng.' };

  const goodsTotal = Math.max(0, Math.round(Number(subtotal) || 0));
  if (!(goodsTotal > 0)) return { ok: false, error: 'Giỏ hàng chưa có sản phẩm hợp lệ.' };

  const rawVoucher = readAll().find(v => v.code === code);
  if (!rawVoucher) return { ok: false, error: `Mã "${code}" không tồn tại hoặc chưa được kích hoạt.` };
  const voucher = sanitizeRecord(rawVoucher);

  const st = voucherStatus(voucher, nowMs);
  if (st === 'disabled') return { ok: false, error: `Mã "${code}" hiện đang tạm ngưng.` };
  if (st === 'upcoming') {
    const sTxt = new Date(startTimestamp(voucher.starts_at)).toLocaleString('vi-VN');
    return { ok: false, error: `Mã "${code}" sẽ mở lúc ${sTxt}.` };
  }
  if (st === 'expired') return { ok: false, error: `Mã "${code}" đã hết hạn sử dụng.` };
  if (st === 'exhausted') return { ok: false, error: `Mã "${code}" đã hết lượt sử dụng.` };

  const normPhone = normalizePhone(phone);
  if (voucher.per_user_limit > 0 && normPhone) {
    const usedByPhone = Number(voucher.phone_usage?.[normPhone] || 0);
    if (usedByPhone >= voucher.per_user_limit) {
      return {
        ok: false,
        error: `SĐT này đã dùng hết ${voucher.per_user_limit} lượt áp dụng mã "${code}".`
      };
    }
  }
  if (voucher.new_customer_only && isReturningCustomer === true) {
    return { ok: false, error: `Mã "${code}" chỉ áp dụng cho khách hàng mới đặt đơn đầu tiên tại BESI.` };
  }

  const eligibleSubtotal = computeEligibleSubtotal(voucher, goodsTotal, lines);
  if (eligibleSubtotal <= 0) {
    const reason = voucher.scope === 'product'
      ? `Giỏ hàng chưa có sản phẩm thuộc danh sách áp dụng của mã "${code}".`
      : `Giỏ hàng chưa có sản phẩm thuộc ngành hàng áp dụng của mã "${code}".`;
    return { ok: false, error: reason };
  }

  const minOrder = Number(voucher.min_order) || 0;
  if (eligibleSubtotal < minOrder) {
    return {
      ok: false,
      error: `Mã "${code}" áp dụng cho từ ${minOrder.toLocaleString('vi-VN')} đ${voucher.scope === 'shop' ? ' tiền hàng' : ' sản phẩm hợp lệ'} (hiện có ${eligibleSubtotal.toLocaleString('vi-VN')} đ).`
    };
  }

  if (voucher.type === 'shipping') {
    const shipVal = shippingFee == null ? null : Math.max(0, Math.round(Number(shippingFee) || 0));
    if (shipVal == null) {
      return {
        ok: true,
        code: voucher.code,
        title: voucher.title,
        scope: voucher.scope,
        type: voucher.type,
        value: voucher.value,
        discount: 0,
        goods_discount: 0,
        shipping_discount: 0,
        pending_shipping: true,
        eligible_subtotal: eligibleSubtotal,
        subtotal: goodsTotal,
        discounted_subtotal: goodsTotal,
        voucher
      };
    }
    const maxShipOff = voucher.max_discount > 0 ? Math.min(Number(voucher.value), voucher.max_discount) : Number(voucher.value);
    const shippingDiscount = Math.max(0, Math.min(shipVal, maxShipOff));
    return {
      ok: true,
      code: voucher.code,
      title: voucher.title,
      scope: voucher.scope,
      type: voucher.type,
      value: voucher.value,
      discount: shippingDiscount,
      goods_discount: 0,
      shipping_discount: shippingDiscount,
      pending_shipping: false,
      eligible_subtotal: eligibleSubtotal,
      subtotal: goodsTotal,
      discounted_subtotal: goodsTotal,
      voucher
    };
  }

  let rawDiscount = voucher.type === 'percent'
    ? Math.round(eligibleSubtotal * (Number(voucher.value) || 0) / 100)
    : Math.round(Number(voucher.value) || 0);

  if (voucher.type === 'percent' && Number(voucher.max_discount) > 0) {
    rawDiscount = Math.min(rawDiscount, Number(voucher.max_discount));
  }
  const maxAllowed = Math.max(0, goodsTotal - 1000);
  const goodsDiscount = Math.max(0, Math.min(rawDiscount, maxAllowed, eligibleSubtotal));
  if (goodsDiscount <= 0) {
    return { ok: false, error: `Giá trị đơn hàng quá nhỏ để áp dụng mã "${code}".` };
  }

  return {
    ok: true,
    code: voucher.code,
    title: voucher.title,
    scope: voucher.scope,
    type: voucher.type,
    value: voucher.value,
    discount: goodsDiscount,
    goods_discount: goodsDiscount,
    shipping_discount: 0,
    pending_shipping: false,
    eligible_subtotal: eligibleSubtotal,
    subtotal: goodsTotal,
    discounted_subtotal: goodsTotal - goodsDiscount,
    voucher
  };
}

function consumeVoucher(rawCode, meta = {}) {
  const code = normalizeCode(rawCode);
  if (!code) return null;
  const list = readAll();
  const idx = list.findIndex(v => v.code === code);
  if (idx === -1) return null;
  const opts = typeof meta === 'object' && meta !== null ? meta : {};
  list[idx].used_count = (Number(list[idx].used_count) || 0) + 1;
  if (Number(opts.discountGiven) > 0) {
    list[idx].total_discount_given = (Number(list[idx].total_discount_given) || 0) + Math.round(Number(opts.discountGiven));
  }
  const normPhone = normalizePhone(opts.phone);
  if (normPhone) {
    if (!list[idx].phone_usage || typeof list[idx].phone_usage !== 'object') list[idx].phone_usage = {};
    list[idx].phone_usage[normPhone] = (Number(list[idx].phone_usage[normPhone]) || 0) + 1;
  }
  list[idx].updated_at = new Date().toISOString();
  writeAll(list);
  return sanitizeRecord(list[idx]);
}

module.exports = {
  normalizeCode,
  normalizePhone,
  isNotStarted,
  isExpired,
  voucherStatus,
  isAvailable,
  listVouchers,
  listPublicVouchers,
  upsertVoucher,
  toggleVoucher,
  deleteVoucher,
  evaluateVoucher,
  consumeVoucher
};
