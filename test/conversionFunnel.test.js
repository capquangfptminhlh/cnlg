const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = rel => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');

test('Homepage conversion funnel hooks exist without fake urgency or duplicate IDs', () => {
  const html = read('public/index.html');
  assert.match(html, /id="besiFunnelStrip"/);
  assert.match(html, /id="funnelShuffleBtn"/);
  assert.match(html, /id="recentViewedBar"/);
  assert.match(html, /id="drawerSavingsRow"/);
  assert.match(html, /id="drawerDepositHint"/);
  assert.match(html, /id="summarySavingsRow"/);

  const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map(m => m[1]);
  assert.equal(new Set(ids).size, ids.length, 'index.html must not contain duplicate id values');
});

test('app.js and besi-conversion.js implement real savings, recent history, and 5% COD clarity', () => {
  const app = read('public/app.js');
  const conv = read('public/besi-conversion.js');

  assert.match(app, /RECENT_KEY\s*=\s*'hm_recent_v1'/);
  assert.match(app, /function recordRecentlyViewed/);
  assert.match(app, /function renderRecentViewed/);
  assert.match(app, /original_price/);
  assert.match(app, /drawerSavingsRow/);
  assert.match(app, /summarySavingsRow/);
  assert.match(app, /detail-funnel-micro/);

  assert.match(conv, /besi-pick-off/);
  assert.doesNotMatch(conv, /\bfetch\s*\(|XMLHttpRequest/i);

  const combined = `${app}\n${conv}`;
  assert.doesNotMatch(combined, /vừa mua|khách đang xem|SẮP CHÁY KHO|chỉ còn \d+ suất/i);
});

test('Shopee-style interest tracking & focused recommendations stay intact without fake signals', () => {
  const html = read('public/index.html');
  const app = read('public/app.js');
  const mhome = read('public/marketplace-home.js');

  assert.match(html, /id="besiForYouSection"/);
  assert.match(html, /id="besiForYouGrid"/);
  assert.match(html, /id="besiForYouTopics"/);
  assert.match(html, /id="besiForYouResetBtn"/);

  assert.match(app, /INTEREST_KEY\s*=\s*'hm_interest_v1'/);
  assert.match(app, /key:\s*'cap sac',\s*label:\s*'Cáp sạc'/);
  assert.match(app, /const BesiTracker\s*=/);
  assert.match(app, /async function renderForYouSection/);
  assert.match(app, /storefront:interest-updated/);

  assert.match(mhome, /BesiTracker\.getTopInterest/);
  assert.match(mhome, /storefront:interest-updated/);
  assert.doesNotMatch(mhome, /BUYERS|vừa săn thành công|vừa chốt đơn|detailViewerCount|SẮP CHÁY KHO/);
});

test('Retargeting persistence bar, exit-intent modal, and optional Ad Pixels work safely without XSS or fake urgency', () => {
  const html = read('public/index.html');
  const app = read('public/app.js');
  const adminHtml = read('public/admin.html');
  const adminJs = read('public/admin.js');
  const serverJs = read('server.js');
  const seo = require('../services/seo');

  assert.match(html, /id="besiCartRecoveryBar"/);
  assert.match(html, /id="besiExitModal"/);
  const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map(m => m[1]);
  assert.equal(new Set(ids).size, ids.length, 'index.html must not have duplicate IDs');

  assert.match(app, /const BesiPixel\s*=/);
  assert.match(app, /function updateCartRecoveryBar/);
  assert.match(app, /async function openExitRecoveryModal/);
  assert.match(app, /visibilitychange/);
  assert.match(app, /mouseleave/);

  assert.match(adminHtml, /id="trackingPixelForm"/);
  assert.match(adminJs, /\/api\/admin\/tracking/);
  assert.match(serverJs, /\/api\/admin\/tracking/);

  const req = { get: () => 'besi.com.vn', protocol: 'https', originalUrl: '/', query: {}, socket: { remoteAddress: '127.0.0.1' } };
  const cleanHome = seo.renderHomePage(req, {}, 100, {});
  assert.doesNotMatch(cleanHome, /connect\.facebook\.net|analytics\.tiktok\.com|googletagmanager\.com/);

  const xssHome = seo.renderHomePage(req, { tracking: { metaPixelId: '<script>alert(1)</script>', tiktokPixelId: 'bad id!', ga4Id: 'G-12345678' } }, 100, {});
  assert.doesNotMatch(xssHome, /alert\(1\)/);
  assert.doesNotMatch(xssHome, /analytics\.tiktok\.com/);
  assert.match(xssHome, /googletagmanager\.com\/gtag\/js\?id=G-12345678/);

  const validMeta = seo.renderHomePage(req, { tracking: { metaPixelId: '1234567890123' } }, 100, {});
  assert.match(validMeta, /fbq\('init','1234567890123'\)/);
});
