'use strict';
/**
 * Kiểm tra giá + tồn kho DropBuy của đúng món khách đang quan tâm (chọn phân loại / thêm vào giỏ).
 * Chỉ mở trang thì KHÔNG gọi. Giới hạn: mỗi món 1 lần / 6 giờ, cả cửa hàng tối đa 60 món / giờ.
 * DropBuy đã cảnh báo (dropbuySyncMode.stopped) → không gọi. Tắt hẳn: DROPBUY_CLICK_CHECKS=0.
 */
const syncMode = require('./dropbuySyncMode');

const HOUR = 3600e3;
const PER_PRODUCT_MS = 6 * HOUR;
const MAX_PER_HOUR = 60; // trần cứng; DROPBUY_CLICK_CHECKS_PER_HOUR chỉ giảm được
const perHour = () => {
  const n = Number(process.env.DROPBUY_CLICK_CHECKS_PER_HOUR);
  return Number.isFinite(n) && n >= 0 ? Math.min(MAX_PER_HOUR, n) : MAX_PER_HOUR;
};

function createInterestCheck({ liveCheck, now = Date.now }) {
  const last = new Map(); // id → lúc kiểm tra gần nhất
  let recent = []; // các lần gọi trong 1 giờ qua

  async function check(id) {
    if (process.env.DROPBUY_CLICK_CHECKS === '0') return { checked: false, reason: 'off' };
    if (syncMode.stopped()) return { checked: false, reason: 'stopped' };
    const t = now();
    if (last.has(id) && t - last.get(id) < PER_PRODUCT_MS) return { checked: false, reason: 'recent' };
    recent = recent.filter(x => t - x < HOUR);
    if (recent.length >= perHour()) return { checked: false, reason: 'limit' };
    // Ghi nhận trước khi gọi: nhiều khách bấm cùng lúc vẫn chỉ gọi 1 lần, lỗi cũng không gọi dồn
    recent.push(t);
    last.set(id, t);
    if (last.size > 5000) for (const [k, v] of last) if (t - v >= PER_PRODUCT_MS) last.delete(k);
    const r = await liveCheck([id]);
    return { checked: !!r?.ok, changed: !!r?.changed?.length };
  }
  return { check };
}

module.exports = { createInterestCheck };
