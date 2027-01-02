'use strict';
/**
 * Khách tìm kiếm / mở danh mục, xem tới đâu thì cập nhật giá F1 + tồn kho đúng những món đang hiện ra.
 * Trang trả dữ liệu đã lưu ngay, việc này chạy phía sau; có thay đổi thì đẩy qua socket như bình thường.
 * Giới hạn: mỗi món 1 lần / 24 giờ, cả cửa hàng tối đa 200 món và 10 lô mỗi giờ. Hết lượt thì bỏ qua, không dồn lại.
 * Bật bằng DROPBUY_VIEW_REFRESH=1. DropBuy cảnh báo → dropbuySyncMode dừng.
 */
const syncMode = require('./dropbuySyncMode');

const HOUR = 3600e3;
const PER_PRODUCT_MS = 24 * HOUR;
const MAX_PRODUCTS_PER_HOUR = 200;
const MAX_BATCHES_PER_HOUR = 10;
const BATCH = 50;
const BOT_RE = /bot|crawl|spider|slurp|facebookexternalhit|headless|lighthouse|preview|curl|wget|python|node-fetch/i;

const enabled = () => process.env.DROPBUY_VIEW_REFRESH === '1' && !syncMode.stopped();

function createViewRefresh({ refresh, now = Date.now, delayMs = 3000 }) {
  const last = new Map(); // id → lúc cập nhật gần nhất
  const queue = new Set();
  let used = []; // [{ at, n }] trong 1 giờ qua
  let timer = null;
  let running = false;

  async function flush() {
    timer = null;
    if (running || !queue.size) return;
    if (!enabled()) { queue.clear(); return; }
    const t = now();
    used = used.filter(u => t - u.at < HOUR);
    const room = MAX_PRODUCTS_PER_HOUR - used.reduce((s, u) => s + u.n, 0);
    if (room <= 0 || used.length >= MAX_BATCHES_PER_HOUR) { queue.clear(); return; }
    const ids = [...queue].slice(0, Math.min(BATCH, room));
    for (const id of ids) { queue.delete(id); last.set(id, t); }
    used.push({ at: t, n: ids.length }); // ghi trước khi gọi: lỗi cũng tính, không gọi dồn
    running = true;
    try { await refresh(ids); } catch (e) { console.warn('[ViewRefresh]', e.message); } finally { running = false; }
    if (queue.size) schedule();
  }
  function schedule() {
    if (timer) return;
    timer = setTimeout(flush, delayMs);
    timer.unref?.();
  }
  /** ids: các món vừa hiện cho khách */
  function seen(ids, userAgent = '') {
    if (!enabled() || !userAgent || BOT_RE.test(userAgent)) return;
    const t = now();
    for (const id of ids) {
      if (!Number.isSafeInteger(id) || (last.has(id) && t - last.get(id) < PER_PRODUCT_MS)) continue;
      if (queue.size < MAX_PRODUCTS_PER_HOUR) queue.add(id);
    }
    if (queue.size && !running) schedule();
  }
  return { seen, flush };
}

module.exports = { createViewRefresh, enabled };
