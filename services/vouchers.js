const fs = require('fs');
const path = require('path');

const DEFAULT_PATH = path.join(__dirname, '../data/vouchers.json');
const CODE_RE = /^[A-Z0-9_-]{3,24}$/;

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

function expiryTimestamp(expiresAt) {
  const s = String(expiresAt || '').trim();
  if (!s) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return Date.parse(`${s}T23:59:59.999+07:00`);
  const ts = Date.parse(s);
  return Number.isFinite(ts) ? ts : null;
}

function isExpired(voucher, nowMs = Date.now()) {
  const ts = expiryTimestamp(voucher?.expires_at);
  return ts != null && nowMs > ts;
}

function isAvailable(voucher, nowMs = Date.now()) {
  if (!voucher || !voucher.active) return false;
  if (isExpired(voucher, nowMs)) return false;
  const maxUses = Number(voucher.max_uses) || 0;
  const usedCount = Number(voucher.used_count) || 0;
  if (maxUses > 0 && usedCount >= maxUses) return false;
  return true;
}

function listVouchers() {
  const list = readAll();
  return list.sort((a, b) => {
    if (Boolean(a.active) !== Boolean(b.active)) return a.active ? -1 : 1;
    return String(b.updated_at || b.created_at || '').localeCompare(String(a.updated_at || a.created_at || ''));
  });
}

function listPublicVouchers(nowMs = Date.now()) {
  return listVouchers()
    .filter(v => v.public_hint === true && isAvailable(v, nowMs))
    .map(v => ({
      code: v.code,
      title: v.title,
      type: v.type,
      value: v.value,
      max_discount: v.max_discount || 0,
      min_order: v.min_order || 0,
      expires_at: v.expires_at || null
    }));
}

function upsertVoucher(input) {
  const code = normalizeCode(input?.code);
  if (!CODE_RE.test(code)) {
    throw new Error('Mã voucher phải dài 3–24 ký tự, chỉ gồm chữ in hoa, số, gạch ngang (-) hoặc gạch dưới (_).');
  }
  const type = input?.type === 'percent' ? 'percent' : input?.type === 'fixed' ? 'fixed' : '';
  if (!type) throw new Error('Loại giảm giá phải là phần trăm (%) hoặc số tiền cố định (đ).');

  const value = Math.round(Number(input?.value) || 0);
  if (type === 'percent' && (value < 1 || value > 90)) {
    throw new Error('Mức giảm theo % phải từ 1% đến 90%.');
  }
  if (type === 'fixed' && (value < 1000 || value > 50000000)) {
    throw new Error('Mức giảm cố định phải từ 1.000đ trở lên.');
  }

  const maxDiscount = Math.max(0, Math.round(Number(input?.max_discount) || 0));
  const minOrder = Math.max(0, Math.round(Number(input?.min_order) || 0));
  const maxUses = Math.max(0, Math.round(Number(input?.max_uses) || 0));
  const rawExp = String(input?.expires_at || '').trim();
  if (rawExp && expiryTimestamp(rawExp) == null) {
    throw new Error('Ngày hết hạn không hợp lệ.');
  }
  const title = String(input?.title || '').trim().slice(0, 120)
    || (type === 'percent'
      ? `Giảm ${value}%${maxDiscount > 0 ? ` tối đa ${maxDiscount.toLocaleString('vi-VN')}đ` : ''}`
      : `Giảm ${value.toLocaleString('vi-VN')}đ`);

  const now = new Date().toISOString();
  const list = readAll();
  const idx = list.findIndex(v => v.code === code);
  const existing = idx >= 0 ? list[idx] : null;
  const record = {
    code,
    title,
    type,
    value,
    max_discount: maxDiscount,
    min_order: minOrder,
    max_uses: maxUses,
    used_count: existing ? Number(existing.used_count) || 0 : 0,
    expires_at: rawExp || null,
    active: input?.active !== false,
    public_hint: Boolean(input?.public_hint),
    created_at: existing?.created_at || now,
    updated_at: now
  };
  if (idx >= 0) list[idx] = record;
  else list.unshift(record);
  writeAll(list);
  return record;
}

function toggleVoucher(rawCode, active) {
  const code = normalizeCode(rawCode);
  const list = readAll();
  const idx = list.findIndex(v => v.code === code);
  if (idx === -1) return null;
  list[idx].active = active === undefined ? !list[idx].active : Boolean(active);
  list[idx].updated_at = new Date().toISOString();
  writeAll(list);
  return list[idx];
}

function deleteVoucher(rawCode) {
  const code = normalizeCode(rawCode);
  const list = readAll();
  const next = list.filter(v => v.code !== code);
  if (next.length === list.length) return false;
  writeAll(next);
  return true;
}

function evaluateVoucher({ code: rawCode, subtotal, nowMs = Date.now() }) {
  const code = normalizeCode(rawCode);
  if (!code) return { ok: false, error: 'Vui lòng nhập mã giảm giá.' };
  if (!CODE_RE.test(code)) return { ok: false, error: 'Mã giảm giá không đúng định dạng.' };

  const goodsTotal = Math.max(0, Math.round(Number(subtotal) || 0));
  if (!(goodsTotal > 0)) return { ok: false, error: 'Giỏ hàng chưa có sản phẩm hợp lệ.' };

  const voucher = readAll().find(v => v.code === code);
  if (!voucher) return { ok: false, error: `Mã "${code}" không tồn tại hoặc chưa được kích hoạt.` };
  if (!voucher.active) return { ok: false, error: `Mã "${code}" hiện đang tạm ngưng.` };
  if (isExpired(voucher, nowMs)) return { ok: false, error: `Mã "${code}" đã hết hạn sử dụng.` };
  const maxUses = Number(voucher.max_uses) || 0;
  const usedCount = Number(voucher.used_count) || 0;
  if (maxUses > 0 && usedCount >= maxUses) {
    return { ok: false, error: `Mã "${code}" đã hết lượt sử dụng.` };
  }
  const minOrder = Number(voucher.min_order) || 0;
  if (goodsTotal < minOrder) {
    return {
      ok: false,
      error: `Mã "${code}" áp dụng cho đơn hàng từ ${minOrder.toLocaleString('vi-VN')} đ tiền hàng (hiện tại ${goodsTotal.toLocaleString('vi-VN')} đ).`
    };
  }

  let rawDiscount = voucher.type === 'percent'
    ? Math.round(goodsTotal * (Number(voucher.value) || 0) / 100)
    : Math.round(Number(voucher.value) || 0);

  if (voucher.type === 'percent' && Number(voucher.max_discount) > 0) {
    rawDiscount = Math.min(rawDiscount, Number(voucher.max_discount));
  }
  const maxAllowed = Math.max(0, goodsTotal - 1000);
  const discount = Math.max(0, Math.min(rawDiscount, maxAllowed));
  if (discount <= 0) {
    return { ok: false, error: `Giá trị đơn hàng quá nhỏ để áp dụng mã "${code}".` };
  }

  return {
    ok: true,
    code: voucher.code,
    title: voucher.title,
    type: voucher.type,
    value: voucher.value,
    discount,
    subtotal: goodsTotal,
    discounted_subtotal: goodsTotal - discount,
    voucher
  };
}

function consumeVoucher(rawCode) {
  const code = normalizeCode(rawCode);
  if (!code) return null;
  const list = readAll();
  const idx = list.findIndex(v => v.code === code);
  if (idx === -1) return null;
  list[idx].used_count = (Number(list[idx].used_count) || 0) + 1;
  list[idx].updated_at = new Date().toISOString();
  writeAll(list);
  return list[idx];
}

module.exports = {
  normalizeCode,
  isExpired,
  isAvailable,
  listVouchers,
  listPublicVouchers,
  upsertVoucher,
  toggleVoucher,
  deleteVoucher,
  evaluateVoucher,
  consumeVoucher
};
