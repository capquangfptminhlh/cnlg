'use strict';
/**
 * Vé giá sỉ theo link bài đăng (?g=...).
 *
 * Vì sao có: bài đăng nhóm Zalo của shop ghi GIÁ SỈ, nhưng người bấm link (chưa đăng ký khách sỉ) lại thấy
 * giá lẻ (+20%) → giá trong bài không mua được → khách bỏ đi. Đợt đăng ra đơn (19/11) là lúc web còn hiện
 * đúng giá trong bài cho mọi người. Vé cho người BẤM TỪ BÀI ĐĂNG xem + mua đúng giá sỉ, không cần đăng ký.
 *
 *  - Ai phát vé: chỉ khách sỉ ĐÃ DUYỆT đang đăng nhập (app CRM của shop đăng nhập bằng tài khoản sỉ rồi gọi
 *    POST /api/account/post-pass). Người ngoài không tự chế được vé (chữ ký HMAC bằng khoá của máy chủ).
 *  - Vé trong link = <id khách phát vé>-<hạn bấm, base36>-<chữ ký>. Không lưu file nào.
 *  - Khách bấm link có vé hợp lệ → cookie `hm_gs` 7 ngày → giá sỉ ở mọi cổng giá và lúc đặt đơn.
 *  - Khoá / bỏ duyệt tài khoản phát vé, hoặc đổi mật khẩu của nó → mọi vé + cookie của nó mất hiệu lực ngay.
 *  - Bot xem trước link / Google không nhận vé → kết quả tìm kiếm vẫn là giá lẻ.
 *  - Tắt hẳn: Admin → Khách sỉ → bỏ tick "Link bài đăng nhóm mở giá sỉ" (config.customerPricing.postLinkWholesale).
 */
const customers = require('./customers');
const { parseCookies, safeEqual } = require('./security');
const { isBot } = require('./postRef');

const PARAM = 'g';
const COOKIE = 'hm_gs';
const LINK_TTL_S = 30 * 24 * 3600; // link trong bài còn bấm được 30 ngày kể từ lúc phát vé
const VIEW_TTL_S = 7 * 24 * 3600;  // sau khi bấm: xem + mua giá sỉ 7 ngày (bằng thời gian nhớ mã bài ?r=)

let enabledFn = () => true;
/** server.js nối công tắc trong cấu hình vào đây (mặc định bật). */
function configure(isEnabledFn) { if (typeof isEnabledFn === 'function') enabledFn = isEnabledFn; }
function isEnabled() { try { return enabledFn() !== false; } catch { return true; } }

const linkSig = (id, exp36, pwv) => customers.signHex(`post-pass:${id}-${exp36}:${pwv || 1}`, 16);
const viewSig = (id, exp, pwv) => customers.signHex(`post-view:${id}.${exp}:${pwv || 1}`, 24);

/** Phát vé cho khách sỉ đã duyệt `c`; không phải khách sỉ đã duyệt → null. */
function issue(c, now = Date.now()) {
  if (!customers.isWholesale(c)) return null;
  const exp = Math.floor(now / 1000) + LINK_TTL_S;
  const exp36 = exp.toString(36);
  return {
    pass: `${c.id}-${exp36}-${linkSig(c.id, exp36, c.pwv)}`,
    param: PARAM,
    expires_at: new Date(exp * 1000).toISOString(),
    view_days: VIEW_TTL_S / 86400
  };
}

/** Khách sỉ đã phát vé này (vé đúng chữ ký, còn hạn, tài khoản vẫn được duyệt) hoặc null. */
function issuerOf(token, now = Date.now()) {
  const t = String(token || '');
  if (t.length < 24 || t.length > 96) return null;
  const i2 = t.lastIndexOf('-');
  const i1 = t.lastIndexOf('-', i2 - 1);
  if (i1 <= 0) return null;
  const id = t.slice(0, i1);
  const exp36 = t.slice(i1 + 1, i2);
  const sig = t.slice(i2 + 1);
  if (!/^[a-z0-9]{4,10}$/.test(exp36) || !/^[a-f0-9]{16}$/.test(sig)) return null;
  if (!(parseInt(exp36, 36) * 1000 > now)) return null;
  const c = customers.getAll().find(x => x.id === id);
  if (!customers.isWholesale(c)) return null;
  return safeEqual(sig, linkSig(id, exp36, c.pwv)) ? c : null;
}

function cookieValue(c, now = Date.now()) {
  const exp = Math.floor(now / 1000) + VIEW_TTL_S;
  return `${c.id}.${exp}.${viewSig(c.id, exp, c.pwv)}`;
}

/** Cookie giá sỉ theo link còn hiệu lực → { issuer_id, expires_at }; không thì null. */
function fromCookieHeader(cookieHeader, now = Date.now()) {
  if (!isEnabled()) return null;
  const raw = parseCookies(cookieHeader)[COOKIE];
  if (!raw || raw.length > 120) return null;
  const parts = raw.split('.');
  if (parts.length !== 3) return null;
  const [id, exp, sig] = parts;
  if (!/^\d{9,11}$/.test(exp) || !(Number(exp) * 1000 > now)) return null;
  const c = customers.getAll().find(x => x.id === id);
  if (!customers.isWholesale(c)) return null;
  if (!safeEqual(sig, viewSig(id, exp, c.pwv))) return null;
  return { issuer_id: c.id, expires_at: new Date(Number(exp) * 1000).toISOString() };
}
const fromRequest = req => fromCookieHeader(req?.headers?.cookie);

/**
 * Express middleware: GET trang (không phải /api/) có ?g=vé hợp lệ → ghi cookie giá sỉ 7 ngày.
 * Gắn luôn cookie vào chính request này để trang ĐẦU TIÊN đã ra giá sỉ (không nháy giá lẻ rồi mới đổi).
 */
function capture(req, res, next) {
  try {
    const token = req.method === 'GET' ? req.query?.[PARAM] : null;
    if (typeof token === 'string' && token && isEnabled()
      && !String(req.path || '').startsWith('/api/') && !isBot(req.get?.('user-agent'))) {
      const issuer = issuerOf(token);
      if (issuer) {
        const secure = req.secure || String(req.get?.('x-forwarded-proto') || '').includes('https');
        const value = cookieValue(issuer);
        res.append('Set-Cookie', `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${VIEW_TTL_S}${secure ? '; Secure' : ''}`);
        const others = String(req.headers.cookie || '').split(';').map(s => s.trim()).filter(s => s && !s.startsWith(`${COOKIE}=`));
        req.headers.cookie = [...others, `${COOKIE}=${value}`].join('; ');
        // Trang trả lời kèm cookie giá sỉ: không để proxy / CDN lưu chung cho người khác
        res.set('Cache-Control', 'private, no-store');
      }
    }
  } catch (e) {
    console.warn('[PostPass] capture:', e.message);
  }
  next();
}

module.exports = { PARAM, COOKIE, LINK_TTL_S, VIEW_TTL_S, configure, isEnabled, issue, issuerOf, cookieValue, fromCookieHeader, fromRequest, capture };
