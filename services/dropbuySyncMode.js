'use strict';
/**
 * Quét nền DropBuy: MẶC ĐỊNH TẮT (DropBuy giới hạn số sản phẩm lấy mỗi giờ và phạt khi vượt).
 * Bật bằng DROPBUY_BACKGROUND_SYNC=1 – nên có đồng ý của DropBuy trước. Khi bật chỉ quét nhỏ giọt (realtimeSync.js).
 * DropBuy cảnh báo / từ chối (HTTP 403, 429) → dừng hẳn, ghi ra file; khởi động lại vẫn dừng.
 * Chỉ quét lại khi chủ shop đã xử lý xong với DropBuy và tự xoá file đó.
 */
const fs = require('fs');
const path = require('path');

const OFF_MESSAGE = 'Quét kho DropBuy đang tắt để tránh bị DropBuy phạt. Chỉ kiểm tra sản phẩm khi khách đặt đơn.';
const STOP_FILE = process.env.DROPBUY_STOP_FILE || path.join(__dirname, '..', 'data', 'dropbuy-sync-stop.json');
const WARNING = /cảnh cáo|quá nhiều sản phẩm|quá nhiều yêu cầu|vui lòng chờ \d+/i;

let stoppedInMemory = false;
let listener = null;

const stopped = () => stoppedInMemory || fs.existsSync(STOP_FILE);
const enabled = () => process.env.DROPBUY_BACKGROUND_SYNC === '1' && !stopped();
/** Chỉ lấy hàng mới: 1 trang (100 SP mới nhất) mỗi ngày, không quét hàng cũ. Bật riêng bằng DROPBUY_NEW_PRODUCTS=1. */
const newProducts = () => (enabled() || process.env.DROPBUY_NEW_PRODUCTS === '1') && !stopped();
/** Tồn kho cả kho đúng 1 vòng/ngày, 1 request mỗi giờ (API công khai, không cần đăng nhập). Bật bằng DROPBUY_DAILY_STOCK=1. */
const dailyStock = () => process.env.DROPBUY_DAILY_STOCK === '1' && !stopped();
/** Gọi DropBuy khi khách / bot chỉ xem trang: không giới hạn được số lượng nên tắt riêng, kể cả khi bật quét nền. */
const liveViews = () => process.env.DROPBUY_LIVE_VIEWS === '1' && !stopped();

function stop(reason) {
  if (stopped()) return;
  stoppedInMemory = true;
  try { fs.writeFileSync(STOP_FILE, JSON.stringify({ at: new Date().toISOString(), reason }, null, 2)); } catch (e) { console.warn('[DropBuy] Không ghi được trạng thái dừng:', e.message); }
  console.warn(`[DropBuy] DỪNG quét nền: ${reason}`);
  if (listener) try { listener(reason); } catch (e) { /* báo lỗi không được thì vẫn dừng */ }
}

/** Xem phản hồi DropBuy; có dấu hiệu bị giới hạn → dừng quét nền. Trả về true nếu bị giới hạn. */
function inspect(status, message) {
  const limited = status === 403 || status === 429 || WARNING.test(String(message || ''));
  if (limited) stop(String(message || `HTTP ${status}`).slice(0, 300));
  return limited;
}
const onStop = fn => { listener = fn; };

module.exports = { enabled, newProducts, dailyStock, liveViews, stopped, stop, inspect, onStop, OFF_MESSAGE };
