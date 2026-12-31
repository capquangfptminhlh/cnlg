'use strict';
/**
 * Nhắc CHỦ SHOP khi có khách sỉ đăng ký mà chưa được duyệt.
 *
 * Lúc khách đăng ký, chủ shop đã được báo một lần; lỡ tin đó thì khách chờ mãi mà không ai biết.
 * Ở đây: quá 30 phút chưa duyệt thì nhắc thêm ĐÚNG MỘT LẦN cho mỗi khách, gộp chung một tin,
 * chỉ từ 8h đến 21h giờ Việt Nam. Không gửi gì cho khách, không tự duyệt.
 */
const { maskPhone } = require('./security');

const WAIT_MS = 30 * 60e3;
const MAX_AGE_MS = 7 * 86400e3;
const vnHour = now => new Date(now + 7 * 3600e3).getUTCHours();

/** Khách đang chờ duyệt cần nhắc ngay bây giờ (chờ lâu nhất đứng trước). */
function dueReminders(list, now = Date.now()) {
  const h = vnHour(now);
  if (h < 8 || h >= 21) return [];
  return (list || [])
    .filter(c => c.status === 'pending' && !c.reminded_at)
    .filter(c => { const age = now - Date.parse(c.created_at); return age >= WAIT_MS && age <= MAX_AGE_MS; })
    .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
}

function waitText(ms) {
  const m = Math.round(ms / 60e3);
  if (m < 60) return `${m} phút`;
  if (m < 48 * 60) return `${Math.floor(m / 60)} giờ`;
  return `${Math.floor(m / 1440)} ngày`;
}

function reminderText(due, now = Date.now()) {
  const lines = due.slice(0, 10).map(c => `- ${c.name}${c.shop_name ? ` (${c.shop_name})` : ''} – ${maskPhone(c.phone)}, chờ ${waitText(now - Date.parse(c.created_at))}${c.ref ? ', từ bài đăng' : ''}`);
  if (due.length > 10) lines.push(`- và ${due.length - 10} khách nữa`);
  return `${due.length} khách sỉ đang chờ duyệt, chưa xem được giá sỉ:\n${lines.join('\n')}\nDuyệt ở Admin → Khách sỉ.`;
}

/** Một lượt kiểm. Gửi không được (chưa nối bot, mất mạng) thì không đánh dấu, lượt sau thử lại. */
async function runOnce({ customers, alert, now = Date.now() }) {
  const due = dueReminders(customers.getAll(), now);
  if (!due.length) return 0;
  const sent = await alert(reminderText(due, now));
  if (!sent) return 0;
  customers.markReminded(due.map(c => c.id), new Date(now).toISOString());
  return due.length;
}

function start(deps, everyMs = 10 * 60e3) {
  const t = setInterval(() => { runOnce(deps).catch(e => console.warn('[Khách sỉ] Không nhắc được:', e.message)); }, everyMs);
  if (t.unref) t.unref();
  return t;
}

module.exports = { WAIT_MS, dueReminders, reminderText, waitText, runOnce, start };
