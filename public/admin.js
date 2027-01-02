const socket = io();

const statProducts = document.getElementById('statProducts');
const statOrders = document.getElementById('statOrders');
const statRevenue = document.getElementById('statRevenue');
const syncNowBtn = document.getElementById('syncNowBtn');
const configForm = document.getElementById('configForm');
const ordersTableBody = document.getElementById('ordersTableBody');

// Form inputs
const cfgSimulationMode = document.getElementById('cfgSimulationMode');
const cfgBankId = document.getElementById('cfgBankId');
const cfgAccountNo = document.getElementById('cfgAccountNo');
const cfgAccountName = document.getElementById('cfgAccountName');

function formatPrice(number) {
  return (number || 0).toLocaleString('vi-VN') + ' đ';
}

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

// API quản trị cần mật khẩu (header x-admin-key). Mật khẩu: biến ADMIN_PASSWORD trong .env,
// hoặc mật khẩu server tự sinh ở data/admin-secret.json (in ra console khi khởi động).
const ADMIN_KEY_STORE = 'hm_admin_key';
socket.on('connect', () => {
  const k = sessionStorage.getItem(ADMIN_KEY_STORE) || '';
  if (k) socket.emit('join-admin', k);
});
async function logoutAdminPortal() {
  if (!(await uiConfirm('Khoá phiên quản trị trên trình duyệt này?'))) return;
  try { await fetch('/api/admin/logout', { method: 'POST', credentials: 'same-origin' }); } catch (e) {}
  try { sessionStorage.removeItem(ADMIN_KEY_STORE); } catch (e) {}
  location.reload();
}
// Hỏi mật khẩu quản trị 1 lần cho mọi request đang chờ; kiểm tra với server trước khi lưu, sai thì hỏi lại.
let adminKeyAsk = null;
function askAdminKey() {
  if (!adminKeyAsk) {
    adminKeyAsk = (async () => {
      let note = '';
      for (;;) {
        const entered = await uiPrompt(`${note}Nhập mật khẩu quản trị (biến ADMIN_PASSWORD trong .env, hoặc mật khẩu tự sinh trong data/admin-secret.json):`, { type: 'password', ok: 'Đăng nhập' });
        if (!entered) return null;
        const r = await fetch('/api/admin/session', { headers: { 'x-admin-key': entered.trim() } });
        if (r.ok) {
          sessionStorage.setItem(ADMIN_KEY_STORE, entered.trim());
          socket.emit('join-admin', entered.trim());
          return entered.trim();
        }
        if (r.status === 429) {
          const j = await r.json().catch(() => ({}));
          await uiAlert(j.error || 'Sai mật khẩu quá nhiều lần, thử lại sau.');
          return null;
        }
        note = 'Sai mật khẩu quản trị. ';
      }
    })().finally(() => setTimeout(() => { adminKeyAsk = null; }, 0));
  }
  return adminKeyAsk;
}

async function adminFetch(url, opts = {}, retry = true) {
  const key = sessionStorage.getItem(ADMIN_KEY_STORE) || '';
  const headers = { ...(opts.headers || {}), ...(key ? { 'x-admin-key': key } : {}) };
  if (opts.body && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
  const res = await fetch(url, { ...opts, headers });
  if (res.status === 401 && retry) {
    sessionStorage.removeItem(ADMIN_KEY_STORE);
    const entered = await askAdminKey();
    if (!entered) throw new Error('Chưa đăng nhập quản trị');
    return adminFetch(url, opts, false);
  }
  if (res.status === 401) {
    sessionStorage.removeItem(ADMIN_KEY_STORE);
    throw new Error('Sai mật khẩu quản trị');
  }
  return res;
}

const STATUS_LABEL = {
  CONFIRMED: ['pending', 'COD – CHỜ XỬ LÝ'],
  PENDING_PAYMENT: ['pending', 'CHỜ THANH TOÁN'],
  PAYMENT_REPORTED: ['reported', 'KHÁCH BÁO ĐÃ CK'],
  PAID: ['paid', 'ĐÃ THANH TOÁN'],
  PROCESSING: ['paid', 'ĐANG XỬ LÝ'],
  COMPLETED: ['paid', 'ĐÃ HOÀN THÀNH'],
  CANCELLED: ['cancelled', 'ĐÃ HUỶ']
};

const ORDER_STATUS_OPTIONS = [
  ['PENDING_PAYMENT', 'Chờ thanh toán / chờ cọc'],
  ['PAYMENT_REPORTED', 'Khách báo đã chuyển khoản'],
  ['CONFIRMED', 'Đã xác nhận COD'],
  ['PAID', 'Đã thanh toán'],
  ['PROCESSING', 'Đang xử lý đơn hàng'],
  ['COMPLETED', 'Đơn hàng đã hoàn thành'],
  ['CANCELLED', 'Huỷ đơn hàng']
];

async function loadData() {
  // Load stats & config
  try {
    const [cfgRes, ordRes, prodRes] = await Promise.all([
      adminFetch('/api/admin/config').then(r => r.json()),
      adminFetch('/api/admin/orders').then(r => r.json()),
      fetch('/api/products?limit=1').then(r => r.json())
    ]);

    // Fill Config
    if (cfgRes.success && cfgRes.data) {
      const cfg = cfgRes.data;
      if (document.getElementById('dropbuyLoginUser')) {
        document.getElementById('dropbuyLoginUser').value = cfg.dropbuy?.username || '';
      }
      cfgSimulationMode.checked = cfg.dropbuy?.simulationMode !== false;
      cfgBankId.value = cfg.bank?.bankId || '970422';
      cfgAccountNo.value = cfg.bank?.accountNo || '';
      cfgAccountName.value = cfg.bank?.accountName || '';
      // Cảnh báo nếu vẫn là số tài khoản mẫu có sẵn trong mã nguồn ban đầu
      const warn = document.getElementById('bankWarning');
      if (warn) warn.style.display = !cfg.bank?.accountNo || cfg.bank.accountNo === '0386888999' ? 'block' : 'none';
    }

    // Fill Stats
    if (prodRes.success) {
      statProducts.innerText = (prodRes.total || 0).toLocaleString('vi-VN');
    }

    if (ordRes.success && ordRes.data) {
      const orders = ordRes.data;
      const real = orders.filter(o => !o.is_test);
      statOrders.innerText = real.length;
      const waiting = real.filter(o => o.dropbuy_sync?.status === 'WAITING_STAFF' && o.status !== 'CANCELLED').length;
      const statWaiting = document.getElementById('statWaiting');
      if (statWaiting) {
        statWaiting.innerText = waiting;
        statWaiting.style.color = waiting ? '#e8462c' : '#16a34a';
      }

      // Giống báo cáo: chuyển khoản đã nhận tiền, COD đã giao xong; bỏ đơn thử
      const revenue = real
        .filter(o => (o.payment_method === 'COD' ? o.status === 'COMPLETED' : ['PAID', 'PROCESSING', 'COMPLETED'].includes(o.status)))
        .reduce((sum, o) => sum + (o.total_amount || 0), 0);
      statRevenue.innerText = formatPrice(revenue);

      renderOrders(orders);
    }

  } catch (err) {
    console.error('Lỗi tải dữ liệu admin:', err);
  }
}

let orderFilterState = { status: 'all', q: '', hideTest: true };

const MODULE_META = {
  'overview': ['Tổng quan & Doanh thu', 'Thống kê doanh thu thực thu, lợi nhuận gộp và sản phẩm bán chạy'],
  'orders': ['Quản lý Đơn hàng', 'Theo dõi, lọc trạng thái và đặt đơn khách sang kho DropBuy'],
  'pricing-rules': ['Công thức Tính giá bán', 'Thiết lập giá gốc CTV/Flash Sale, % lãi mặc định và % lãi theo danh mục'],
  'pricing-products': ['Bảng giá từng Sản phẩm', 'Tra cứu giá vốn và đặt giá bán riêng cho từng sản phẩm trong kho'],
  'auto-order': ['Tự đặt đơn & Thanh toán', 'Cấu hình tự động đẩy đơn sang DropBuy và phương thức thanh toán mở cho khách'],
  'shipping': ['Cấu hình Vận chuyển', 'Thiết lập phí ship thật theo Phường/Xã từ kho DropBuy và hạn thanh toán'],
  'payments': ['Ngân hàng & Đối soát CK', 'Cấu hình tài khoản nhận tiền VietQR và lịch sử Webhook SePay / Casso'],
  'dropbuy': ['Kết nối Kho DropBuy', 'Quản lý tài khoản đại lý DropBuy, đồng bộ Realtime và kiểm tra kết nối API'],
  'product-copy': ['Mô tả sản phẩm', 'Duyệt mô tả riêng của BESI cho sản phẩm bán chạy trước khi hiện trên web'],
  'reviews': ['Đánh giá của khách', 'Duyệt đánh giá thật từ khách đã nhận hàng trước khi hiện trên web'],
  'customers': ['Khách sỉ & Giá lẻ', 'Duyệt tài khoản khách sỉ (đăng nhập mới thấy giá sỉ) và đặt % giá lẻ cho khách chưa đăng nhập'],
  'store-info': ['Thông tin cửa hàng', 'Tên đăng ký, mã số thuế, địa chỉ, hotline, Zalo… hiện trên trang Giới thiệu, Liên hệ, chính sách và dữ liệu cho Google / AI'],
  'vouchers': ['Mã giảm giá (Voucher)', 'Tạo và quản lý mã giảm giá thật áp dụng ngay tại bước đặt hàng'],
  'google-shopping': ['Google Shopping & GMC', 'Kết nối Feed XML chuẩn Google Merchant Center, xác minh miền & đo chuyển đổi Google Ads'],
  'techmall': ['Kho TechMall.vn & Giá riêng', 'Đăng nhập đại lý TechMall lấy giá sỉ, cài đặt % lãi riêng và đồng bộ realtime 5 phút/lần']
};

function toggleAdminSidebar(open) {
  const sb = document.getElementById('adminSidebar');
  const bd = document.getElementById('sidebarBackdrop');
  if (!sb || !bd) return;
  const show = open === undefined ? !sb.classList.contains('open') : !!open;
  sb.classList.toggle('open', show);
  bd.classList.toggle('open', show);
}

function switchAdminModule(modName, pushHash = true) {
  // Hỗ trợ tên cũ 'pricing' / 'order-setup' / 'reports' nếu có bookmark
  const alias = { pricing: 'pricing-rules', 'order-setup': 'auto-order', reports: 'overview' };
  const normalized = alias[modName] || modName;
  const target = MODULE_META[normalized] ? normalized : 'orders';
  document.querySelectorAll('.admin-tab-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.target === target);
  });
  document.querySelectorAll('.admin-module-pane').forEach(pane => {
    pane.classList.toggle('active', pane.dataset.module === target);
  });
  const [title, sub] = MODULE_META[target];
  const titleEl = document.getElementById('topbarModuleTitle');
  const subEl = document.getElementById('topbarModuleSub');
  if (titleEl) titleEl.innerText = title;
  if (subEl) subEl.innerText = sub;
  toggleAdminSidebar(false);
  if (pushHash && history.replaceState) {
    history.replaceState(null, '', '#' + target);
  }
  window.scrollTo({ top: 0, behavior: 'instant' });
  if (target === 'techmall') loadTechmallAll();
  if (target === 'customers') loadCustomers();
  if (target === 'store-info') loadStoreInfo();
  if (target === 'reviews') loadReviews();
  if (target === 'product-copy') loadProductCopy();
  if (target === 'vouchers') loadVouchers();
  if (target === 'google-shopping') loadGoogleShopping();
}

// ───────────── Thông tin cửa hàng (trang Giới thiệu / Liên hệ / chính sách) ─────────────
const SI_FIELDS = { legalName: 'siLegalName', taxId: 'siTaxId', address: 'siAddress', hotline: 'siHotline', zalo: 'siZalo', email: 'siEmail', hours: 'siHours', facebook: 'siFacebook' };
async function loadStoreInfo() {
  try {
    const json = await (await adminFetch('/api/admin/store-info')).json();
    if (!json.success) throw new Error(json.error);
    for (const [k, id] of Object.entries(SI_FIELDS)) document.getElementById(id).value = json.data[k] || '';
    const p = json.policy || {};
    document.getElementById('siPolicy').innerHTML = `Chính sách đang áp dụng: đổi trả <b>${p.returnDays} ngày</b> khi hàng lỗi / giao sai (cửa hàng chịu phí ship), ${p.changeOfMind ? 'nhận' : '<b>không nhận</b>'} đổi ý, bảo hành theo từng sản phẩm (cửa hàng tiếp nhận).`;
  } catch (e) {
    uiAlert('Không tải được thông tin cửa hàng: ' + e.message);
  }
  loadTrackingPixels();
}
async function loadTrackingPixels() {
  try {
    const json = await (await adminFetch('/api/admin/tracking')).json();
    if (!json.success || !json.data) return;
    const m = document.getElementById('trMetaPixelId');
    const t = document.getElementById('trTiktokPixelId');
    const g = document.getElementById('trGa4Id');
    if (m) m.value = json.data.metaPixelId || '';
    if (t) t.value = json.data.tiktokPixelId || '';
    if (g) g.value = json.data.ga4Id || '';
  } catch (e) {}
}
async function saveTrackingPixels(ev) {
  ev.preventDefault();
  const btn = document.getElementById('trSaveBtn');
  if (btn) btn.disabled = true;
  try {
    const res = await adminFetch('/api/admin/tracking', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        metaPixelId: document.getElementById('trMetaPixelId')?.value.trim() || '',
        tiktokPixelId: document.getElementById('trTiktokPixelId')?.value.trim() || '',
        ga4Id: document.getElementById('trGa4Id')?.value.trim() || ''
      })
    });
    const json = await res.json();
    if (!json.success) throw new Error(json.error);
    uiAlert(json.message || 'Đã lưu Pixel bám đuổi.');
  } catch (e) {
    uiAlert('Không lưu được Pixel: ' + e.message);
  } finally {
    if (btn) btn.disabled = false;
  }
}
async function saveStoreInfo(ev) {
  ev.preventDefault();
  const btn = document.getElementById('siSave');
  const body = Object.fromEntries(Object.entries(SI_FIELDS).map(([k, id]) => [k, document.getElementById(id).value.trim()]));
  btn.disabled = true;
  try {
    const json = await (await adminFetch('/api/admin/store-info', { method: 'POST', body: JSON.stringify(body) })).json();
    if (!json.success) throw new Error(json.error);
    for (const [k, id] of Object.entries(SI_FIELDS)) document.getElementById(id).value = json.data[k] || '';
    uiAlert(json.message || 'Đã lưu.');
  } catch (e) {
    uiAlert('Không lưu được: ' + e.message);
  } finally {
    btn.disabled = false;
  }
}

// ───────────── Khách sỉ ─────────────
const CUST_STATUS = { pending: ['Chờ duyệt', '#b45309'], approved: ['Đã duyệt – giá sỉ', '#16a34a'], rejected: ['Từ chối', '#64748b'], disabled: ['Đã khoá', '#dc2626'] };
let custFilter = 'pending';
let custData = { data: [], counts: {}, rules: {} };

function setCustomerBadge(counts) {
  const badge = document.getElementById('navBadgeCustomers');
  if (!badge) return;
  badge.textContent = counts.pending || 0;
  badge.style.display = counts.pending ? '' : 'none';
}

async function loadCustomers() {
  try {
    const json = await (await adminFetch('/api/admin/customers')).json();
    if (!json.success) throw new Error(json.error);
    custData = json;
    const r = json.rules || {};
    document.getElementById('cpMarkup').value = r.markupPercent ?? 20;
    document.getElementById('cpRound').value = r.roundTo ?? 1000;
    document.getElementById('cpCap').checked = r.capAtListed !== false;
    document.getElementById('cpEnabled').checked = r.enabled !== false;
    updateCpExample();
    setCustomerBadge(json.counts);
    if (custFilter === 'pending' && !json.counts.pending) custFilter = 'all';
    renderCustomers();
  } catch (e) {
    document.getElementById('custTableBody').innerHTML = `<tr><td colspan="7" style="color:#ef4444;">${esc(e.message)}</td></tr>`;
  }
}

function updateCpExample() {
  const m = Number(document.getElementById('cpMarkup').value) || 0;
  const round = Number(document.getElementById('cpRound').value) || 1000;
  const ex = Math.ceil(100000 * (1 + m / 100) / round) * round;
  document.getElementById('cpExample').innerHTML = document.getElementById('cpEnabled').checked
    ? `Ví dụ: giá sỉ 100.000 đ → khách lẻ thấy <b>${formatPrice(ex)}</b>${document.getElementById('cpCap').checked ? ' (hoặc bằng giá niêm yết nếu giá niêm yết thấp hơn)' : ''}.`
    : 'Đang tắt: mọi khách đều thấy giá sỉ.';
}
['cpMarkup', 'cpRound', 'cpCap', 'cpEnabled'].forEach(id => document.getElementById(id)?.addEventListener('input', updateCpExample));

async function saveCustomerPricing() {
  try {
    const body = {
      markupPercent: Number(document.getElementById('cpMarkup').value),
      roundTo: Number(document.getElementById('cpRound').value),
      capAtListed: document.getElementById('cpCap').checked,
      enabled: document.getElementById('cpEnabled').checked
    };
    const json = await (await adminFetch('/api/admin/customer-pricing', { method: 'POST', body: JSON.stringify(body) })).json();
    if (!json.success) throw new Error(json.error);
    uiAlert('Đã lưu cách tính giá lẻ.');
  } catch (e) {
    uiAlert('Không lưu được: ' + e.message);
  }
}

/** Chờ duyệt bao lâu rồi – để khách chờ lâu nổi lên. */
function custWait(c) {
  const m = Math.max(0, Math.round((Date.now() - new Date(c.created_at)) / 60e3));
  return m < 60 ? `${m} phút` : m < 2880 ? `${Math.floor(m / 60)} giờ` : `${Math.floor(m / 1440)} ngày`;
}

/** Tin báo khách đã được duyệt: admin tự chép và gửi, web không tự nhắn. */
function approvedMessage(c) {
  return `Chào ${c.name}, tài khoản khách sỉ của bạn trên ${location.origin} đã được duyệt.\n`
    + `Bạn mở lại trang là thấy giá sỉ. Nếu trang hỏi đăng nhập: số điện thoại ${c.phone}, mật khẩu bạn đã đặt lúc đăng ký.`;
}
const showApprovedMessage = (c, lead) => uiPrompt(`${lead}\nSao chép tin dưới đây gửi khách qua Zalo:`, { value: approvedMessage(c), readOnly: true });

function setCustFilter(k) {
  custFilter = k;
  renderCustomers();
}

function renderCustomers() {
  const counts = custData.counts || {};
  const all = custData.data || [];
  const pills = [['all', 'Tất cả', all.length], ['pending', 'Chờ duyệt', counts.pending || 0], ['approved', 'Đã duyệt', counts.approved || 0], ['disabled', 'Đã khoá', counts.disabled || 0], ['rejected', 'Từ chối', counts.rejected || 0]];
  document.getElementById('custFilterPills').innerHTML = pills
    .map(([k, label, n]) => `<button type="button" class="order-pill${custFilter === k ? ' active' : ''}" data-cust-filter="${k}">${label} <span>${n}</span></button>`).join('');
  document.querySelectorAll('[data-cust-filter]').forEach(b => { b.onclick = () => setCustFilter(b.dataset.custFilter); });
  const rows = all.filter(c => custFilter === 'all' || c.status === custFilter);
  const t = iso => (iso ? new Date(iso).toLocaleString('vi-VN', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '–');
  const btn = (c, st, text, cls) => `<button type="button" class="btn ${cls || 'btn-outline'}" style="padding:4px 10px; font-size:12px;" data-cust-id="${esc(c.id)}" data-cust-status="${st}">${text}</button>`;
  document.getElementById('custTableBody').innerHTML = rows.length ? rows.map(c => {
    const [label, color] = CUST_STATUS[c.status] || [c.status, '#64748b'];
    const actions = [
      c.status !== 'approved' ? btn(c, 'approved', '<i class="fa-solid fa-check"></i> Duyệt', 'btn-primary') : '',
      c.status === 'pending' ? btn(c, 'rejected', 'Từ chối') : '',
      c.status === 'approved' && c.seen_approved_at === null ? `<button type="button" class="btn btn-outline" style="padding:4px 10px; font-size:12px;" data-cust-tell="${esc(c.id)}">Báo khách</button>` : '',
      c.status === 'approved' ? btn(c, 'disabled', 'Khoá') : '',
      `<button type="button" class="btn btn-outline" style="padding:4px 10px; font-size:12px;" data-cust-pass="${esc(c.id)}">Đặt lại MK</button>`
    ].join(' ');
    return `<tr>
      <td><strong>${esc(c.name)}</strong>${c.shop_name ? `<div style="font-size:12px; color:#64748b;">${esc(c.shop_name)}</div>` : ''}${c.ref ? '<div style="font-size:12px; color:#0369a1;">Từ bài đăng</div>' : ''}</td>
      <td>${esc(c.phone)} <a href="https://zalo.me/${esc(c.phone)}" target="_blank" rel="noopener" style="font-size:12px;">Zalo</a></td>
      <td style="max-width:220px; font-size:12px;">${esc(c.note || '')}</td>
      <td style="font-size:12px;">${t(c.created_at)}${c.last_login_at ? `<div style="color:#64748b;">Vào gần nhất ${t(c.last_login_at)}</div>` : ''}</td>
      <td>${c.orders || 0} đơn<div style="font-size:12px; color:#64748b;">${formatPrice(c.revenue || 0)}</div></td>
      <td><span style="color:${color}; font-weight:700;">${label}</span>${c.status === 'pending' ? `<div style="font-size:12px; color:#b45309;">Đã chờ ${custWait(c)}</div>` : c.status === 'approved' && c.seen_approved_at === null ? '<div style="font-size:12px; color:#b45309;">Khách chưa quay lại xem</div>' : ''}</td>
      <td style="white-space:nowrap;">${actions}</td>
    </tr>`;
  }).join('') : '<tr><td colspan="7" style="text-align:center; color:#64748b;">Chưa có khách nào ở mục này.</td></tr>';
  document.querySelectorAll('[data-cust-status]').forEach(b => { b.onclick = () => setCustomerStatus(b.dataset.custId, b.dataset.custStatus); });
  document.querySelectorAll('[data-cust-tell]').forEach(b => { b.onclick = () => { const c = all.find(x => x.id === b.dataset.custTell); if (c) showApprovedMessage(c, `${c.name} (${c.phone}) đã được duyệt nhưng chưa quay lại xem giá sỉ.`); }; });
  document.querySelectorAll('[data-cust-pass]').forEach(b => { b.onclick = () => resetCustomerPassword(b.dataset.custPass); });
}

function toggleCustCreate(show) {
  const f = document.getElementById('custCreateForm');
  const open = show ?? f.hidden;
  f.hidden = !open;
  if (open) document.getElementById('ccPhone').focus();
  else f.reset();
}

async function createCustomer(ev) {
  ev.preventDefault();
  const btn = document.getElementById('ccSubmit');
  const val = id => document.getElementById(id).value.trim();
  const body = { phone: val('ccPhone'), name: val('ccName'), shop_name: val('ccShop'), password: val('ccPass'), note: val('ccNote') };
  btn.disabled = true;
  try {
    const json = await (await adminFetch('/api/admin/customers', { method: 'POST', body: JSON.stringify(body) })).json();
    if (!json.success) throw new Error(json.error);
    toggleCustCreate(false);
    custFilter = 'approved';
    loadCustomers();
    const c = json.data;
    const msg = `Chào ${c.name}, shop đã tạo tài khoản khách sỉ cho bạn trên ${location.origin}\n`
      + `- Đăng nhập: bấm nút tài khoản ở góc trên trang\n`
      + `- Số điện thoại: ${c.phone}\n`
      + `- Mật khẩu: ${json.password}\n`
      + `Đăng nhập xong là thấy giá sỉ.`;
    await uiPrompt(`Đã tạo và duyệt ${c.name} (${c.phone}).${json.generated ? ' Mật khẩu do hệ thống tạo – chỉ hiện lần này.' : ''}\nSao chép tin nhắn dưới đây gửi khách qua Zalo:`, { value: msg, readOnly: true });
  } catch (e) {
    uiAlert('Không tạo được: ' + e.message);
  } finally {
    btn.disabled = false;
  }
}

async function setCustomerStatus(id, status) {
  const c = (custData.data || []).find(x => x.id === id);
  const verb = { approved: 'Duyệt cho', rejected: 'Từ chối', disabled: 'Khoá tài khoản' }[status] || 'Đổi trạng thái';
  if (status !== 'approved' && !await uiConfirm(`${verb} ${c ? c.name + ' (' + c.phone + ')' : id}?`)) return;
  try {
    const json = await (await adminFetch(`/api/admin/customers/${encodeURIComponent(id)}/status`, { method: 'POST', body: JSON.stringify({ status }) })).json();
    if (!json.success) throw new Error(json.error);
    loadCustomers();
    if (status === 'approved') showApprovedMessage(json.data, `Đã duyệt ${json.data.name} (${json.data.phone}).`);
  } catch (e) {
    uiAlert('Không cập nhật được: ' + e.message);
  }
}

async function resetCustomerPassword(id) {
  const pwd = await uiPrompt('Mật khẩu mới cho khách (tối thiểu 6 ký tự). Khách sẽ bị đăng xuất khỏi mọi máy:', { ok: 'Đặt lại' });
  if (!pwd) return;
  try {
    const json = await (await adminFetch(`/api/admin/customers/${encodeURIComponent(id)}/password`, { method: 'POST', body: JSON.stringify({ password: pwd }) })).json();
    if (!json.success) throw new Error(json.error);
    uiAlert('Đã đặt lại mật khẩu. Báo khách mật khẩu mới qua Zalo.');
  } catch (e) {
    uiAlert('Không đặt lại được: ' + e.message);
  }
}

socket.on('ADMIN_CUSTOMERS_CHANGED', () => {
  if (document.querySelector('.admin-module-pane[data-module="customers"]')?.classList.contains('active')) loadCustomers();
  else adminFetch('/api/admin/customers').then(r => r.json()).then(j => j.success && setCustomerBadge(j.counts)).catch(() => {});
});


function setOrderQuickFilter(filterKey) {
  orderFilterState.status = filterKey || 'all';
  document.querySelectorAll('#orderFilterPills .order-pill').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.filter === orderFilterState.status);
  });
  if (lastOrders.length) renderOrders(lastOrders);
}

window.addEventListener('DOMContentLoaded', () => {
  const hideTestEl = document.getElementById('orderHideTest');
  if (hideTestEl) orderFilterState.hideTest = !!hideTestEl.checked;

  const initialHash = (location.hash || '').replace(/^#/, '');
  if (initialHash) switchAdminModule(initialHash, false);
  window.addEventListener('hashchange', () => {
    const h = (location.hash || '').replace(/^#/, '');
    if (h) switchAdminModule(h, false);
  });
  const searchEl = document.getElementById('orderSearchInput');
  if (searchEl) {
    searchEl.addEventListener('input', e => {
      orderFilterState.q = String(e.target.value || '').trim().toLowerCase();
      renderOrders(lastOrders);
    });
  }
  if (hideTestEl) {
    hideTestEl.addEventListener('change', e => {
      orderFilterState.hideTest = !!e.target.checked;
      renderOrders(lastOrders);
    });
  }
});

function matchOrderFilter(o, filterKey) {
  if (filterKey === 'waiting') {
    const ready = (o.payment_method === 'COD' && o.status === 'CONFIRMED') || (o.payment_method !== 'COD' && o.status === 'PAID');
    return ready || o.dropbuy_sync?.status === 'WAITING_STAFF' || o.dropbuy_sync?.status === 'FAILED';
  }
  if (filterKey === 'unpaid') return ['PENDING_PAYMENT', 'PAYMENT_REPORTED'].includes(o.status);
  if (filterKey === 'processing') return o.status === 'PROCESSING';
  if (filterKey === 'completed') return o.status === 'COMPLETED';
  if (filterKey === 'cancelled') return o.status === 'CANCELLED';
  return true;
}

function updateOrderFilterCounts(orders) {
  const base = orderFilterState.hideTest ? orders.filter(o => !o.is_test) : orders;
  const setTxt = (id, v) => { const el = document.getElementById(id); if (el) el.innerText = v; };
  setTxt('cntOrderAll', base.length);
  setTxt('cntOrderWaiting', base.filter(o => matchOrderFilter(o, 'waiting')).length);
  setTxt('cntOrderUnpaid', base.filter(o => matchOrderFilter(o, 'unpaid')).length);
  setTxt('cntOrderProcessing', base.filter(o => matchOrderFilter(o, 'processing')).length);
  setTxt('cntOrderCompleted', base.filter(o => matchOrderFilter(o, 'completed')).length);
  setTxt('cntOrderCancelled', base.filter(o => matchOrderFilter(o, 'cancelled')).length);
  setTxt('navBadgeOrders', orders.filter(o => !o.is_test).length);
}

function adminThumbUrl(u) {
  if (!u || typeof u !== 'string') return '';
  const m = u.match(/^https?:\/\/r6[is]\.pen\.dropbuy\.vn\/(md2?\/.*)$/i);
  if (m) return '/cdn/' + m[1];
  if (/^(https?:)?\/\/(?:[\w-]+\.)*dropbuy\.vn(\/|$)/i.test(u)) return '/logo.svg';
  return u;
}

function renderOrders(orders) {
  lastOrders = orders;
  updateOrderFilterCounts(orders);
  let filtered = orders.slice();
  if (orderFilterState.hideTest) filtered = filtered.filter(o => !o.is_test);
  if (orderFilterState.status && orderFilterState.status !== 'all') {
    filtered = filtered.filter(o => matchOrderFilter(o, orderFilterState.status));
  }
  if (orderFilterState.q) {
    const q = orderFilterState.q;
    filtered = filtered.filter(o => {
      const hay = [
        o.id,
        o.dropbuy_sync?.order_code,
        ...(o.dropbuy_sync?.orders || []).map(x => x.code),
        o.dropbuy_sync?.shipping_ref_code,
        o.customer?.name,
        o.customer?.phone,
        o.customer?.address,
        o.customer?.province,
        ...(o.items || []).map(i => i.name + ' ' + (i.sku || ''))
      ].filter(Boolean).join(' ').toLowerCase();
      return hay.includes(q);
    });
  }
  orders = filtered;
  if (orders.length === 0) {
    ordersTableBody.innerHTML = '<tr><td colspan="6" style="text-align:center; color:#64748b; padding:32px;">Không có đơn hàng nào khớp bộ lọc</td></tr>';
    return;
  }

  ordersTableBody.innerHTML = orders.map(o => {
    let [cls, label] = STATUS_LABEL[o.status] || ['pending', o.status];
    const isCodDeposit = o.payment_method === 'COD' && Number(o.deposit_amount) > 0;
    if (isCodDeposit) {
      if (o.status === 'PENDING_PAYMENT') label = `CHỜ CỌC ${o.deposit_percent || 5}% COD`;
      else if (o.status === 'PAYMENT_REPORTED') label = `KHÁCH BÁO CỌC ${o.deposit_percent || 5}%`;
      else if (o.status === 'CONFIRMED') label = `ĐÃ CỌC ${o.deposit_percent || 5}% – CHỜ XỬ LÝ`;
    }
    const cost = (o.items || []).reduce((s, i) => s + (i.dropbuy_cost || 0) * i.quantity, 0);
    const canConfirm = ['PENDING_PAYMENT', 'PAYMENT_REPORTED'].includes(o.status);
    const ds = o.dropbuy_sync || {};
    const dbCode = (ds.orders || []).map(x => x.code).filter(Boolean).join(', ') || ds.order_code || '';
    const dbChip = dbCode
      ? `<div class="ord-db-chip ordered" title="Mã đơn kho DropBuy"><i class="fa-solid fa-box"></i> ${esc(dbCode)}</div>`
      : `<div class="ord-db-chip"><i class="fa-regular fa-clock"></i> Chưa đặt kho</div>`;

    const syncHint = ds.status === 'WAITING_STAFF' ? '<span style="font-size:11.5px; color:#b45309; font-weight:500;">⏳ Chờ đặt sang kho</span>'
      : ds.status === 'WAITING_DROPBUY_LOGIN' ? '<span style="font-size:11.5px; color:#dc2626;">⚠ Chưa đăng nhập kho</span>'
      : ds.status === 'FAILED' ? `<span style="font-size:11.5px; color:#dc2626;">⚠ ${esc(ds.error || 'Lỗi DropBuy')}</span>`
      : ds.status === 'SUBMIT_UNKNOWN' ? `<span style="font-size:11.5px; color:#dc2626;">⚠ ${esc(ds.error)}</span>`
      : ds.status === 'SUBMITTING' ? '<span style="font-size:11.5px; color:#b45309;">Đang gửi sang kho...</span>'
      : ds.status === 'IN_DROPBUY_CART' ? '<span style="font-size:11.5px; color:#059669;">✓ Đã thêm vào giỏ kho</span>' : '';

    const readyForKho = (o.payment_method === 'COD' && o.status === 'CONFIRMED') || (o.payment_method !== 'COD' && o.status === 'PAID');
    const digits = String(o.customer?.phone || '').replace(/\D/g, '').replace(/^84/, '0');
    const fullAddr = [o.customer?.address, o.customer?.ward_name, o.customer?.province_name || o.customer?.province].filter(Boolean).join(', ');
    const timeStr = new Date(o.created_at).toLocaleString('vi-VN', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit', year: 'numeric' });

    const itemRow = i => {
      const thumb = i.image ? `<img class="ord-item-thumb" src="${esc(adminThumbUrl(i.image))}" alt="" loading="lazy" onerror="this.style.display='none'">` : '';
      const title = i.dropbuy_url
        ? `<a class="ord-item-title" href="${esc(i.dropbuy_url)}" target="_blank" rel="noopener">${esc(i.name)}</a>`
        : `<div class="ord-item-title">${esc(i.name)}</div>`;
      return `<div class="ord-item-row">
        ${thumb}
        <div class="ord-item-body">
          ${title}
          <div class="ord-item-meta">
            <span class="ord-qty-pill">×${i.quantity}</span>
            ${i.variant_name ? `<span>[${esc(i.variant_name)}]</span>` : ''}
            ${i.sku ? `<span>${esc(i.sku)}</span>` : ''}
            ${i.dropbuy_cost ? `<span title="Giá vốn DropBuy">Vốn: ${formatPrice(i.dropbuy_cost)}</span>` : ''}
          </div>
        </div>
      </div>`;
    };
    // Đơn gồm nhiều kiện (nhiều nguồn / nhiều kho DropBuy): đặt hàng tách theo từng kiện
    const parcels = o.shipments || [];
    const itemsHtml = parcels.length > 1
      ? parcels.map(sh => `<div class="ord-parcel"><div class="ord-parcel-head">Kiện ${sh.no} · ${esc(parcelLabel(sh.key))} · ship ${sh.fee ? formatPrice(sh.fee) : 'miễn phí'}</div>${(o.items || []).filter(i => (i.shipment_no || 1) === sh.no).map(itemRow).join('')}</div>`).join('')
      : (o.items || []).map(itemRow).join('');

    const coreButtons = `<div class="ord-action-group">
      ${o.status !== 'PROCESSING' ? `<button type="button" class="btn-ord-process btn-sm" onclick="setOrderStatus('${esc(o.id)}', 'PROCESSING')"><i class="fa-solid fa-gears"></i> Xử lý đơn hàng</button>` : ''}
      ${o.status !== 'COMPLETED' ? `<button type="button" class="btn-ord-complete btn-sm" onclick="setOrderStatus('${esc(o.id)}', 'COMPLETED')"><i class="fa-solid fa-circle-check"></i> Đơn hàng đã hoàn thành</button>` : ''}
      ${o.status !== 'CANCELLED' ? `<button type="button" class="btn-ord-cancel btn-sm" onclick="setOrderStatus('${esc(o.id)}', 'CANCELLED')"><i class="fa-solid fa-ban"></i> Huỷ đơn hàng</button>` : ''}
    </div>`;

    let extraActions = '';
    if (canConfirm) {
      extraActions = `<div class="ord-action-group">
        <button type="button" class="btn-check-paid btn-sm" onclick="confirmOrder('${esc(o.id)}')"><i class="fa-solid fa-check"></i> ${isCodDeposit ? `Đã nhận cọc ${o.deposit_percent || 5}%` : 'Đã nhận tiền'}</button>
      </div>`;
    } else if (readyForKho) {
      const locked = ['SUBMITTING', 'SUBMIT_UNKNOWN'].includes(ds.status);
      extraActions = `<div class="ord-action-group">
          <button type="button" class="btn-check-paid btn-sm" onclick="copyReceiver('${esc(o.id)}')"><i class="fa-regular fa-copy"></i> Sao chép ĐC</button>
          <button type="button" class="btn-ghost btn-sm" onclick="attachDropbuyCode('${esc(o.id)}')"><i class="fa-solid fa-hashtag"></i> Nhập mã kho</button>
        </div>
        <details style="font-size:11.5px; width:100%;">
          <summary style="cursor:pointer; color:#ea580c; font-weight:500; user-select:none;">Đặt tự động / chi tiết kho</summary>
          <div style="margin-top:6px; display:flex; flex-direction:column; gap:6px;">
            ${staffBox(o)}
            <div class="ord-action-group">
              <button type="button" class="btn-ghost btn-sm" onclick="pushToDropbuyCart('${esc(o.id)}')"><i class="fa-solid fa-cart-arrow-down"></i> Vào giỏ kho</button>
              ${locked ? '' : `<button type="button" class="btn-primary btn-sm" onclick="placeOnDropbuy('${esc(o.id)}')"><i class="fa-solid fa-bolt"></i> Đặt hộ ngay</button>`}
            </div>
          </div>
        </details>`;
    } else if (o.status === 'PROCESSING') {
      extraActions = `${o.dropbuy_sync?.problem ? `<div style="font-size:11.5px; color:#dc2626;">⚠ ${esc(o.dropbuy_sync.problem)}</div>` : ''}
        ${(ds.orders || []).length || ds.order_id ? `<div class="ord-action-group"><button type="button" class="btn-ghost btn-sm" onclick="cancelOnDropbuy('${esc(o.id)}')">Huỷ trên kho</button></div>` : ''}`;
    }

    const actions = `${extraActions}${coreButtons}`;
    const statusSelectHtml = `<select class="ord-status-select" data-cur="${esc(o.status)}" aria-label="Tình trạng đơn #${esc(o.id)}" onchange="handleOrderStatusSelect('${esc(o.id)}', this)">${ORDER_STATUS_OPTIONS.map(([val, txt]) => `<option value="${val}"${o.status === val ? ' selected' : ''}>${txt}</option>`).join('')}</select>`;

    const grossProfit = ((o.subtotal ?? o.total_amount) - (Number(o.voucher_discount) || 0)) - cost;

    return `
    <tr>
      <td data-label="Thông tin đơn hàng">
        <div class="ord-id-code">#${esc(o.id)}</div>
        <div class="ord-time">${timeStr}</div>
        ${dbChip}
        ${ds.current_label ? `<div style="font-size:11px; color:#059669; margin-top:4px; font-weight:500;">${esc(ds.current_label)}</div>` : ''}
        ${ds.shipping_ref_code ? `<div style="font-size:11px; color:#64748b; margin-top:2px;">VĐ: <code>${esc(ds.shipping_ref_code)}</code></div>` : ''}
      </td>
      <td data-label="Khách hàng">
        <div class="ord-cust-name">${esc(o.customer?.name || '—')}${o.price_tier === 'wholesale' ? ' <span class="ord-tier-tag is-si" title="Khách sỉ đã duyệt – mua giá sỉ">Khách sỉ</span>' : o.price_tier === 'retail' ? ' <span class="ord-tier-tag" title="Khách chưa đăng nhập – mua giá lẻ">Giá lẻ</span>' : ''}</div>
        <div class="ord-cust-phone">
          <span>${esc(o.customer?.phone || '')}</span>
          ${/^0\d{9}$/.test(digits) ? `<a class="ord-zalo-btn" href="https://zalo.me/${digits}" target="_blank" rel="noopener" title="Nhắn Zalo cho khách">Zalo</a>` : ''}
        </div>
        <div class="ord-cust-addr">${esc(fullAddr)}</div>
        ${o.customer?.note ? `<div class="ord-cust-note"><i class="fa-regular fa-note-sticky"></i> ${esc(o.customer.note)}</div>` : ''}
      </td>
      <td data-label="Sản phẩm">
        <div class="ord-item-list">${itemsHtml}</div>
        <div class="ord-summary-foot">
          ${o.shipping_fee != null ? `<span>Ship: <strong>${o.shipping_fee ? formatPrice(o.shipping_fee) : 'Miễn phí'}</strong></span>` : ''}
          ${cost ? `<span class="ord-profit-tag">${grossProfit >= 0 ? 'Lãi gộp: +' : 'Lỗ gộp: '}${formatPrice(grossProfit)}</span>` : ''}
        </div>
      </td>
      <td data-label="Thanh toán" style="white-space:nowrap;">
        <div class="ord-total-val">${formatPrice(o.total_amount)}</div>
        ${o.voucher_code && Number(o.voucher_discount) > 0 ? `<div style="font-size:11px; color:#047857; font-weight:700; margin-bottom:3px;"><i class="fa-solid fa-ticket"></i> ${esc(o.voucher_code)} (-${formatPrice(o.voucher_discount)})</div>` : ''}
        <span class="ord-pay-badge ${o.payment_method === 'COD' ? 'cod' : 'bank'}">${o.payment_method === 'COD' ? (isCodDeposit ? `COD · Cọc ${o.deposit_percent || 5}%${Number(o.shipping_fee) > 0 ? ' + ship' : ''}` : 'COD · Thu hộ') : 'Chuyển khoản'}</span>
        ${isCodDeposit ? `<div style="font-size:11.5px; color:#c2410c; margin-top:4px; font-weight:600;" class="num">Trả trước (${o.deposit_percent || 5}%${Number(o.shipping_fee) > 0 ? ' + ship' : ''}): ${formatPrice(o.deposit_amount)}</div><div style="font-size:11.5px; color:#0f172a;" class="num">Thu hộ COD: ${formatPrice(codToCollect(o))}</div>` : ''}
        ${ds.spend ? `<div style="font-size:11.5px; color:#64748b; margin-top:4px;" class="num">Quỹ kho: -${formatPrice(ds.spend)}</div><div style="font-size:11.5px; color:#059669; font-weight:600;" class="num">Lãi ròng: ${formatPrice(o.total_amount - ds.spend)}</div>` : ''}
        ${o.payment_via ? `<div style="font-size:11px; color:#059669; margin-top:3px;">✓ ${o.payment_via === 'admin' ? 'Xác nhận tay' : `Tự động (${esc(o.payment_via)})`}</div>` : ''}
        ${o.late_payment ? `<div style="font-size:11px; color:#dc2626; margin-top:3px;">⚠ Tiền về sau huỷ: ${formatPrice(o.late_payment.amount)}</div>` : ''}
      </td>
      <td data-label="Tình trạng đơn hàng">
        <div style="display:flex; flex-direction:column; align-items:flex-start; gap:5px;">
          ${o.is_test ? '<span class="status-pill cancelled">Đơn thử</span>' : ''}
          <span class="status-pill ${cls}">${esc(label)}</span>
          ${o.status !== 'PROCESSING' ? `<button type="button" class="btn-ord-process btn-sm" onclick="setOrderStatus('${esc(o.id)}', 'PROCESSING')"><i class="fa-solid fa-play"></i> Xử lý</button>` : ''}
          ${statusSelectHtml}
          ${syncHint}
          ${o.needs_attention && o.status === 'PAYMENT_REPORTED' ? '<span style="font-size:11.5px; color:#dc2626; font-weight:500;">⚠ Báo CK lâu – cần đối soát</span>' : ''}
          ${o.cancel_reason ? `<span style="font-size:11.5px; color:#64748b; max-width:165px;">${esc(o.cancel_reason)}</span>` : ''}
        </div>
      </td>
      <td data-label="Xử lý đơn hàng">
        <div class="ord-actions-col">
          ${actions}
          <div class="ord-sub-links">
            ${o.status !== 'PENDING_PAYMENT' && !o.is_test ? `<button type="button" class="link-btn" onclick="customerMessageFor('${esc(o.id)}')"><i class="fa-regular fa-comment-dots"></i> Tin nhắn khách</button><span>·</span>` : ''}
            <a href="#" onclick="toggleTestOrder('${esc(o.id)}', ${!o.is_test}); return false;">${o.is_test ? 'Bỏ đơn thử' : 'Đơn thử'}</a>
          </div>
        </div>
      </td>
    </tr>`;
  }).join('');
}

let lastOrders = [];
async function pushToDropbuyCart(orderId) {
  if (!await uiConfirm(`Đưa các sản phẩm của đơn #${orderId} vào giỏ hàng DropBuy của bạn?`)) return;
  try {
    const json = await (await adminFetch(`/api/admin/orders/${orderId}/push-dropbuy-cart`, { method: 'POST', body: '{}' })).json();
    if (!json.success) throw new Error(json.error);
    const lines = json.data.pushed.map(p => `• ${p.name}${p.variant_name ? ` [${p.variant_name}]` : ''} × ${p.quantity}${p.in_cart ? '' : ' (KHÔNG thấy trong giỏ!)'}`).join('\n');
    copyReceiver(orderId, true);
    if (await uiConfirm(`${json.message}\n\n${lines}\n\nThông tin người nhận đã được sao chép. Mở giỏ DropBuy ngay?`)) window.open(json.data.cart_url, '_blank', 'noopener');
    loadData();
  } catch (e) {
    uiAlert('Lỗi: ' + e.message);
  }
}

async function customerMessageFor(orderId) {
  try {
    const json = await (await adminFetch(`/api/admin/orders/${orderId}/customer-message`)).json();
    if (!json.success) throw new Error(json.error);
    const d = json.data;
    let copied = false;
    try { await navigator.clipboard.writeText(d.text); copied = true; } catch (e) {}
    const warn = d.local_link ? '\n\n⚠ Link tra cứu đang là địa chỉ máy nội bộ – khách bên ngoài chưa mở được cho tới khi cửa hàng có tên miền (đặt PUBLIC_BASE_URL).' : '';
    if (!copied) await uiPrompt('Sao chép tin nhắn gửi khách:', { value: d.text, readOnly: true });
    if (d.zalo) {
      if (await uiConfirm(`${copied ? 'Đã sao chép tin nhắn:' : 'Tin nhắn:'}\n\n${d.text}${warn}\n\nMở Zalo tới ${d.phone} để dán gửi?`, { ok: 'Mở Zalo', cancel: 'Đóng' })) window.open(d.zalo, '_blank', 'noopener');
    } else if (copied) {
      uiAlert(`Đã sao chép tin nhắn:\n\n${d.text}${warn}`);
    }
  } catch (e) {
    uiAlert('Lỗi: ' + e.message);
  }
}

async function toggleTestOrder(orderId, isTest) {
  if (isTest && !(await uiConfirm(`Đánh dấu #${orderId} là đơn thử? Đơn sẽ bị loại khỏi báo cáo doanh thu và không tự đặt sang DropBuy.`))) return;
  const json = await (await adminFetch(`/api/admin/orders/${orderId}/test-flag`, { method: 'POST', body: JSON.stringify({ is_test: isTest }) })).json();
  if (!json.success) uiAlert('Lỗi: ' + json.error);
  loadData();
  loadReport();
}

async function placeOnDropbuy(orderId) {
  if (!await uiConfirm(`Đặt đơn #${orderId} trên DropBuy ngay? Tiền vốn + ship sẽ bị trừ vào quỹ DropBuy của bạn.`)) return;
  try {
    const json = await (await adminFetch(`/api/admin/orders/${orderId}/place-dropbuy`, { method: 'POST', body: '{}' })).json();
    uiAlert(json.success ? json.message : 'Chưa đặt được: ' + json.error);
  } catch (e) {
    uiAlert('Lỗi: ' + e.message);
  }
  loadData();
  loadAutoOrder();
}

async function cancelOnDropbuy(orderId) {
  if (!await uiConfirm(`Huỷ đơn #${orderId} trên DropBuy? (Chỉ huỷ được khi kho chưa đóng gói)`)) return;
  try {
    const json = await (await adminFetch(`/api/admin/orders/${orderId}/cancel-dropbuy`, { method: 'POST', body: '{}' })).json();
    uiAlert(json.success ? json.message : 'Không huỷ được: ' + json.error);
  } catch (e) {
    uiAlert('Lỗi: ' + e.message);
  }
  loadData();
}

async function attachDropbuyCode(orderId) {
  const code = await uiPrompt(`Mã đơn trên DropBuy của đơn #${orderId} (xem ở dropbuy.vn → Đơn mua):`, { placeholder: 'Ví dụ: D-261020-1657154' });
  if (!code) return;
  try {
    const json = await (await adminFetch(`/api/admin/orders/${orderId}/dropbuy-code`, { method: 'POST', body: JSON.stringify({ code }) })).json();
    if (!json.success) throw new Error(json.error);
    loadData();
  } catch (e) {
    uiAlert('Lỗi: ' + e.message);
  }
}

// Số tiền nhân viên nhập ô "Thu hộ (COD)" trên DropBuy: đơn COD = tổng khách trả trừ phần đã cọc trước (nếu có); đơn đã chuyển khoản = 0
function codToCollect(o) {
  if (o.payment_method !== 'COD') return 0;
  if (o.cod_amount != null) return Number(o.cod_amount);
  return Math.max(0, (Number(o.total_amount) || 0) - (Number(o.deposit_amount) || 0));
}

/** Khung tóm tắt để nhân viên đặt đơn dropship trên DropBuy */
function staffBox(o) {
  const live = o.shipping_live;
  const carriers = { V: 'Viettel Post', S: 'SPX' };
  const shipDb = live?.fee != null ? `${formatPrice(live.fee)}${live.depots?.length ? ` (${[...new Set(live.depots.map(d => carriers[d.method] || d.method))].join(' + ')}${live.depots.length > 1 ? `, ${live.depots.length} kho` : ''})` : ''}` : 'chưa có';
  const cost = (o.items || []).reduce((s, i) => s + (i.dropbuy_cost || 0) * i.quantity, 0);
  const profit = cost && live?.fee != null ? (o.total_amount || 0) - cost - live.fee : null;
  return `<div class="staff-box">
    <div><span>Thu hộ (COD) nhập trên DropBuy:</span> <strong>${formatPrice(codToCollect(o))}</strong></div>
    <div><span>Phí ship DropBuy dự kiến:</span> ${shipDb}</div>
    <div><span>Giao tới:</span> ${esc(o.customer?.ward_name || '')}${o.customer?.ward_name ? ', ' : ''}${esc(o.customer?.province_name || o.customer?.province || '')}</div>
    ${profit != null ? `<div><span>Lãi dự kiến:</span> <strong style="color:${profit >= 0 ? '#067647' : '#d92d20'};">${formatPrice(profit)}</strong></div>` : ''}
  </div>`;
}

/** Nhãn kiện cho nhân viên: nguồn + kho (khách không thấy). */
function parcelLabel(key) {
  const k = String(key || '');
  if (k.startsWith('src:')) return k.slice(4).replace(/^techmall$/i, 'TechMall');
  if (k === 'db:kho-chua-ro') return 'DropBuy (chưa rõ kho)';
  if (k.startsWith('db:')) return 'DropBuy kho ' + k.slice(3);
  return k || 'Kiện';
}

function copyReceiver(orderId, silent = false) {
  const o = lastOrders.find(x => x.id === orderId);
  if (!o) return;
  const c = o.customer || {};
  const line = i => `- ${i.name}${i.variant_name ? ` [${i.variant_name}]` : ''} x${i.quantity}${i.sku ? ` (SKU ${i.sku})` : ''}`;
  const parcels = o.shipments || [];
  const items = parcels.length > 1
    ? parcels.map(sh => `Kiện ${sh.no} (${parcelLabel(sh.key)}):\n` + (o.items || []).filter(i => (i.shipment_no || 1) === sh.no).map(line).join('\n')).join('\n')
    : (o.items || []).map(line).join('\n');
  const text = `Người nhận: ${c.name}\nSĐT: ${c.phone}\nĐịa chỉ: ${c.address}${c.ward_name ? `, ${c.ward_name}` : ''}${c.province_name || c.province ? `, ${c.province_name || c.province}` : ''}\nThu hộ (COD): ${codToCollect(o).toLocaleString('vi-VN')}\nĐơn shop: ${o.id}${c.note ? `\nGhi chú: ${c.note}` : ''}\nSản phẩm:\n${items}`;
  navigator.clipboard.writeText(text).then(() => { if (!silent) uiAlert('Đã sao chép:\n\n' + text); }).catch(() => uiPrompt('Sao chép thông tin người nhận:', { value: text, readOnly: true }));
}

async function setOrderStatus(orderId, status) {
  const cur = lastOrders.find(x => x.id === orderId);
  if (status === 'CANCELLED' && !await uiConfirm(`Huỷ đơn hàng #${orderId}?`)) return false;
  if (status === 'COMPLETED' && cur?.status !== 'PROCESSING' && !await uiConfirm(`Đánh dấu đơn #${orderId} ĐÃ HOÀN THÀNH?`)) return false;
  if (status === 'PROCESSING' && ['PENDING_PAYMENT', 'PAYMENT_REPORTED'].includes(cur?.status) && !await uiConfirm(`Đơn #${orderId} đang chờ thanh toán/cọc. Chuyển sang ĐANG XỬ LÝ?`)) return false;
  try {
    const json = await (await adminFetch(`/api/admin/orders/${orderId}/status`, { method: 'POST', body: JSON.stringify({ status }) })).json();
    if (!json.success) throw new Error(json.error);
    loadData();
    return true;
  } catch (e) {
    uiAlert('Lỗi: ' + e.message);
    return false;
  }
}

async function handleOrderStatusSelect(orderId, selectEl) {
  const next = selectEl.value;
  const prev = selectEl.dataset.cur || '';
  if (!next || next === prev) return;
  const ok = await setOrderStatus(orderId, next);
  if (!ok) selectEl.value = prev;
}

async function confirmOrder(orderId) {
  try {
    const cur = lastOrders.find(x => x.id === orderId);
    const isCodDep = cur?.payment_method === 'COD' && Number(cur?.deposit_amount) > 0;
    const ask = isCodDep
      ? `Xác nhận đã nhận đủ tiền cọc ${cur.deposit_percent || 5}% (${formatPrice(cur.deposit_amount)}) cho đơn COD #${orderId}? (kiểm tra sao kê ngân hàng trước)`
      : `Xác nhận đã nhận đủ tiền cho đơn #${orderId}? (kiểm tra sao kê ngân hàng trước)`;
    if (!await uiConfirm(ask)) return;
    const res = await adminFetch(`/api/orders/${orderId}/confirm-payment`, { method: 'POST' });
    const json = await res.json();
    if (json.success) {
      uiAlert(`Đã xác nhận ${isCodDep ? 'tiền cọc 5%' : 'thanh toán'} đơn #${orderId}! Sự kiện realtime đã được bắn tới khách hàng.`);
      loadData();
    } else {
      uiAlert('Lỗi: ' + json.error);
    }
  } catch (e) {
    uiAlert('Lỗi: ' + e.message);
  }
}

// Save config
configForm.addEventListener('submit', async e => {
  e.preventDefault();

  const userEl = document.getElementById('dropbuyLoginUser');
  const passEl = document.getElementById('dropbuyLoginPass');

  const newConfig = {
    dropbuy: {
      username: userEl ? userEl.value.trim() : '',
      simulationMode: cfgSimulationMode.checked
    },
    bank: {
      bankId: cfgBankId.value,
      bankName: cfgBankId.options[cfgBankId.selectedIndex].text.split('(')[0].trim(),
      accountNo: cfgAccountNo.value.trim(),
      accountName: cfgAccountName.value.trim()
    }
  };

  try {
    const res = await adminFetch('/api/admin/config', {
      method: 'POST',
      body: JSON.stringify(newConfig)
    });
    const json = await res.json();
    uiAlert(json.success ? json.message : 'Lỗi: ' + json.error);
  } catch (err) {
    uiAlert('Lỗi lưu cấu hình: ' + err.message);
  }
});

// Trigger full sync
syncNowBtn.addEventListener('click', async () => {
  if (!await uiConfirm('Chạy sớm 1 lô 50 sản phẩm DropBuy ngay bây giờ? Cả kho được cập nhật dần trong khoảng 1 ngày.')) return;

  syncNowBtn.disabled = true;
  syncNowBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Đang đồng bộ từ DropBuy...';

  try {
    const res = await adminFetch('/api/admin/sync', { method: 'POST', body: JSON.stringify({ maxPages: 20 }) });
    const json = await res.json();
    uiAlert(json.message);
    if (!res.ok) {
      syncNowBtn.disabled = false;
      syncNowBtn.innerHTML = '<i class="fa-solid fa-rotate"></i> Đồng Bộ Lại Toàn Bộ Kho DropBuy';
    }
  } catch (err) {
    uiAlert('Lỗi khởi động đồng bộ: ' + err.message);
    syncNowBtn.disabled = false;
    syncNowBtn.innerHTML = '<i class="fa-solid fa-rotate"></i> Đồng Bộ Lại Toàn Bộ Kho DropBuy';
  }
});

// Trigger full image & details download
const downloadAllImagesBtn = document.getElementById('downloadAllImagesBtn');
if (downloadAllImagesBtn) {
  downloadAllImagesBtn.addEventListener('click', async () => {
    if (!await uiConfirm('Tải chi tiết & toàn bộ album ảnh của tất cả sản phẩm về ổ đĩa server? (chạy nền, mất nhiều thời gian)')) return;

    downloadAllImagesBtn.disabled = true;
    downloadAllImagesBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Đang tải album ảnh ngầm...';

    try {
      const res = await adminFetch('/api/admin/download-all-images', { method: 'POST' });
      const json = await res.json();
      uiAlert(json.message);
    } catch (err) {
      uiAlert('Lỗi: ' + err.message);
      downloadAllImagesBtn.disabled = false;
      downloadAllImagesBtn.innerHTML = '<i class="fa-solid fa-cloud-arrow-down"></i> Tải Full Album Ảnh Về Ổ Đĩa Server';
    }
  });
}

socket.on('DOWNLOAD_PROGRESS', data => {
  if (downloadAllImagesBtn) {
    downloadAllImagesBtn.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> Đã tải ${data.current}/${data.total} SP...`;
  }
});

socket.on('DOWNLOAD_COMPLETED', data => {
  uiAlert(`Đã hoàn tất tải 100% album ảnh của toàn bộ ${data.total} sản phẩm về lưu trữ trên máy chủ!`);
  if (downloadAllImagesBtn) {
    downloadAllImagesBtn.disabled = false;
    downloadAllImagesBtn.innerHTML = '<i class="fa-solid fa-cloud-arrow-down"></i> Tải Full Album Ảnh Về Ổ Đĩa Server';
  }
});

// Realtime listeners
socket.on('CATALOG_SYNC_COMPLETED', data => {
  const msg = data.wholesale ? `Đã đồng bộ xong ${data.total} sản phẩm kèm GIÁ SỈ ĐẠI LÝ F1!` : `Đã đồng bộ xong toàn bộ ${data.total} sản phẩm từ kho DropBuy!`;
  uiAlert(msg);
  syncNowBtn.disabled = false;
  syncNowBtn.innerHTML = '<i class="fa-solid fa-rotate"></i> Đồng Bộ Lại Toàn Bộ Kho DropBuy';
  loadData();
});

socket.on('DROPBUY_AUTH_CHANGED', () => {
  updateAuthStatusUI();
  loadData();
});

socket.on('PAYMENT_CONFIRMED', () => {
  loadData();
});

socket.on('ADMIN_PAYMENT_REPORTED', () => {
  loadData();
});

socket.on('ADMIN_ORDER_CHANGED', () => {
  loadData();
});

// DropBuy Wholesale Auth UI
const dropbuyAuthBadge = document.getElementById('dropbuyAuthBadge');
const dropbuyLoginUser = document.getElementById('dropbuyLoginUser');
const dropbuyLoginPass = document.getElementById('dropbuyLoginPass');
const btnDropbuyLogin = document.getElementById('btnDropbuyLogin');
const btnDropbuyLogout = document.getElementById('btnDropbuyLogout');
const dropbuyAuthMsg = document.getElementById('dropbuyAuthMsg');
const dropbuyManualCookie = document.getElementById('dropbuyManualCookie');
const btnSaveCookie = document.getElementById('btnSaveCookie');
const daemonStatusText = document.getElementById('daemonStatusText');

async function updateDaemonStatusUI() {
  try {
    const res = await adminFetch('/api/admin/realtime-status').then(r => r.json());
    if (res.success && res.data) {
      const d = res.data;
      const lastStr = d.lastSyncTime ? new Date(d.lastSyncTime).toLocaleTimeString('vi-VN') : 'chưa có';
      const nextStr = d.nextSyncTime ? new Date(d.nextSyncTime).toLocaleTimeString('vi-VN') : '5 phút nữa';
      const badge = document.getElementById('daemonBadgeText');
      if (badge && d.stock && d.price) badge.innerText = `Realtime: tồn kho ${d.stock.intervalSeconds}s · giá ${d.price.intervalSeconds >= 3600 ? `${Math.round(d.price.intervalSeconds / 3600)} giờ` : `${Math.round(d.price.intervalSeconds / 60)} phút`}`;
      const liveBadge = document.getElementById('daemonStatusBadge');
      if (liveBadge) {
        liveBadge.textContent = d.enabled === false ? 'Đang tắt' : 'Đang chạy tự động';
        liveBadge.className = `auth-badge ${d.enabled === false ? 'badge-disconnected' : 'badge-connected'}`;
      }
      if (d.enabled === false) {
        if (badge) badge.innerText = 'Quét DropBuy: đang tắt';
        if (daemonStatusText) daemonStatusText.textContent = `${(d.totalProducts || 0).toLocaleString('vi-VN')} SP · Quét nền DropBuy đang tắt${d.stoppedByWarning ? ' vì DropBuy cảnh báo' : ''}. Giá và tồn kho là dữ liệu đã lưu, chỉ kiểm tra lại khi khách chọn mua.${d.newProducts ? ` Hàng mới: 1 lần/ngày, lượt kế tiếp ${d.price?.nextRun ? new Date(d.price.nextRun).toLocaleString('vi-VN') : 'chưa hẹn'}.` : ''}${d.dailyStock ? ` Tồn kho: 1 vòng/ngày, lượt gần nhất ${d.stock?.lastOk ? new Date(d.stock.lastOk).toLocaleString('vi-VN') : 'chưa có'}.` : ''}`;
      } else if (d.wholesale) {
        const at = v => (v ? new Date(v).toLocaleTimeString('vi-VN') : 'chưa có');
        if (badge) badge.innerText = 'Quét DropBuy: 50 SP / 5 phút';
        if (daemonStatusText) daemonStatusText.textContent = `${(d.totalProducts || 0).toLocaleString('vi-VN')} SP · Cập nhật dần 50 SP mỗi lượt, hết kho khoảng 1 ngày. Lượt gần nhất: ${at(d.wholesale.lastOk)} · Kế tiếp: ${at(d.wholesale.nextRun)}${d.lastError ? ` · Lỗi: ${d.lastError}` : ''}`;
      } else if (daemonStatusText && d.stock && d.price) {
        const t = x => (x ? new Date(x).toLocaleTimeString('vi-VN') : 'chưa có');
        const err = [d.stock.lastError && `tồn kho: ${esc(d.stock.lastError)}`, d.price.lastError && `giá: ${esc(d.price.lastError)}`, d.wholesale?.lastError && `giá sỉ: ${esc(d.wholesale.lastError)}`].filter(Boolean).join(' · ');
        daemonStatusText.innerHTML = `<strong>${(d.totalProducts || 0).toLocaleString('vi-VN')} SP</strong> · Tồn kho cập nhật lúc <strong>${t(d.stock.lastOk)}</strong> (${d.stock.lastDurationMs ?? '-'}ms) · Giá cập nhật lúc <strong>${t(d.price.lastOk)}</strong> · Lần quét giá kế tiếp: <strong>${t(d.price.nextRun)}</strong>${err ? ` · <span style="color:#ef4444;">Lỗi: ${err}</span>` : ''}`;
      } else if (daemonStatusText) {
        daemonStatusText.innerHTML = `Đang đồng bộ <strong>${(d.totalProducts || 0).toLocaleString('vi-VN')} SP</strong> (giá & tồn kho) mỗi <strong>${d.intervalMinutes} phút</strong>. Quét gần nhất: <strong>${lastStr}</strong> ➔ Lần kế tiếp: <strong>${nextStr}</strong>${d.lastError ? ` · <span style="color:#ef4444;">Lỗi lần trước: ${esc(d.lastError)}</span>` : ''}`;
      }
    }
  } catch (e) {}
}
setInterval(updateDaemonStatusUI, 10000);

socket.on('ADMIN_REALTIME_HEARTBEAT', () => {
  updateDaemonStatusUI();
});
socket.on('REALTIME_HEARTBEAT', data => {
  updateDaemonStatusUI();
});

async function forgetDropbuyCredentials() {
  if (!(await uiConfirm('Xoá tài khoản DropBuy đã lưu? Khi phiên hết hạn bạn sẽ phải đăng nhập tay.'))) return;
  const json = await (await adminFetch('/api/dropbuy/forget-credentials', { method: 'POST', body: '{}' })).json();
  uiAlert(json.message || json.error);
  updateAuthStatusUI();
}

async function updateAuthStatusUI() {
  updateDaemonStatusUI();
  try {
    const res = await adminFetch('/api/dropbuy/auth-status').then(r => r.json());
    if (res.success && res.data) {
      const d = res.data;
      const rem = document.getElementById('dropbuyRememberInfo');
      if (rem) {
        rem.style.display = d.remember?.saved ? 'block' : 'none';
        rem.innerHTML = d.remember?.saved
          ? `<i class="fa-solid fa-shield-halved"></i> Đã lưu tài khoản <strong>${esc(d.remember.username)}</strong> (mã hoá) để tự đăng nhập lại. <a href="#" onclick="forgetDropbuyCredentials(); return false;">Xoá</a>`
          : '';
      }
      if (d.authenticated) {
        dropbuyAuthBadge.className = 'auth-badge badge-connected';
        dropbuyAuthBadge.innerHTML = `<i class="fa-solid fa-circle-check"></i> Đã kết nối: ${esc(d.username || 'Đại lý')}`;
        // Vẫn cho đăng nhập lại khi đang kết nối: gia hạn phiên / bật "Ghi nhớ" để tự đăng nhập lại
        btnDropbuyLogin.style.display = 'inline-flex';
        btnDropbuyLogin.innerHTML = `<i class="fa-solid fa-rotate"></i> ${d.remember?.saved ? 'Đăng nhập lại & gia hạn phiên' : 'Đăng nhập lại & ghi nhớ (tự gia hạn)'}`;
        btnDropbuyLogout.style.display = 'inline-flex';
        dropbuyLoginPass.value = '';
        dropbuyAuthMsg.style.display = 'block';
        dropbuyAuthMsg.style.background = '#ecfdf5';
        dropbuyAuthMsg.style.color = '#10b981';
        dropbuyAuthMsg.style.border = '1px solid #a7f3d0';
        dropbuyAuthMsg.innerHTML = `<i class="fa-solid fa-bolt"></i> <strong>${esc(d.message)}</strong>`;
      } else {
        dropbuyAuthBadge.className = 'auth-badge badge-disconnected';
        dropbuyAuthBadge.innerHTML = `<i class="fa-solid fa-circle-xmark"></i> Chưa kết nối`;
        btnDropbuyLogin.style.display = 'inline-flex';
        btnDropbuyLogin.innerHTML = '<i class="fa-solid fa-arrow-right-to-bracket"></i> Đăng Nhập & Kích Hoạt Giá Sỉ';
        btnDropbuyLogout.style.display = 'none';
        if (d.expired) {
          dropbuyAuthMsg.style.display = 'block';
          dropbuyAuthMsg.style.background = '#fef2f2';
          dropbuyAuthMsg.style.color = '#ef4444';
          dropbuyAuthMsg.style.border = '1px solid #fecaca';
          dropbuyAuthMsg.innerHTML = `<i class="fa-solid fa-triangle-exclamation"></i> ${esc(d.message)}`;
        } else {
          dropbuyAuthMsg.style.display = 'none';
        }
      }
    }
  } catch (err) {
    console.error('Lỗi kiểm tra auth DropBuy:', err);
  }
}

if (btnDropbuyLogin) {
  btnDropbuyLogin.addEventListener('click', async () => {
    const username = dropbuyLoginUser.value.trim();
    const password = dropbuyLoginPass.value;
    if (!username || !password) {
      uiAlert('Vui lòng nhập đầy đủ tài khoản và mật khẩu DropBuy!');
      return;
    }

    btnDropbuyLogin.disabled = true;
    btnDropbuyLogin.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Đang đăng nhập DropBuy...';
    dropbuyAuthMsg.style.display = 'block';
    dropbuyAuthMsg.style.background = '#fffbeb';
    dropbuyAuthMsg.style.color = '#f59e0b';
    dropbuyAuthMsg.style.border = '1px solid #fde68a';
    dropbuyAuthMsg.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Đang xác thực tài khoản với DropBuy và kích hoạt giá sỉ...';

    try {
      const res = await adminFetch('/api/dropbuy/login', {
        method: 'POST',
        body: JSON.stringify({ username, password, totp_code: (document.getElementById('dropbuyLoginTotp')?.value || '').trim() || undefined, remember: !!document.getElementById('dropbuyRemember')?.checked })
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Đăng nhập DropBuy thất bại');
      }

      uiAlert('Đăng nhập DropBuy thành công! Hệ thống đang tự động đồng bộ lại 100% kho hàng theo GIÁ SỈ ĐẠI LÝ F1.');
      updateAuthStatusUI();
      loadData();
    } catch (err) {
      uiAlert('Lỗi: ' + err.message);
      dropbuyAuthMsg.style.background = '#fef2f2';
      dropbuyAuthMsg.style.color = '#ef4444';
      dropbuyAuthMsg.style.border = '1px solid #fecaca';
      dropbuyAuthMsg.innerHTML = `<i class="fa-solid fa-triangle-exclamation"></i> Lỗi: ${esc(err.message)}`;
    } finally {
      btnDropbuyLogin.disabled = false;
      btnDropbuyLogin.innerHTML = '<i class="fa-solid fa-arrow-right-to-bracket"></i> Đăng Nhập & Kích Hoạt Giá Sỉ';
    }
  });
}

if (btnDropbuyLogout) {
  btnDropbuyLogout.addEventListener('click', async () => {
    if (!await uiConfirm('Bạn có chắc muốn đăng xuất DropBuy? Hệ thống sẽ quay về giá bán lẻ công khai.')) return;
    try {
      await adminFetch('/api/dropbuy/logout', { method: 'POST' });
      uiAlert('Đã đăng xuất tài khoản DropBuy.');
      updateAuthStatusUI();
    } catch (e) {
      uiAlert('Lỗi: ' + e.message);
    }
  });
}

if (btnSaveCookie) {
  btnSaveCookie.addEventListener('click', async () => {
    const cookie = dropbuyManualCookie.value.trim();
    if (!cookie) {
      uiAlert('Vui lòng dán chuỗi cookie!');
      return;
    }
    btnSaveCookie.disabled = true;
    btnSaveCookie.innerText = 'Đang kiểm tra...';
    try {
      const res = await adminFetch('/api/dropbuy/set-cookie', {
        method: 'POST',
        body: JSON.stringify({ cookie })
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || 'Cookie không hợp lệ');
      uiAlert('Lưu cookie thành công! Đã kích hoạt giá sỉ đại lý.');
      dropbuyManualCookie.value = '';
      updateAuthStatusUI();
      loadData();
    } catch (err) {
      uiAlert('Lỗi: ' + err.message);
    } finally {
      btnSaveCookie.disabled = false;
      btnSaveCookie.innerText = 'Lưu Cookie';
    }
  });
}

loadData();
updateAuthStatusUI();


// ============================ THIẾT LẬP GIÁ BÁN ============================
const pricingState = { page: 1, search: '', filter: '', categories: [] };

function fmtPct(v) {
  return v == null || v === '' ? '' : String(v);
}

async function loadPricing() {
  try {
    const json = await (await adminFetch('/api/admin/pricing')).json();
    if (!json.success) throw new Error(json.error);
    const { rules, categories, stats, dropbuy } = json.data;
    pricingState.categories = categories;

    document.getElementById('prBase').value = rules.base;
    document.getElementById('prMarkup').value = rules.markupPercent;
    document.getElementById('prMinProfit').value = rules.minProfit;
    document.getElementById('prRoundTo').value = String(rules.roundTo);
    document.getElementById('prCapAtPublic').checked = !!rules.capAtPublic;

    const badge = document.getElementById('pricingAuthBadge');
    const note = document.getElementById('pricingAuthNote');
    if (dropbuy.authenticated) {
      badge.className = 'auth-badge badge-connected';
      badge.innerHTML = `<i class="fa-solid fa-circle-check"></i> Đang lấy giá CTV của ${esc(dropbuy.username || 'tài khoản DropBuy')}`;
      note.innerHTML = `Đã có giá CTV cho <strong>${stats.wholesaleCount.toLocaleString('vi-VN')}/${stats.total.toLocaleString('vi-VN')}</strong> sản phẩm. Giá CTV được cập nhật lại mỗi lần quét giá.`;
    } else {
      badge.className = 'auth-badge badge-disconnected';
      badge.innerHTML = '<i class="fa-solid fa-triangle-exclamation"></i> Chưa đăng nhập DropBuy';
      note.innerHTML = `<span style="color:#f59e0b;">Chưa đăng nhập DropBuy nên chưa có giá CTV – giá gốc đang là <strong>giá niêm yết công khai</strong>. Đăng nhập ở thẻ <strong>Đăng Nhập DropBuy</strong> phía trên để lấy giá CTV chính xác.</span>`;
    }

    document.getElementById('pricingStats').innerHTML = [
      ['Sản phẩm', stats.total.toLocaleString('vi-VN')],
      ['Có giá CTV', stats.wholesaleCount.toLocaleString('vi-VN')],
      ['Lãi TB / SP còn hàng', formatPrice(stats.avgProfit)],
      ['SP bị lỗ', stats.negativeProfit],
      ['Giá bán > niêm yết DropBuy', stats.abovePublic.toLocaleString('vi-VN')]
    ].map(([k, v]) => `<div class="pricing-stat"><span>${k}</span><strong>${v}</strong></div>`).join('');

    document.getElementById('prCategoryList').innerHTML = categories.map(c => `
      <label class="pricing-cat">
        <span>${esc(c.name)} <small>(${c.product_count})</small></span>
        <input type="number" min="0" max="300" step="0.5" data-cat="${c.id}" value="${fmtPct(c.markupPercent)}" placeholder="${rules.markupPercent}">
        <span>%</span>
      </label>`).join('');
  } catch (e) {
    document.getElementById('pricingAuthNote').innerText = 'Lỗi tải thiết lập giá: ' + e.message;
  }
}

document.getElementById('pricingForm').addEventListener('submit', async e => {
  e.preventDefault();
  const categoryMarkups = {};
  document.querySelectorAll('#prCategoryList input[data-cat]').forEach(inp => {
    if (inp.value !== '') categoryMarkups[inp.dataset.cat] = parseFloat(inp.value);
  });
  const body = {
    base: document.getElementById('prBase').value,
    markupPercent: parseFloat(document.getElementById('prMarkup').value),
    minProfit: parseFloat(document.getElementById('prMinProfit').value) || 0,
    roundTo: parseInt(document.getElementById('prRoundTo').value, 10),
    capAtPublic: document.getElementById('prCapAtPublic').checked,
    categoryMarkups
  };
  const msg = document.getElementById('pricingSaveMsg');
  msg.innerText = 'Đang áp dụng...';
  try {
    const json = await (await adminFetch('/api/admin/pricing', { method: 'POST', body: JSON.stringify(body) })).json();
    if (!json.success) throw new Error(json.error);
    msg.innerText = json.message;
    loadPricing();
    loadPricingTable();
  } catch (err) {
    msg.innerText = 'Lỗi: ' + err.message;
  }
});

async function loadPricingTable() {
  const params = new URLSearchParams({ page: pricingState.page, limit: 20, search: pricingState.search, filter: pricingState.filter });
  const tbody = document.getElementById('pricingTableBody');
  try {
    const json = await (await adminFetch(`/api/admin/pricing/products?${params}`)).json();
    if (!json.success) throw new Error(json.error);
    if (json.data.length === 0) {
      tbody.innerHTML = '<tr><td colspan="6" style="text-align:center; color:#64748b; padding:28px;">Không tìm thấy sản phẩm nào khớp điều kiện</td></tr>';
    } else {
      tbody.innerHTML = json.data.map(r => {
        const thumb = r.image ? `<img class="ord-item-thumb" src="${esc(adminThumbUrl(r.image))}" alt="" loading="lazy" onerror="this.style.display='none'">` : '';
        return `
        <tr data-id="${r.id}">
          <td style="min-width:225px; max-width:340px;">
            <div class="ord-item-row">
              ${thumb}
              <div class="ord-item-body">
                <a class="ord-item-title" href="${esc(r.dropbuy_url)}" target="_blank" rel="noopener">${esc(r.name)}</a>
                <div class="ord-item-meta">
                  <span>${esc(r.sku)}</span>
                  ${r.category_name ? `<span>· ${esc(r.category_name)}</span>` : ''}
                  ${r.is_flash_sale ? '<span style="padding:0 6px; border-radius:4px; background:#fff7ed; border:1px solid #fed7aa; color:#ea580c; font-weight:600;">⚡ Flash Sale</span>' : ''}
                  ${r.in_stock ? '' : '<span style="color:#dc2626; font-weight:600;">· Hết hàng</span>'}
                </div>
              </div>
            </div>
          </td>
          <td class="num" style="white-space:nowrap; color:#475569;">${formatPrice(r.public_price)}</td>
          <td class="num" style="white-space:nowrap;">${r.wholesale_price ? `<strong style="color:#0f172a;">${formatPrice(r.wholesale_price)}</strong>` : '<span style="color:#94a3b8; font-size:12px;">Chưa có</span>'}</td>
          <td class="num" style="white-space:nowrap;"><strong style="color:#ea580c; font-size:13.5px;">${formatPrice(r.price)}</strong><div style="font-size:11px; color:#64748b; margin-top:2px;">${esc(r.rule || '')}</div></td>
          <td class="num" style="white-space:nowrap; color:${r.profit < 0 ? '#dc2626' : '#059669'}; font-weight:600;">${r.profit > 0 ? '+' : ''}${formatPrice(r.profit)}</td>
          <td style="white-space:nowrap;">
            <div class="pr-override-bar">
              <select class="pr-ov-type">
                <option value="percent" ${r.override?.type === 'percent' ? 'selected' : ''}>% lãi</option>
                <option value="fixed" ${r.override?.type === 'fixed' ? 'selected' : ''}>Giá cố định</option>
              </select>
              <input class="pr-ov-value" type="number" min="0" value="${r.override ? r.override.value : ''}" placeholder="Mặc định">
              <button type="button" class="btn-check-paid pr-ov-save">Lưu</button>
              ${r.override ? '<button type="button" class="btn-ghost pr-ov-clear">Bỏ</button>' : ''}
            </div>
          </td>
        </tr>`;
      }).join('');
    }
    const pag = document.getElementById('pricingPagination');
    pag.innerHTML = json.totalPages > 1 ? `
      <button type="button" class="pag-btn" ${json.page <= 1 ? 'disabled' : ''} data-page="${json.page - 1}">‹ Trước</button>
      <span>Trang ${json.page}/${json.totalPages} · ${json.total.toLocaleString('vi-VN')} SP</span>
      <button type="button" class="pag-btn" ${json.page >= json.totalPages ? 'disabled' : ''} data-page="${json.page + 1}">Sau ›</button>` : `<span>${json.total.toLocaleString('vi-VN')} SP</span>`;
  } catch (e) {
    tbody.innerHTML = `<tr><td colspan="6" style="color:#dc2626;">Lỗi: ${esc(e.message)}</td></tr>`;
  }
}

document.getElementById('pricingPagination').addEventListener('click', e => {
  const b = e.target.closest('[data-page]');
  if (!b || b.disabled) return;
  pricingState.page = Number(b.dataset.page);
  loadPricingTable();
});

let prSearchTimer = null;
document.getElementById('prSearch').addEventListener('input', e => {
  clearTimeout(prSearchTimer);
  prSearchTimer = setTimeout(() => {
    pricingState.search = e.target.value.trim();
    pricingState.page = 1;
    loadPricingTable();
  }, 300);
});
document.getElementById('prFilter').addEventListener('change', e => {
  pricingState.filter = e.target.value;
  pricingState.page = 1;
  loadPricingTable();
});

document.getElementById('pricingTableBody').addEventListener('click', async e => {
  const row = e.target.closest('tr[data-id]');
  if (!row) return;
  const clear = e.target.closest('.pr-ov-clear');
  if (!clear && !e.target.closest('.pr-ov-save')) return;
  const body = {
    product_id: Number(row.dataset.id),
    type: row.querySelector('.pr-ov-type').value,
    value: clear ? null : row.querySelector('.pr-ov-value').value
  };
  try {
    const json = await (await adminFetch('/api/admin/pricing/override', { method: 'POST', body: JSON.stringify(body) })).json();
    if (!json.success) throw new Error(json.error);
    loadPricingTable();
    loadPricing();
  } catch (err) {
    uiAlert('Lỗi: ' + err.message);
  }
});

// ============================ KIỂM TRA KẾT NỐI DROPBUY ============================
document.getElementById('healthCheckBtn').addEventListener('click', async () => {
  const btn = document.getElementById('healthCheckBtn');
  const out = document.getElementById('healthResult');
  btn.disabled = true;
  out.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Đang kiểm tra các API DropBuy...';
  try {
    const json = await (await adminFetch('/api/admin/dropbuy-health')).json();
    if (!json.success) throw new Error(json.error);
    const r = json.data;
    out.innerHTML = `
      <div style="margin-bottom:8px;"><strong style="color:${r.ok ? '#10b981' : '#ef4444'};">${r.ok ? '✅ Các API bắt buộc hoạt động bình thường' : '❌ Có API bắt buộc đang lỗi'}</strong> · ${new Date(r.checked_at).toLocaleTimeString('vi-VN')}</div>
      <table class="orders-table"><tbody>${r.checks.map(c => `
        <tr><td>${c.ok ? '✅' : c.required ? '❌' : '⚠️'} ${esc(c.name)}</td><td>${c.ms} ms</td><td>${esc(c.detail)}</td></tr>`).join('')}
      </tbody></table>`;
  } catch (e) {
    out.innerText = 'Lỗi: ' + e.message;
  } finally {
    btn.disabled = false;
  }
});

socket.on('PRODUCTS_UPDATED', () => {
  clearTimeout(window.__prReload);
  window.__prReload = setTimeout(() => { loadPricing(); loadPricingTable(); }, 1500);
});

loadPricing();
loadPricingTable();


// ============================ PHÍ VẬN CHUYỂN & HẠN THANH TOÁN ============================
const SH_FIELDS = { shNorth: ['fees', 'north'], shCentral: ['fees', 'central'], shSouth: ['fees', 'south'], shIncluded: ['includedWeightGram'], shPerKg: ['perExtraKg'], shFree: ['freeShipThreshold'], shDefaultWeight: ['defaultWeightGram'] };

async function loadShippingSettings() {
  try {
    const json = await (await adminFetch('/api/admin/shipping')).json();
    if (!json.success) throw new Error(json.error);
    const { shipping, orders } = json.data;
    document.getElementById('shEnabled').checked = shipping.enabled;
    document.getElementById('shMode').value = shipping.mode || 'live';
    document.getElementById('shLiveExtra').value = shipping.liveExtra || 0;
    for (const [id, path] of Object.entries(SH_FIELDS)) document.getElementById(id).value = path.reduce((o, k) => o[k], shipping);
    document.getElementById('odTimeout').value = orders.paymentTimeoutMinutes;
    document.getElementById('odAlert').value = orders.reportedAlertHours;
  } catch (e) {
    document.getElementById('shippingSaveMsg').innerText = 'Lỗi tải cấu hình: ' + e.message;
  }
}

document.getElementById('shippingForm').addEventListener('submit', async e => {
  e.preventDefault();
  const val = id => Number(document.getElementById(id).value);
  const body = {
    shipping: {
      enabled: document.getElementById('shEnabled').checked,
      fees: { north: val('shNorth'), central: val('shCentral'), south: val('shSouth') },
      includedWeightGram: val('shIncluded'),
      perExtraKg: val('shPerKg'),
      freeShipThreshold: val('shFree'),
      defaultWeightGram: val('shDefaultWeight'),
      mode: document.getElementById('shMode').value,
      liveExtra: val('shLiveExtra')
    },
    orders: { paymentTimeoutMinutes: val('odTimeout'), reportedAlertHours: val('odAlert') }
  };
  const msg = document.getElementById('shippingSaveMsg');
  try {
    const json = await (await adminFetch('/api/admin/shipping', { method: 'POST', body: JSON.stringify(body) })).json();
    if (!json.success) throw new Error(json.error);
    msg.innerText = json.message;
    loadShippingSettings();
  } catch (err) {
    msg.innerText = 'Lỗi: ' + err.message;
  }
});

loadShippingSettings();


// ============================ THANH TOÁN TỰ ĐỘNG ============================
const PAY_RESULT = {
  CONFIRMED: ['#10b981', 'Đã tự xác nhận'],
  CONFIRMED_MULTI: ['#10b981', 'Đủ tiền sau nhiều lần CK'],
  UNDERPAID: ['#f59e0b', 'Thiếu tiền'],
  ALREADY_PAID: ['#f59e0b', 'Đơn đã thanh toán trước đó'],
  ORDER_CANCELLED: ['#ef4444', 'Đơn đã huỷ – cần xử lý'],
  UNMATCHED: ['#ef4444', 'Không khớp đơn']
};

async function loadPayments() {
  document.getElementById('sepayUrl').innerText = `${location.origin}/api/webhooks/sepay`;
  document.getElementById('cassoUrl').innerText = `${location.origin}/api/webhooks/casso`;
  try {
    const json = await (await adminFetch('/api/admin/payments')).json();
    if (!json.success) throw new Error(json.error);
    const c = json.configured;
    const pill = (on, name) => `<span class="auth-badge ${on ? 'badge-connected' : 'badge-disconnected'}" style="margin-left:6px;">${on ? '✓' : '✗'} ${name}</span>`;
    document.getElementById('paymentsConfigured').innerHTML = pill(c.sepay, 'SePay') + pill(c.casso, 'Casso') + pill(c.telegram, 'Telegram');
    const tbody = document.getElementById('paymentsTableBody');
    if (!json.data.length) return;
    tbody.innerHTML = json.data.map(t => {
      const [color, label] = PAY_RESULT[t.result] || ['#94a3b8', t.result];
      return `<tr>
        <td><small>${new Date(t.received_at).toLocaleString('vi-VN')}</small></td>
        <td>${esc(t.provider)}${t.bank ? `<br><small>${esc(t.bank)}</small>` : ''}</td>
        <td><strong>${formatPrice(t.amount)}</strong></td>
        <td style="max-width:260px;"><small>${esc(t.content)}</small></td>
        <td>${t.order_id ? `<code>${esc(t.order_id)}</code>` : '—'}</td>
        <td><span style="color:${color}; font-weight:700;">${label}</span>${t.note ? `<br><small style="color:#94a3b8;">${esc(t.note)}</small>` : ''}</td>
      </tr>`;
    }).join('');
  } catch (e) {
    document.getElementById('paymentsConfigured').innerText = 'Lỗi: ' + e.message;
  }
}

socket.on('ADMIN_ORDER_CHANGED', () => loadPayments());
loadPayments();


// ============================ DOANH THU & LÃI ============================
// ───────────── Phễu mua hàng ─────────────
let funnelDays = 7;
async function loadFunnel() {
  const body = document.getElementById('funnelBody');
  if (!body) return;
  try {
    const json = await (await adminFetch(`/api/admin/funnel?days=${funnelDays}`)).json();
    if (!json.success) throw new Error(json.error);
    const d = json.data;
    const top = Math.max(1, d.steps[0].sessions);
    body.innerHTML = d.steps[0].sessions === 0
      ? '<p class="help-text">Chưa có số liệu – phễu bắt đầu đếm từ khi bản cập nhật này chạy.</p>'
      : `<div class="funnel-rows">${d.steps.map((s, i) => `
          <div class="funnel-row">
            <div class="funnel-label">${s.label}</div>
            <div class="funnel-bar"><span style="width:${Math.max(2, (s.sessions / top) * 100)}%"></span></div>
            <div class="funnel-num"><b>${s.sessions.toLocaleString('vi-VN')}</b>${i ? `<small class="${s.rate_from_prev != null && s.rate_from_prev < 30 ? 'is-low' : ''}">${s.rate_from_prev ?? 0}% từ bước trước</small>` : '<small>khách</small>'}</div>
          </div>`).join('')}</div>
        <p class="help-text" style="margin-top:8px;">Tỉ lệ đặt hàng / khách vào web: <b>${d.overall_rate ?? 0}%</b> trong ${d.days} ngày.</p>`;
  } catch (e) {
    body.innerHTML = `<p style="color:#ef4444;">${esc(e.message)}</p>`;
  }
}
document.getElementById('funnelDays')?.addEventListener('click', e => {
  const b = e.target.closest('[data-funnel-days]');
  if (!b) return;
  funnelDays = Number(b.dataset.funnelDays);
  document.querySelectorAll('[data-funnel-days]').forEach(x => x.classList.toggle('active', x === b));
  loadFunnel();
});

// ───────────── Mô tả riêng cho SP ─────────────
const COPY_LABEL = { draft: 'Nháp – chưa hiện', published: 'Đang hiện trên web', hidden: 'Đã ẩn' };
let copyItems = [];
async function loadProductCopy() {
  const box = document.getElementById('copyList');
  try {
    const json = await (await adminFetch('/api/admin/product-copy')).json();
    if (!json.success) throw new Error(json.error);
    copyItems = json.data;
    setCopyBadge(copyItems.filter(c => c.status === 'draft').length);
    box.innerHTML = copyItems.length ? copyItems.map(c => `
      <details class="copy-item" data-copy-id="${c.id}">
        <summary><b>${esc(c.name || '#' + c.id)}</b> <span class="copy-st copy-${c.status}">${COPY_LABEL[c.status] || c.status}</span>${c.in_catalog ? '' : ' <span class="copy-st copy-hidden">SP không còn bán</span>'}</summary>
        <div class="copy-body">
          ${c.path ? `<a href="${esc(c.path)}" target="_blank" rel="noopener" class="help-text">Mở trang sản phẩm ↗</a>` : ''}
          <label class="form-group">Tóm tắt (1–2 câu, hiện trên Google)<input type="text" data-copy-summary maxlength="300" value="${esc(c.summary)}"></label>
          <div class="copy-preview">${c.html}</div>
          <details><summary class="help-text">Sửa chữ (HTML đơn giản)</summary><textarea data-copy-html rows="14">${esc(c.html)}</textarea></details>
          <div class="copy-actions">
            ${c.status !== 'published' ? '<button type="button" class="btn btn-primary" data-copy-save="published">Duyệt &amp; đăng</button>' : '<button type="button" class="btn btn-primary" data-copy-save="published">Lưu thay đổi</button>'}
            ${c.status === 'published' ? '<button type="button" class="btn btn-outline" data-copy-save="hidden">Ẩn khỏi web</button>' : ''}
            ${c.status !== 'draft' ? '' : '<button type="button" class="btn btn-outline" data-copy-save="draft">Lưu nháp</button>'}
          </div>
        </div>
      </details>`).join('') : '<p class="help-text">Chưa có mô tả nào.</p>';
  } catch (e) {
    box.innerHTML = `<p style="color:#ef4444;">${esc(e.message)}</p>`;
  }
}
function setCopyBadge(n) {
  const b = document.getElementById('navBadgeCopy');
  if (b) { b.textContent = n; b.style.display = n ? '' : 'none'; }
}
document.getElementById('copyList')?.addEventListener('click', async e => {
  const btn = e.target.closest('[data-copy-save]');
  if (!btn) return;
  const item = btn.closest('[data-copy-id]');
  const id = item.dataset.copyId;
  const body = { status: btn.dataset.copySave, html: item.querySelector('[data-copy-html]').value, summary: item.querySelector('[data-copy-summary]').value };
  btn.disabled = true;
  try {
    const json = await (await adminFetch(`/api/admin/product-copy/${encodeURIComponent(id)}`, { method: 'POST', body: JSON.stringify(body) })).json();
    if (!json.success) throw new Error(json.error);
    uiAlert(body.status === 'published' ? 'Đã đăng – mô tả hiện trên trang sản phẩm.' : body.status === 'hidden' ? 'Đã ẩn khỏi web.' : 'Đã lưu nháp.');
    loadProductCopy();
  } catch (err) {
    uiAlert('Không lưu được: ' + err.message);
    btn.disabled = false;
  }
});

// ───────────── Đánh giá của khách ─────────────
let reviewFilter = 'pending';
const RV_LABEL = { pending: 'Chờ duyệt', approved: 'Đã duyệt', rejected: 'Đã ẩn', all: 'Tất cả' };
async function loadReviews() {
  const box = document.getElementById('reviewList');
  try {
    const json = await (await adminFetch(`/api/admin/reviews?status=${reviewFilter}`)).json();
    if (!json.success) throw new Error(json.error);
    const c = json.counts || {};
    setReviewBadge(c.pending || 0);
    document.getElementById('reviewPills').innerHTML = ['pending', 'approved', 'rejected', 'all'].map(k =>
      `<button type="button" class="order-pill${reviewFilter === k ? ' active' : ''}" data-rv-filter="${k}">${RV_LABEL[k]} <span>${k === 'all' ? (c.pending || 0) + (c.approved || 0) + (c.rejected || 0) : (c[k] || 0)}</span></button>`).join('');
    box.innerHTML = json.data.length ? json.data.map(r => `
      <div class="rv-admin-item">
        <div class="rv-admin-head"><span class="rv-admin-stars">${'★'.repeat(r.rating)}<span>${'★'.repeat(5 - r.rating)}</span></span>
          <b>${esc(r.name)}</b> · <span>${esc(r.product_name || '')}</span> · <small>Đơn ${esc(r.order_id)} · ${new Date(r.created_at).toLocaleString('vi-VN')}</small></div>
        ${r.comment ? `<p>${esc(r.comment)}</p>` : '<p class="help-text">(không viết nhận xét)</p>'}
        <div class="rv-admin-actions">
          ${r.status !== 'approved' ? `<button type="button" class="btn btn-primary" data-rv-id="${esc(r.id)}" data-rv-status="approved">Duyệt</button>` : ''}
          ${r.status !== 'rejected' ? `<button type="button" class="btn btn-outline" data-rv-id="${esc(r.id)}" data-rv-status="rejected">Ẩn</button>` : ''}
          <span class="help-text">${RV_LABEL[r.status]}</span>
        </div>
      </div>`).join('') : '<p class="help-text">Chưa có đánh giá nào ở mục này.</p>';
  } catch (e) {
    box.innerHTML = `<p style="color:#ef4444;">${esc(e.message)}</p>`;
  }
}
function setReviewBadge(n) {
  const b = document.getElementById('navBadgeReviews');
  if (b) { b.textContent = n; b.style.display = n ? '' : 'none'; }
}
document.getElementById('reviewPills')?.addEventListener('click', e => {
  const b = e.target.closest('[data-rv-filter]');
  if (b) { reviewFilter = b.dataset.rvFilter; loadReviews(); }
});
document.getElementById('reviewList')?.addEventListener('click', async e => {
  const b = e.target.closest('[data-rv-id]');
  if (!b) return;
  b.disabled = true;
  try {
    const json = await (await adminFetch(`/api/admin/reviews/${encodeURIComponent(b.dataset.rvId)}/status`, { method: 'POST', body: JSON.stringify({ status: b.dataset.rvStatus }) })).json();
    if (!json.success) throw new Error(json.error);
    loadReviews();
  } catch (err) {
    uiAlert('Không cập nhật được: ' + err.message);
    b.disabled = false;
  }
});
socket.on('ADMIN_REVIEWS_CHANGED', () => {
  if (document.querySelector('.admin-module-pane[data-module="reviews"]')?.classList.contains('active')) loadReviews();
  else adminFetch('/api/admin/reviews?status=pending').then(r => r.json()).then(j => j.success && setReviewBadge(j.counts.pending || 0)).catch(() => {});
});

async function loadReport() {
  try {
    const json = await (await adminFetch('/api/admin/report?days=30')).json();
    if (!json.success) throw new Error(json.error);
    const r = json.data;
    const card = (label, b) => `<div class="report-box">
      <div class="report-label">${label}</div>
      <div class="report-value">${formatPrice(b.revenue)}</div>
      <div class="report-sub">${b.orders} đơn · ${b.items} SP</div>
      <div class="report-sub">Lãi gộp: <strong style="color:${b.profit >= 0 ? '#10b981' : '#ef4444'};">${formatPrice(b.profit)}</strong></div>
      <div class="report-sub">Ship thu khách: ${formatPrice(b.shipping)}</div>
    </div>`;
    document.getElementById('reportTotals').innerHTML =
      card('Hôm nay', r.totals.today) + card('7 ngày', r.totals.last7) + card('30 ngày', r.totals.last30) + card('Tất cả', r.totals.all);
    const p = r.pipeline;
    document.getElementById('reportPipeline').innerHTML =
      `Đang chờ: <strong>${p.PENDING_PAYMENT}</strong> chờ CK · <strong style="color:#f59e0b;">${p.PAYMENT_REPORTED}</strong> khách báo đã CK · ` +
      `<strong style="color:#10b981;">${p.PAID}</strong> đã nhận tiền chưa đặt kho · <strong>${p.PROCESSING}</strong> đang giao · ${p.COMPLETED} xong · ${p.CANCELLED} huỷ`;
    const max = Math.max(1, ...r.daily.map(d => d.revenue));
    document.getElementById('reportChart').innerHTML = r.daily.map(d =>
      `<div class="report-bar" style="height:${Math.max(2, Math.round(d.revenue / max * 100))}%;" title="${d.day}: ${formatPrice(d.revenue)} · ${d.orders} đơn · lãi ${formatPrice(d.profit)}"></div>`).join('');
    const t = r.totals.last30;
    const notes = ['Tính theo ngày nhận tiền: chuyển khoản đã nhận tiền, COD đã giao xong. Lãi gộp = tiền khách trả − số DropBuy trừ quỹ (hàng + ship thật); đơn chưa đặt kho tạm tính bằng tiền hàng − giá vốn.'];
    if (t.cost_unknown_orders) notes.push(`⚠ ${t.cost_unknown_orders} đơn thiếu giá vốn (${formatPrice(t.cost_unknown_revenue)}) – không tính vào lãi.`);
    if (r.test_orders) notes.push(`Đã loại ${r.test_orders} đơn thử khỏi báo cáo.`);
    if (t.cost_public_orders) notes.push(`⚠ ${t.cost_public_orders} đơn tính vốn theo giá công khai (lúc đặt chưa đăng nhập DropBuy) – lãi thật có thể cao hơn.`);
    document.getElementById('reportNote').innerText = notes.join(' ');
    document.getElementById('reportTop').innerHTML = r.top_products.length
      ? `<table class="orders-table"><thead><tr><th>Sản phẩm</th><th>SL</th><th>Doanh thu</th><th>Lãi</th></tr></thead><tbody>${r.top_products.map(x =>
          `<tr><td>${esc(x.name)}${x.variant_name ? `<br><small>${esc(x.variant_name)}</small>` : ''}</td><td>${x.quantity}</td><td>${formatPrice(x.revenue)}</td><td>${formatPrice(x.profit)}</td></tr>`).join('')}</tbody></table>`
      : '<small style="color:#94a3b8;">Chưa có đơn đã thanh toán.</small>';
  } catch (e) {
    document.getElementById('reportTotals').innerText = 'Lỗi tải báo cáo: ' + e.message;
  }
}

async function loadBackupInfo() {
  try {
    const json = await (await adminFetch('/api/admin/backups')).json();
    const last = json.data?.[0];
    document.getElementById('backupInfo').innerText = last ? `Bản sao lưu gần nhất: ${last.day} (${json.data.length} bản)` : 'Chưa có bản sao lưu';
  } catch (e) {}
}

document.getElementById('backupNowBtn').addEventListener('click', async () => {
  const json = await (await adminFetch('/api/admin/backups', { method: 'POST' })).json();
  uiAlert(json.success ? `Đã sao lưu: ${json.data.files.join(', ')} → data/backups/${json.data.day}` : 'Lỗi: ' + json.error);
  loadBackupInfo();
});

socket.on('ADMIN_ORDER_CHANGED', () => loadReport());
loadReport();
loadFunnel();
adminFetch('/api/admin/product-copy').then(r => r.json()).then(j => j.success && setCopyBadge(j.data.filter(c => c.status === 'draft').length)).catch(() => {});
adminFetch('/api/admin/reviews?status=pending').then(r => r.json()).then(j => j.success && setReviewBadge(j.counts.pending || 0)).catch(() => {});
loadBackupInfo();


// ============================ TỰ ĐẶT ĐƠN DROPBUY ============================
async function loadAutoOrder() {
  try {
    const json = await (await adminFetch('/api/admin/auto-order')).json();
    if (!json.success) throw new Error(json.error);
    const d = json.data;
    const a = d.autoOrder;
    document.getElementById('aoEnabled').checked = a.enabled;
    document.getElementById('aoMaxOrder').value = a.maxOrderSpend;
    document.getElementById('aoMaxDaily').value = a.maxDailySpend;
    document.getElementById('aoMinBalance').value = a.minBalance;
    document.getElementById('aoShipping').value = a.shippingMethod;
    document.getElementById('aoRequireProfit').checked = a.requireProfit;
    document.getElementById('aoLowBalance').value = a.lowBalanceAlert;
    const w = d.watchdog || {};
    const alerts = [...(w.alerts || [])];
    if (w.waiting) alerts.push(`${w.waiting} đơn đang chờ đặt sang DropBuy (sẽ tự đặt khi phiên còn hiệu lực).`);
    const box = document.getElementById('autoOrderAlerts');
    box.style.display = alerts.length ? 'block' : 'none';
    box.innerHTML = alerts.map(x => `<div><i class="fa-solid fa-triangle-exclamation"></i> ${esc(x)}</div>`).join('');
    const saved = d.paymentsSaved || {};
    document.getElementById('payCod').checked = saved.cod?.enabled !== false;
    document.getElementById('payCodMax').value = d.payments.cod.maxTotal;
    const codDepEl = document.getElementById('payCodDeposit');
    if (codDepEl) codDepEl.value = d.payments.cod.depositPercent ?? 5;
    document.getElementById('payBank').checked = saved.bank?.enabled !== false;
    document.getElementById('payBankNote').innerText = d.bankReady ? '' : 'Chưa có số tài khoản – khách sẽ không thấy lựa chọn này.';
    const st = document.getElementById('autoOrderStatus');
    if (d.session) {
      const exp = new Date(d.session.expiresAt);
      const hours = Math.round((exp - Date.now()) / 3600e3);
      st.innerHTML = `<span class="auth-badge badge-connected">✓ ${esc(d.session.username || d.session.name || 'DropBuy')}</span>
        Quỹ khả dụng: <strong style="color:#10b981;">${d.balance?.available != null ? formatPrice(d.balance.available) : '?'}</strong>
        · Hôm nay đã đặt: <strong>${formatPrice(d.spentToday)}</strong>
        · Phiên hết hạn ${exp.toLocaleString('vi-VN')}${hours < 12 ? ' <span style="color:#ef4444;">(sắp hết – đăng nhập lại)</span>' : ''}`;
    } else {
      st.innerHTML = `<span class="auth-badge badge-disconnected">✗ Chưa đăng nhập DropBuy</span> <small style="color:#ef4444;">${esc(d.sessionError || 'Đăng nhập ở mục DropBuy phía trên để tự đặt đơn.')}</small>`;
    }
  } catch (e) {
    document.getElementById('autoOrderStatus').innerText = 'Lỗi: ' + e.message;
  }
}

document.getElementById('saveAutoOrderBtn').addEventListener('click', async () => {
  const enabled = document.getElementById('aoEnabled').checked;
  if (enabled && !await uiConfirm('Bật tự đặt đơn: mỗi đơn hợp lệ sẽ tự trừ quỹ DropBuy của bạn. Tiếp tục?')) return;
  const body = {
    autoOrder: {
      enabled,
      maxOrderSpend: Number(document.getElementById('aoMaxOrder').value),
      maxDailySpend: Number(document.getElementById('aoMaxDaily').value),
      minBalance: Number(document.getElementById('aoMinBalance').value),
      shippingMethod: document.getElementById('aoShipping').value,
      requireProfit: document.getElementById('aoRequireProfit').checked,
      lowBalanceAlert: Number(document.getElementById('aoLowBalance').value)
    },
    payments: {
      cod: {
        enabled: document.getElementById('payCod').checked,
        maxTotal: Number(document.getElementById('payCodMax').value),
        depositPercent: document.getElementById('payCodDeposit') ? Number(document.getElementById('payCodDeposit').value) : 5
      },
      bank: { enabled: document.getElementById('payBank').checked }
    }
  };
  const msg = document.getElementById('autoOrderMsg');
  try {
    const json = await (await adminFetch('/api/admin/auto-order', { method: 'POST', body: JSON.stringify(body) })).json();
    if (!json.success) throw new Error(json.error);
    msg.style.color = '#10b981';
    msg.innerText = `Đã lưu. Tự đặt đơn: ${json.data.autoOrder.enabled ? 'BẬT' : 'tắt'}.`;
    loadAutoOrder();
  } catch (e) {
    msg.style.color = '#ef4444';
    msg.innerText = 'Lỗi: ' + e.message;
  }
});

socket.on('ADMIN_ORDER_CHANGED', () => loadAutoOrder());
loadAutoOrder();


// ==========================================
// KHO TECHMALL.VN & BẢNG GIÁ RIÊNG
// ==========================================
let tmCurrentPage = 1;
let tmSearchTerm = '';

let tmStatusTimer = null;
async function loadTechmallStatus() {
  clearTimeout(tmStatusTimer);
  try {
    const res = await (await adminFetch('/api/admin/techmall/status')).json();
    if (!res.success) return;
    const s = res.data || {};
    const badge = document.getElementById('tmDaemonBadge');
    const text = document.getElementById('tmDaemonText');
    const authBadge = document.getElementById('tmAuthBadge');
    const userInp = document.getElementById('tmLoginUser');
    const passInp = document.getElementById('tmLoginPass');
    const loginBtn = document.getElementById('btnTmLogin');
    const logoutBtn = document.getElementById('btnTmLogout');

    if (badge) {
      if (s.running) {
        badge.className = 'auth-badge badge-warning';
        badge.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> ' + (s.phase === 'images' && s.progress
          ? 'Đang đọc ảnh ' + s.progress.done.toLocaleString('vi-VN') + '/' + s.progress.total.toLocaleString('vi-VN')
          : 'Đang tải danh mục...');
      } else if (s.active) {
        badge.className = 'auth-badge badge-connected';
        badge.innerHTML = '<i class="fa-solid fa-bolt"></i> ' + (s.intervalMinutes || 10) + ' phút / lần';
      } else {
        badge.className = 'auth-badge badge-disconnected';
        badge.innerHTML = '<i class="fa-solid fa-pause"></i> Tạm dừng';
      }
    }

    if (text) {
      const lastOkStr = s.lastOk ? new Date(s.lastOk).toLocaleTimeString('vi-VN') : 'chưa có';
      const nextRunStr = s.nextRun ? new Date(s.nextRun).toLocaleTimeString('vi-VN') : '--:--';
      text.innerHTML = 'Lần đồng bộ gần nhất: <strong>' + lastOkStr + '</strong> (Đổi: <strong>' + (s.lastChanges || 0) + '</strong> SP). Lượt tiếp theo: <strong>' + nextRunStr + '</strong>. Tổng kho: <strong>' + (s.totalProducts || 0).toLocaleString('vi-VN') + '</strong> SP = <strong>' + (s.inStock || 0).toLocaleString('vi-VN') + '</strong> còn hàng + ' + Math.max(0, (s.totalProducts || 0) - (s.inStock || 0)).toLocaleString('vi-VN') + ' hết hàng (không bán). Trong số còn hàng: <strong style="color:#16a34a;">' + (s.sellable || 0).toLocaleString('vi-VN') + '</strong> đang bán trên web' +
        (s.imagesPending ? ', ' + s.imagesPending.toLocaleString('vi-VN') + ' chờ đọc ảnh (tự lên kệ dần mỗi lượt)' : '') + (s.complete === false ? ' (lần quét trước thiếu trang – chưa gỡ SP nào)' : '') + '.' +
        (s.lastError ? ' <span style="color:#ef4444;">Lỗi: ' + esc(s.lastError) + '</span>' : '');
    }

    if (authBadge) {
      if (s.auth?.authenticated) {
        authBadge.className = 'auth-badge badge-connected';
        authBadge.innerHTML = '<i class="fa-solid fa-circle-check"></i> Đã kết nối (' + esc(s.auth.username || 'Đại lý') + ')';
        if (userInp) userInp.value = s.auth.username || '';
        if (loginBtn) loginBtn.style.display = 'none';
        if (logoutBtn) logoutBtn.style.display = 'inline-flex';
      } else {
        authBadge.className = 'auth-badge badge-disconnected';
        authBadge.innerHTML = 'Chưa kết nối';
        if (loginBtn) loginBtn.style.display = 'inline-flex';
        if (logoutBtn) logoutBtn.style.display = 'none';
      }
    }
    if (s.running) tmStatusTimer = setTimeout(() => { loadTechmallStatus(); loadTechmallPricing(); }, 10000);
  } catch (err) {
    console.warn('[Admin] Lỗi load trạng thái TechMall:', err.message);
  }
}

async function loadTechmallPricing() {
  try {
    const res = await (await adminFetch('/api/admin/techmall/pricing')).json();
    if (!res.success) return;
    const { rules = {}, stats = {} } = res.data || {};

    const surchargeInp = document.getElementById('tmSurcharge');
    const markupInp = document.getElementById('tmMarkupPercent');
    const minProfitInp = document.getElementById('tmMinProfit');
    const roundToSel = document.getElementById('tmRoundTo');
    const capChk = document.getElementById('tmCapAtPublic');

    if (surchargeInp) surchargeInp.value = rules.surchargePercent ?? 10;
    if (markupInp) markupInp.value = rules.markupPercent ?? 25;
    if (minProfitInp) minProfitInp.value = rules.minProfit || 0;
    if (roundToSel) roundToSel.value = String(rules.roundTo || 1000);
    if (capChk) capChk.checked = !!rules.capAtPublic;

    const statTot = document.getElementById('tmStatTotal');
    const statSell = document.getElementById('tmStatSellable');
    const statAvg = document.getElementById('tmStatAvgProfit');
    const statWholesale = document.getElementById('tmStatWholesale');

    if (statTot) statTot.textContent = (stats.total || 0).toLocaleString('vi-VN');
    if (statSell) statSell.textContent = (stats.sellable || 0).toLocaleString('vi-VN');
    if (statAvg) statAvg.textContent = formatPrice(stats.avgProfit || 0) + ' / SP';
    if (statWholesale) statWholesale.textContent = (stats.inStock || 0).toLocaleString('vi-VN');
    const waitEl = document.getElementById('tmStatWaiting');
    if (waitEl) waitEl.textContent = (stats.waiting || 0).toLocaleString('vi-VN') + ' SP chờ ảnh';
  } catch (err) {
    console.warn('[Admin] Lỗi load bảng giá TechMall:', err.message);
  }
}

async function loadTechmallBrands() {
  const sel = document.getElementById('tmBrandFilter');
  if (!sel) return;
  try {
    const res = await (await adminFetch('/api/admin/techmall/brands')).json();
    if (!res.success || !Array.isArray(res.data)) return;
    const curVal = sel.value || 'all';
    let opts = '<option value="all">Tất cả thương hiệu (' + res.data.length + ')</option>';
    for (const b of res.data) {
      opts += '<option value="' + esc(b.name) + '">' + esc(b.name) + ' (' + b.total.toLocaleString('vi-VN') + (b.sellable ? ' · ' + b.sellable + ' có ảnh' : '') + ')</option>';
    }
    sel.innerHTML = opts;
    sel.value = curVal;
  } catch (e) {}
}

async function loadTechmallProducts(page = 1, search = '') {
  tmCurrentPage = page;
  tmSearchTerm = search;
  const tbody = document.getElementById('tmProductsTableBody');
  const pageInfo = document.getElementById('tmPageInfo');
  const pagBtns = document.getElementById('tmPaginationBtns');
  if (!tbody) return;

  try {
    const params = new URLSearchParams({ page: String(page), limit: '20', view: document.getElementById('tmViewFilter')?.value || 'selling' });
    const brand = document.getElementById('tmBrandFilter')?.value;
    if (brand && brand !== 'all') params.set('brand', brand);
    if (search) params.set('search', search);

    const res = await (await adminFetch('/api/admin/techmall/products?' + params.toString())).json();
    if (!res.success || !Array.isArray(res.data)) {
      tbody.innerHTML = '<tr><td colspan="7" style="text-align:center; padding:24px; color:#ef4444;">Không thể tải danh sách sản phẩm TechMall</td></tr>';
      return;
    }

    if (res.data.length === 0) {
      tbody.innerHTML = '<tr><td colspan="7" style="text-align:center; padding:32px; color:#94a3b8;"><i class="fa-solid fa-box-open" style="font-size:24px; margin-bottom:8px; display:block;"></i>Chưa có sản phẩm TechMall nào trong kho. Hãy bấm <strong>"Tải Toàn Bộ Kho TechMall"</strong> ở trên để bắt đầu nhập hàng.</td></tr>';
      if (pageInfo) pageInfo.textContent = '0 sản phẩm';
      if (pagBtns) pagBtns.innerHTML = '';
      return;
    }

    let rowsHtml = '';
    for (const p of res.data) {
      const cost = Number(p.cost || p.wholesale_price || 0);
      const price = Number(p.price || 0);
      const profit = price - cost;
      const profitColor = profit > 0 ? '#16a34a' : (profit < 0 ? '#dc2626' : '#64748b');
      const inStockBadge = p.in_stock !== false
        ? '<span class="status-pill status-ready">Còn hàng</span>'
        : '<span class="status-pill status-canceled">Hết hàng</span>';

      rowsHtml += '<tr>' +
        '<td><img src="' + esc(p.image || '/favicon.svg') + '" alt="" style="width:44px; height:44px; object-fit:contain; border-radius:6px; border:1px solid #e2e8f0; background:#f8fafc;" onerror="this.src=\'/favicon.svg\'"></td>' +
        '<td>' +
          '<div style="font-weight:600; color:#0f172a; max-width:320px; line-height:1.35; margin-bottom:2px;">' + (p.brand ? '<span style="display:inline-block; font-size:11px; font-weight:700; background:#f1f5f9; color:#0f172a; border:1px solid #cbd5e1; padding:1px 6px; border-radius:4px; margin-right:4px;">' + esc(p.brand) + '</span>' : '') + esc(p.name) + (p.variant_count > 1 ? ' <span style="display:inline-block; font-size:11px; font-weight:600; background:#e0f2fe; color:#0369a1; padding:1px 6px; border-radius:4px; vertical-align:middle;">' + p.variant_count + ' phân loại</span>' : '') + '</div>' +
          '<div style="font-size:11.5px; color:#64748b;">SKU: <code>' + esc(p.sku || p.id) + '</code> | ID: ' + p.id + '</div>' +
        '</td>' +
        '<td style="font-size:12.5px; color:#475569;">' + esc(p.category_name || 'Phụ kiện') + '</td>' +
        '<td style="text-align:right; font-weight:600; color:#475569;">' + formatPrice(cost) + '</td>' +
        '<td style="text-align:right; font-weight:700; color:#0f172a;">' + formatPrice(price) + '</td>' +
        '<td style="text-align:right; font-weight:700; color:' + profitColor + ';">+' + formatPrice(profit) + '</td>' +
        '<td style="text-align:center;">' + inStockBadge + '</td>' +
      '</tr>';
    }
    tbody.innerHTML = rowsHtml;

    if (pageInfo) {
      pageInfo.textContent = 'Hiển thị ' + ((res.page - 1) * 20 + 1) + ' - ' + Math.min(res.page * 20, res.total) + ' trên tổng số ' + res.total.toLocaleString('vi-VN') + ' SP';
    }

    if (pagBtns) {
      let bHtml = '';
      if (res.page > 1) {
        bHtml += '<button type="button" class="btn btn-outline" style="padding:4px 10px; font-size:12px;" onclick="loadTechmallProducts(' + (res.page - 1) + ', tmSearchTerm)"><i class="fa-solid fa-chevron-left"></i> Trước</button>';
      }
      if (res.page < res.totalPages) {
        bHtml += '<button type="button" class="btn btn-outline" style="padding:4px 10px; font-size:12px;" onclick="loadTechmallProducts(' + (res.page + 1) + ', tmSearchTerm)">Sau <i class="fa-solid fa-chevron-right"></i></button>';
      }
      pagBtns.innerHTML = bHtml;
    }
  } catch (err) {
    tbody.innerHTML = '<tr><td colspan="7" style="text-align:center; padding:24px; color:#ef4444;">Lỗi: ' + esc(err.message) + '</td></tr>';
  }
}

function loadTechmallAll() {
  loadTechmallStatus();
  loadTechmallPricing();
  loadTechmallBrands();
  loadTechmallProducts(1, tmSearchTerm);
}

document.addEventListener('DOMContentLoaded', () => {
  const btnLogin = document.getElementById('btnTmLogin');
  const btnLogout = document.getElementById('btnTmLogout');
  const btnSavePricing = document.getElementById('btnSaveTmPricing');
  const btnSyncNow = document.getElementById('btnTechmallSyncNow');
  const btnCrawlAll = document.getElementById('btnTechmallCrawlAll');
  const btnSearch = document.getElementById('btnTmSearch');
  const searchInp = document.getElementById('tmSearchInput');

  if (btnLogin) {
    btnLogin.addEventListener('click', async () => {
      const u = (document.getElementById('tmLoginUser')?.value || '').trim();
      const p = document.getElementById('tmLoginPass')?.value || '';
      const rem = document.getElementById('tmRemember')?.checked ?? true;
      const msg = document.getElementById('tmAuthMsg');
      if (!u || !p) {
        await uiAlert('Vui lòng nhập tài khoản và mật khẩu TechMall');
        return;
      }
      btnLogin.disabled = true;
      btnLogin.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Đang xác thực với TechMall.vn...';
      try {
        const res = await (await adminFetch('/api/admin/techmall/login', {
          method: 'POST',
          body: JSON.stringify({ username: u, password: p, remember: rem })
        })).json();
        if (!res.success) throw new Error(res.error);
        if (msg) {
          msg.style.display = 'block';
          msg.style.background = '#f0fdf4';
          msg.style.color = '#16a34a';
          msg.innerHTML = '<i class="fa-solid fa-circle-check"></i> ' + esc(res.message);
        }
        await uiAlert(res.message);
        loadTechmallAll();
      } catch (err) {
        if (msg) {
          msg.style.display = 'block';
          msg.style.background = '#fef2f2';
          msg.style.color = '#dc2626';
          msg.innerHTML = '<i class="fa-solid fa-triangle-exclamation"></i> ' + esc(err.message);
        }
        await uiAlert('Đăng nhập TechMall thất bại: ' + err.message);
      } finally {
        btnLogin.disabled = false;
        btnLogin.innerHTML = '<i class="fa-solid fa-arrow-right-to-bracket"></i> Đăng Nhập &amp; Kích Hoạt Giá Sỉ';
      }
    });
  }

  if (btnLogout) {
    btnLogout.addEventListener('click', async () => {
      if (!await uiConfirm('Ngắt kết nối tài khoản TechMall? Sau khi đăng xuất, hệ thống sẽ chuyển sang dùng giá niêm yết bán lẻ.')) return;
      try {
        await adminFetch('/api/admin/techmall/logout', { method: 'POST' });
        await uiAlert('Đã đăng xuất tài khoản TechMall.');
        loadTechmallAll();
      } catch (err) {
        await uiAlert('Lỗi: ' + err.message);
      }
    });
  }

  if (btnSavePricing) {
    btnSavePricing.addEventListener('click', async () => {
      const surchargePercent = Number(document.getElementById('tmSurcharge')?.value || 0);
      const markupPercent = Number(document.getElementById('tmMarkupPercent')?.value || 25);
      const minProfit = Number(document.getElementById('tmMinProfit')?.value || 0);
      const roundTo = Number(document.getElementById('tmRoundTo')?.value || 1000);
      const capAtPublic = !!document.getElementById('tmCapAtPublic')?.checked;

      btnSavePricing.disabled = true;
      btnSavePricing.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Đang áp dụng giá mới cho toàn kho TechMall...';
      try {
        const res = await (await adminFetch('/api/admin/techmall/pricing', {
          method: 'POST',
          body: JSON.stringify({ surchargePercent, markupPercent, minProfit, roundTo, capAtPublic })
        })).json();
        if (!res.success) throw new Error(res.error);
        await uiAlert(res.message);
        loadTechmallPricing();
        loadTechmallProducts(tmCurrentPage, tmSearchTerm);
      } catch (err) {
        await uiAlert('Lỗi lưu bảng giá TechMall: ' + err.message);
      } finally {
        btnSavePricing.disabled = false;
        btnSavePricing.innerHTML = '<i class="fa-solid fa-floppy-disk"></i> Lưu &amp; Cập Nhật Giá TechMall Ngay';
      }
    });
  }

  if (btnSyncNow) {
    btnSyncNow.addEventListener('click', async () => {
      btnSyncNow.disabled = true;
      btnSyncNow.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Đang quét giá & kho 5 phút...';
      try {
        const res = await (await adminFetch('/api/admin/techmall/sync', { method: 'POST' })).json();
        await uiAlert(res.message || 'Đã kích hoạt quét đồng bộ TechMall!');
        setTimeout(() => loadTechmallAll(), 2500);
      } catch (err) {
        await uiAlert('Lỗi: ' + err.message);
      } finally {
        setTimeout(() => {
          btnSyncNow.disabled = false;
          btnSyncNow.innerHTML = '<i class="fa-solid fa-rotate"></i> Đồng Bộ Giá &amp; Tồn Kho Ngay';
        }, 1000);
      }
    });
  }

  if (btnCrawlAll) {
    btnCrawlAll.addEventListener('click', async () => {
      if (!await uiConfirm('Quét lại toàn bộ kho TechMall.vn (khoảng 10.000 sản phẩm)? Chạy nền trên máy chủ khoảng 1–3 phút; SP mới cần thêm vài phút để đọc ảnh.')) return;
      btnCrawlAll.disabled = true;
      btnCrawlAll.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Đang quét toàn kho...';
      try {
        const res = await (await adminFetch('/api/admin/techmall/fetch-all', {
          method: 'POST',
          body: JSON.stringify({ maxPages: 110 })
        })).json();
        await uiAlert(res.message || 'Đã bắt đầu quét toàn bộ kho TechMall trong nền!');
        setTimeout(() => loadTechmallAll(), 4000);
      } catch (err) {
        await uiAlert('Lỗi: ' + err.message);
      } finally {
        setTimeout(() => {
          btnCrawlAll.disabled = false;
          btnCrawlAll.innerHTML = '<i class="fa-solid fa-cloud-arrow-down"></i> Tải Toàn Bộ Kho TechMall';
        }, 2000);
      }
    });
  }

  if (btnSearch && searchInp) {
    btnSearch.addEventListener('click', () => {
      loadTechmallProducts(1, searchInp.value.trim());
    });
    searchInp.addEventListener('keydown', e => {
      if (e.key === 'Enter') {
        e.preventDefault();
        loadTechmallProducts(1, searchInp.value.trim());
      }
    });
  }
});

socket.on('ADMIN_TECHMALL_SYNC', () => {
  loadTechmallStatus();
  loadTechmallPricing();
});

loadTechmallStatus();
loadTechmallPricing();


const spvState = {
  mode: 'shop',
  scope: 'shop',
  selectedProductIds: [],
  selectedProductsCache: {},
  selectedCategories: [],
  allCategories: [],
  allVouchers: [],
  filter: 'all'
};

function selectVoucherMode(mode) {
  spvState.mode = mode;
  document.querySelectorAll('#spvTypeCards .spv-type-card').forEach(c => c.classList.toggle('active', c.dataset.vmode === mode));
  const typeSel = document.getElementById('vType');
  if (mode === 'shipping') {
    spvState.scope = 'shop';
    if (typeSel) typeSel.value = 'shipping';
  } else {
    spvState.scope = mode;
    if (typeSel && typeSel.value === 'shipping') typeSel.value = 'percent';
  }
  const prodBox = document.getElementById('spvProductPicker');
  const catBox = document.getElementById('spvCategoryPicker');
  if (prodBox) prodBox.hidden = spvState.scope !== 'product';
  if (catBox) catBox.hidden = spvState.scope !== 'category';
  if (spvState.scope === 'product') searchVoucherProducts();
  if (spvState.scope === 'category') loadVoucherCategories();
  syncVoucherFormFields();
  updateVoucherLivePreview();
}

function syncVoucherFormFields() {
  const type = document.getElementById('vType')?.value || 'percent';
  const valLbl = document.getElementById('vValueLabel');
  const maxWrap = document.getElementById('vMaxDiscountWrap');
  if (valLbl) {
    valLbl.innerText = type === 'percent' ? 'Mức giảm (%)' : type === 'shipping' ? 'Hỗ trợ phí ship tối đa (đ)' : 'Số tiền giảm cố định (đ)';
  }
  if (maxWrap) maxWrap.style.display = type === 'percent' ? '' : 'none';
}

function generateRandomVoucherCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let suffix = '';
  for (let i = 0; i < 6; i++) suffix += chars[Math.floor(Math.random() * chars.length)];
  const inp = document.getElementById('vCode');
  if (inp) {
    inp.value = 'BESI' + suffix;
    updateVoucherLivePreview();
  }
}

function toLocalDatetimeValue(date) {
  const pad = n => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function setVoucherDurationDays(days) {
  const now = new Date();
  const end = new Date(now.getTime() + days * 86400000);
  const s = document.getElementById('vStartsAt');
  const e = document.getElementById('vExpiresAt');
  if (s && !s.value) s.value = toLocalDatetimeValue(now);
  if (e) e.value = toLocalDatetimeValue(end);
  updateVoucherLivePreview();
}

function clearVoucherDates() {
  const s = document.getElementById('vStartsAt');
  const e = document.getElementById('vExpiresAt');
  if (s) s.value = '';
  if (e) e.value = '';
  updateVoucherLivePreview();
}

function applyVoucherPreset(kind) {
  if (kind === 'pct10') {
    selectVoucherMode('shop');
    document.getElementById('vType').value = 'percent';
    document.getElementById('vValue').value = 10;
    document.getElementById('vMaxDiscount').value = 30000;
    document.getElementById('vMinOrder').value = 199000;
    document.getElementById('vTitle').value = 'Giảm 10% tối đa 30K đơn từ 199K';
    document.getElementById('vNewCustomerOnly').checked = false;
    if (!document.getElementById('vCode').value) document.getElementById('vCode').value = 'BESI10';
  } else if (kind === 'fix20k') {
    selectVoucherMode('shop');
    document.getElementById('vType').value = 'fixed';
    document.getElementById('vValue').value = 20000;
    document.getElementById('vMaxDiscount').value = 0;
    document.getElementById('vMinOrder').value = 149000;
    document.getElementById('vTitle').value = 'Giảm ngay 20K cho đơn từ 149K';
    document.getElementById('vNewCustomerOnly').checked = false;
    if (!document.getElementById('vCode').value) document.getElementById('vCode').value = 'GIAM20K';
  } else if (kind === 'ship15k') {
    selectVoucherMode('shipping');
    document.getElementById('vType').value = 'shipping';
    document.getElementById('vValue').value = 15000;
    document.getElementById('vMaxDiscount').value = 0;
    document.getElementById('vMinOrder').value = 99000;
    document.getElementById('vTitle').value = 'Hỗ trợ ship tối đa 15K đơn từ 99K';
    document.getElementById('vNewCustomerOnly').checked = false;
    if (!document.getElementById('vCode').value) document.getElementById('vCode').value = 'FREESHIP15K';
  } else if (kind === 'new15k') {
    selectVoucherMode('shop');
    document.getElementById('vType').value = 'fixed';
    document.getElementById('vValue').value = 15000;
    document.getElementById('vMaxDiscount').value = 0;
    document.getElementById('vMinOrder').value = 99000;
    document.getElementById('vTitle').value = 'Ưu đãi bạn mới giảm 15K đơn từ 99K';
    document.getElementById('vNewCustomerOnly').checked = true;
    document.getElementById('vPerUserLimit').value = 1;
    if (!document.getElementById('vCode').value) document.getElementById('vCode').value = 'BANMOI15K';
  }
  syncVoucherFormFields();
  updateVoucherLivePreview();
}

function updateVoucherLivePreview() {
  const code = (document.getElementById('vCode')?.value || 'BESI10').trim().toUpperCase() || 'BESI10';
  const type = document.getElementById('vType')?.value || 'percent';
  const val = Math.round(Number(document.getElementById('vValue')?.value) || 0);
  const maxD = Math.round(Number(document.getElementById('vMaxDiscount')?.value) || 0);
  const minO = Math.round(Number(document.getElementById('vMinOrder')?.value) || 0);
  const perUser = Math.round(Number(document.getElementById('vPerUserLimit')?.value) || 0);
  const isNewOnly = !!document.getElementById('vNewCustomerOnly')?.checked;
  const isPub = !!document.getElementById('vPublicHint')?.checked;
  const exp = document.getElementById('vExpiresAt')?.value || '';

  const leftEl = document.getElementById('spvPrevLeft');
  const badgeEl = document.getElementById('spvPrevBadge');
  const titleEl = document.getElementById('spvPrevTitle');
  const condEl = document.getElementById('spvPrevCond');
  const codeEl = document.getElementById('spvPrevCode');
  const metaEl = document.getElementById('spvPrevMeta');
  if (!badgeEl) return;

  if (leftEl) leftEl.classList.toggle('is-ship', type === 'shipping');
  badgeEl.innerText = type === 'percent'
    ? `GIẢM ${val || 10}%`
    : type === 'shipping'
      ? `FREESHIP ${val ? formatPrice(val) : '15K'}`
      : `GIẢM ${val ? formatPrice(val) : '20K'}`;

  const customTitle = (document.getElementById('vTitle')?.value || '').trim();
  const autoTitle = type === 'percent'
    ? `Giảm ${val || 10}%${maxD > 0 ? ` tối đa ${formatPrice(maxD)}` : ''}`
    : type === 'shipping'
      ? `Hỗ trợ phí ship tối đa ${formatPrice(val || 15000)}`
      : `Giảm ngay ${formatPrice(val || 20000)}`;
  if (titleEl) titleEl.innerText = customTitle || autoTitle;

  const scopeLbl = spvState.scope === 'product'
    ? `${spvState.selectedProductIds.length} sản phẩm chọn`
    : spvState.scope === 'category'
      ? `${spvState.selectedCategories.length} ngành hàng`
      : 'Toàn Shop';
  if (condEl) condEl.innerText = `Đơn tối thiểu ${minO > 0 ? formatPrice(minO) : '0đ'} · ${scopeLbl}`;
  if (codeEl) codeEl.innerText = code;

  if (metaEl) {
    const lines = [
      `• Phạm vi: ${scopeLbl}${isNewOnly ? ' (Chỉ khách mới)' : ''}`,
      `• Giới hạn mỗi khách: ${perUser > 0 ? `${perUser} lần/SĐT` : 'Không giới hạn'}`,
      `• Hạn dùng: ${exp ? new Date(exp).toLocaleString('vi-VN') : 'Không giới hạn'}`,
      `• Hiển thị: ${isPub ? 'Công khai tại gian hàng & ô đặt hàng' : 'Mã riêng (chỉ người có mã mới nhập được)'}`
    ];
    metaEl.innerHTML = lines.map(esc).join('<br>');
  }
}

async function loadVoucherCategories() {
  const wrap = document.getElementById('spvCatPills');
  if (!wrap) return;
  if (!spvState.allCategories.length) {
    try {
      const res = await fetch('/api/categories');
      const json = await res.json();
      spvState.allCategories = (json.success && Array.isArray(json.data) ? json.data : []).map(c => c.name || c).filter(Boolean);
    } catch (e) {
      wrap.innerText = 'Không tải được danh mục.';
      return;
    }
  }
  const sel = new Set(spvState.selectedCategories);
  wrap.innerHTML = spvState.allCategories.map(cat =>
    `<button type="button" class="spv-cat-chip ${sel.has(cat) ? 'selected' : ''}" onclick="toggleVoucherCat('${esc(cat).replace(/'/g, '&#39;')}')">${sel.has(cat) ? '<i class="fa-solid fa-check"></i> ' : ''}${esc(cat)}</button>`
  ).join('');
}

function toggleVoucherCat(cat) {
  if (spvState.selectedCategories.includes(cat)) {
    spvState.selectedCategories = spvState.selectedCategories.filter(c => c !== cat);
  } else {
    spvState.selectedCategories.push(cat);
  }
  loadVoucherCategories();
  updateVoucherLivePreview();
}

async function searchVoucherProducts() {
  const resEl = document.getElementById('spvProdResults');
  if (!resEl) return;
  const q = (document.getElementById('spvProdSearch')?.value || '').trim();
  try {
    const res = await adminFetch(`/api/admin/vouchers/catalog-lookup?q=${encodeURIComponent(q)}`);
    const json = await res.json();
    const list = json.success && Array.isArray(json.data) ? json.data : [];
    const sel = new Set(spvState.selectedProductIds);
    for (const p of list) spvState.selectedProductsCache[p.id] = p;
    resEl.innerHTML = list.length
      ? list.map(p => `
        <button type="button" class="spv-prod-opt ${sel.has(p.id) ? 'selected' : ''}" onclick="toggleVoucherProd(${Number(p.id)})">
          <img src="${esc(p.image)}" alt="">
          <span><strong>${sel.has(p.id) ? '✓ ' : ''}#${p.id}</strong> ${esc(p.name)}</span>
        </button>`).join('')
      : '<div style="font-size:12px; color:#64748b;">Không thấy sản phẩm phù hợp.</div>';
    renderSelectedVoucherProducts();
  } catch (e) {
    resEl.innerHTML = `<div style="color:#dc2626; font-size:12px;">${esc(e.message)}</div>`;
  }
}

function renderSelectedVoucherProducts() {
  const wrap = document.getElementById('spvSelectedProducts');
  if (!wrap) return;
  wrap.innerHTML = spvState.selectedProductIds.map(id => {
    const p = spvState.selectedProductsCache[id];
    const lbl = p ? `#${id} ${p.name.slice(0, 26)}` : `#${id}`;
    return `<span class="spv-sel-tag">${esc(lbl)} <button type="button" onclick="toggleVoucherProd(${id})">&times;</button></span>`;
  }).join('');
}

function toggleVoucherProd(id) {
  id = Number(id);
  if (spvState.selectedProductIds.includes(id)) {
    spvState.selectedProductIds = spvState.selectedProductIds.filter(x => x !== id);
  } else {
    spvState.selectedProductIds.push(id);
  }
  searchVoucherProducts();
  updateVoucherLivePreview();
}

function resetVoucherForm() {
  document.getElementById('voucherAdminForm')?.reset();
  spvState.selectedProductIds = [];
  spvState.selectedCategories = [];
  document.getElementById('vPublicHint').checked = true;
  document.getElementById('vMaxUses').value = 100;
  document.getElementById('vPerUserLimit').value = 1;
  selectVoucherMode('shop');
  const msg = document.getElementById('voucherAdminMsg');
  if (msg) msg.innerText = '';
}

function setVoucherFilter(f) {
  spvState.filter = f;
  document.querySelectorAll('#spvFilterTabs .spv-ftab').forEach(b => b.classList.toggle('active', b.dataset.vfilter === f));
  renderVouchersTable();
}

function renderVouchersTable() {
  const tbody = document.getElementById('vouchersTableBody');
  if (!tbody) return;
  const filtered = spvState.allVouchers.filter(v => {
    if (spvState.filter === 'all') return true;
    if (spvState.filter === 'ended') return ['expired', 'exhausted', 'disabled'].includes(v.status);
    return v.status === spvState.filter;
  });
  if (!filtered.length) {
    tbody.innerHTML = '<tr><td colspan="7" style="text-align:center; padding:24px; color:#94a3b8;">Không có mã giảm giá nào trong mục này.</td></tr>';
    return;
  }
  const statusBadge = {
    active: '<span class="status-pill completed">Đang diễn ra</span>',
    upcoming: '<span class="status-pill pending">Sắp diễn ra</span>',
    expired: '<span class="status-pill cancelled">Hết hạn</span>',
    exhausted: '<span class="status-pill cancelled">Hết lượt</span>',
    disabled: '<span class="status-pill cancelled">Tạm ngưng</span>'
  };
  const scopeMap = { shop: 'Toàn Shop', product: 'Theo SP', category: 'Ngành hàng' };
  tbody.innerHTML = filtered.map(v => {
    const valText = v.type === 'percent'
      ? `Giảm ${v.value}%${v.max_discount ? ` (tối đa ${formatPrice(v.max_discount)})` : ''}`
      : v.type === 'shipping'
        ? `Freeship tối đa ${formatPrice(v.value)}`
        : `Giảm ${formatPrice(v.value)}`;
    const minText = v.min_order > 0 ? `Đơn từ ${formatPrice(v.min_order)}` : 'Mọi đơn';
    const maxUses = Number(v.max_uses) || 0;
    const used = Number(v.used_count) || 0;
    const pctBar = maxUses > 0 ? Math.min(100, Math.round((used / maxUses) * 100)) : 0;
    const timeTxt = [
      v.starts_at ? `Từ: ${new Date(v.starts_at).toLocaleString('vi-VN')}` : '',
      v.expires_at ? `Đến: ${new Date(v.expires_at).toLocaleString('vi-VN')}` : 'Không hết hạn'
    ].filter(Boolean).join('<br>');
    return `
      <tr>
        <td>
          <div style="display:flex; align-items:center; gap:6px;">
            <strong style="letter-spacing:.04em; color:#ee4d2d;">${esc(v.code)}</strong>
            <button type="button" class="btn btn-outline btn-sm" style="padding:2px 6px; font-size:11px;" onclick="copyVoucherCodeAdmin('${esc(v.code)}')" title="Sao chép mã"><i class="fa-regular fa-copy"></i></button>
          </div>
          <div style="font-size:12px; color:#475569; margin-top:2px;">${esc(v.title || '')}</div>
        </td>
        <td>
          <div><span class="status-pill confirmed" style="font-size:11px;">${esc(scopeMap[v.scope] || 'Toàn Shop')}</span> <strong>${esc(valText)}</strong></div>
          <div style="font-size:12px; color:#64748b; margin-top:2px;">${esc(minText)}${v.new_customer_only ? ' · Chỉ khách mới' : ''}</div>
        </td>
        <td>
          <div><strong>${used}</strong> / ${maxUses > 0 ? maxUses : '∞'}${v.per_user_limit > 0 ? ` <small style="color:#64748b;">(${v.per_user_limit}/SĐT)</small>` : ''}</div>
          ${maxUses > 0 ? `<div class="spv-progress"><span style="width:${pctBar}%"></span></div>` : ''}
          ${Number(v.total_discount_given) > 0 ? `<div style="font-size:11px; color:#059669; margin-top:2px;">Đã giảm: ${formatPrice(v.total_discount_given)}</div>` : ''}
        </td>
        <td style="font-size:12px;">${timeTxt}</td>
        <td>${v.public_hint ? '<span class="status-pill confirmed">Hiển thị nhiều nơi</span>' : '<span class="status-pill pending">Mã riêng</span>'}</td>
        <td>${statusBadge[v.status] || statusBadge.disabled}</td>
        <td style="white-space:nowrap;">
          <button type="button" class="btn btn-outline btn-sm" onclick="editVoucherAdmin('${esc(v.code)}')">Sửa</button>
          <button type="button" class="btn btn-outline btn-sm" onclick="toggleVoucherAdmin('${esc(v.code)}', ${!v.active})">${v.active ? 'Tạm ngưng' : 'Bật'}</button>
          <button type="button" class="btn btn-outline btn-sm" style="color:#dc2626; border-color:#fecaca;" onclick="deleteVoucherAdmin('${esc(v.code)}')">Xoá</button>
        </td>
      </tr>`;
  }).join('');
}

async function copyVoucherCodeAdmin(code) {
  try { await navigator.clipboard.writeText(code); uiAlert(`Đã sao chép mã: ${code}`); } catch (e) {}
}

function editVoucherAdmin(code) {
  const v = spvState.allVouchers.find(x => x.code === code);
  if (!v) return;
  spvState.selectedProductIds = Array.isArray(v.product_ids) ? [...v.product_ids] : [];
  spvState.selectedCategories = Array.isArray(v.categories) ? [...v.categories] : [];
  selectVoucherMode(v.type === 'shipping' ? 'shipping' : (v.scope || 'shop'));
  document.getElementById('vCode').value = v.code;
  document.getElementById('vTitle').value = v.title || '';
  document.getElementById('vType').value = v.type || 'fixed';
  document.getElementById('vValue').value = v.value || 0;
  document.getElementById('vMaxDiscount').value = v.max_discount || 0;
  document.getElementById('vMinOrder').value = v.min_order || 0;
  document.getElementById('vMaxUses').value = v.max_uses || 0;
  document.getElementById('vPerUserLimit').value = v.per_user_limit || 0;
  document.getElementById('vStartsAt').value = v.starts_at ? String(v.starts_at).slice(0, 16) : '';
  document.getElementById('vExpiresAt').value = v.expires_at ? (String(v.expires_at).length === 10 ? `${v.expires_at}T23:59` : String(v.expires_at).slice(0, 16)) : '';
  document.getElementById('vPublicHint').checked = !!v.public_hint;
  document.getElementById('vNewCustomerOnly').checked = !!v.new_customer_only;
  syncVoucherFormFields();
  updateVoucherLivePreview();
  document.getElementById('voucherAdminForm')?.scrollIntoView({ behavior: 'smooth' });
}

async function loadVouchers() {
  const tbody = document.getElementById('vouchersTableBody');
  if (!tbody) return;
  try {
    const res = await adminFetch('/api/admin/vouchers');
    const json = await res.json();
    const list = json.success && Array.isArray(json.data) ? json.data : [];
    spvState.allVouchers = list;
    const activeCnt = list.filter(v => v.status === 'active').length;
    const upCnt = list.filter(v => v.status === 'upcoming').length;
    const usedSum = list.reduce((s, v) => s + (Number(v.used_count) || 0), 0);
    const discSum = list.reduce((s, v) => s + (Number(v.total_discount_given) || 0), 0);
    const sA = document.getElementById('spvStatActive');
    const sU = document.getElementById('spvStatUpcoming');
    const sUs = document.getElementById('spvStatUsed');
    const sD = document.getElementById('spvStatDiscounted');
    if (sA) sA.innerText = activeCnt;
    if (sU) sU.innerText = upCnt;
    if (sUs) sUs.innerText = usedSum;
    if (sD) sD.innerText = formatPrice(discSum);
    renderVouchersTable();
  } catch (e) {
    tbody.innerHTML = `<tr><td colspan="7" style="text-align:center; color:#dc2626;">${esc(e.message)}</td></tr>`;
  }
}

async function saveVoucherAdmin(e) {
  e.preventDefault();
  const msg = document.getElementById('voucherAdminMsg');
  const type = document.getElementById('vType').value;
  const payload = {
    code: document.getElementById('vCode').value.trim().toUpperCase(),
    title: document.getElementById('vTitle').value.trim(),
    scope: type === 'shipping' ? 'shop' : spvState.scope,
    type,
    value: Number(document.getElementById('vValue').value) || 0,
    max_discount: Number(document.getElementById('vMaxDiscount').value) || 0,
    min_order: Number(document.getElementById('vMinOrder').value) || 0,
    max_uses: Number(document.getElementById('vMaxUses').value) || 0,
    per_user_limit: Number(document.getElementById('vPerUserLimit').value) || 0,
    product_ids: spvState.scope === 'product' ? spvState.selectedProductIds : [],
    categories: spvState.scope === 'category' ? spvState.selectedCategories : [],
    starts_at: document.getElementById('vStartsAt').value || null,
    expires_at: document.getElementById('vExpiresAt').value || null,
    public_hint: document.getElementById('vPublicHint').checked,
    new_customer_only: document.getElementById('vNewCustomerOnly').checked,
    active: true
  };
  try {
    const res = await adminFetch('/api/admin/vouchers', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const json = await res.json();
    if (!json.success) {
      if (msg) { msg.style.color = '#dc2626'; msg.innerText = json.error; }
      return;
    }
    if (msg) { msg.style.color = '#059669'; msg.innerText = json.message || 'Đã lưu!'; }
    resetVoucherForm();
    loadVouchers();
  } catch (err) {
    if (msg) { msg.style.color = '#dc2626'; msg.innerText = err.message; }
  }
}

document.addEventListener('DOMContentLoaded', () => {
  ['vCode', 'vTitle', 'vType', 'vValue', 'vMaxDiscount', 'vMinOrder', 'vMaxUses', 'vPerUserLimit', 'vStartsAt', 'vExpiresAt', 'vPublicHint', 'vNewCustomerOnly'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.addEventListener('input', () => { syncVoucherFormFields(); updateVoucherLivePreview(); });
    if (el) el.addEventListener('change', () => { syncVoucherFormFields(); updateVoucherLivePreview(); });
  });
  document.getElementById('spvProdSearch')?.addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); searchVoucherProducts(); }
  });
  syncVoucherFormFields();
  updateVoucherLivePreview();
});

async function toggleVoucherAdmin(code, active) {
  await adminFetch(`/api/admin/vouchers/${encodeURIComponent(code)}/toggle`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ active })
  });
  loadVouchers();
}

async function deleteVoucherAdmin(code) {
  if (!await uiConfirm(`Xoá mã giảm giá "${code}"?`)) return;
  await adminFetch(`/api/admin/vouchers/${encodeURIComponent(code)}`, { method: 'DELETE' });
  loadVouchers();
}

async function loadGoogleShopping(refresh = false) {
  try {
    const res = await adminFetch(`/api/admin/google-shopping${refresh ? '?refresh=1' : ''}`);
    const json = await res.json();
    if (!json.success || !json.data) throw new Error(json.error || 'Không tải được dữ liệu Google Shopping');
    const d = json.data;
    const urlEl = document.getElementById('gmcFeedUrl');
    const openEl = document.getElementById('gmcFeedOpenLink');
    if (urlEl) urlEl.value = d.feedUrl || '';
    if (openEl && d.feedUrl) openEl.href = d.feedUrl;

    const st = d.stats || {};
    document.getElementById('gmcStatItems').innerText = (st.exportedItems || 0).toLocaleString('vi-VN');
    document.getElementById('gmcStatProducts').innerText = (st.exportedProducts || 0).toLocaleString('vi-VN');
    document.getElementById('gmcStatBrands').innerText = (st.withBrand || 0).toLocaleString('vi-VN');
    const skipped = (st.skippedOutOfStock || 0) + (st.skippedNoImage || 0) + (st.skippedRestricted || 0) + (st.skippedLowPrice || 0);
    document.getElementById('gmcStatSkipped').innerText = skipped.toLocaleString('vi-VN');

    const t = d.tracking || {};
    const s = d.settings || {};
    document.getElementById('gmcVerifyCode').value = t.googleSiteVerification || '';
    document.getElementById('gmcGa4Id').value = t.ga4Id || '';
    document.getElementById('gmcAdsConvLabel').value = t.googleAdsConvLabel || '';
    document.getElementById('gmcMinPrice').value = s.minPrice || 0;
    document.getElementById('gmcLimit').value = s.limit || 10000;
    document.getElementById('gmcExcludeRestricted').checked = s.excludeRestricted !== false;
    document.getElementById('gmcIncludeOos').checked = !!s.includeOutOfStock;

    const clEl = document.getElementById('gmcChecklist');
    if (clEl) {
      clEl.innerHTML = (d.checklist || []).map(item => `
        <div style="padding:10px 12px; border-radius:10px; border:1px solid ${item.ok ? '#bbf7d0' : '#fed7aa'}; background:${item.ok ? '#f0fdf4' : '#fff7ed'};">
          <div style="font-weight:700; font-size:13px; color:${item.ok ? '#166534' : '#9a3412'};">
            <i class="fa-solid ${item.ok ? 'fa-circle-check' : 'fa-triangle-exclamation'}"></i> ${esc(item.label)}
          </div>
          <div style="font-size:12px; color:#475569; margin-top:3px;">${esc(item.detail)}</div>
        </div>`).join('');
    }

    const sb = document.getElementById('gmcSampleBody');
    if (sb) {
      const sample = d.sample || [];
      sb.innerHTML = sample.length ? sample.map(it => `
        <tr>
          <td><strong>${esc(it.id)}</strong>${it.item_group_id ? `<div style="font-size:11px; color:#64748b;">Nhóm: ${esc(it.item_group_id)}</div>` : ''}</td>
          <td><div><strong>${esc(it.title)}</strong></div><div style="font-size:11.5px; color:#64748b;">${esc(it.product_type)}</div></td>
          <td>${it.brand ? `<span class="status-pill confirmed">${esc(it.brand)}</span>` : '<span class="status-pill pending">Không hãng (identifier=no)</span>'}</td>
          <td style="white-space:nowrap;">
            <strong>${formatPrice(it.sale_price || it.price)}</strong>${it.sale_price ? ` <del style="color:#94a3b8; font-size:11.5px;">${formatPrice(it.price)}</del>` : ''}
            <div style="font-size:11.5px; color:#64748b;">Ship VN: ${formatPrice(it.shipping_price)}</div>
          </td>
          <td><span class="status-pill completed">${esc(it.custom_label_0 || '')}</span></td>
        </tr>`).join('') : '<tr><td colspan="5" style="text-align:center; padding:20px; color:#94a3b8;">Chưa có sản phẩm phù hợp bộ lọc Feed.</td></tr>';
    }
  } catch (e) {
    uiAlert('Không tải được Google Shopping: ' + e.message);
  }
}

async function saveGoogleShopping(ev) {
  ev.preventDefault();
  const btn = document.getElementById('gmcSaveBtn');
  const msg = document.getElementById('gmcSaveMsg');
  if (btn) btn.disabled = true;
  try {
    const res = await adminFetch('/api/admin/google-shopping', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        googleSiteVerification: document.getElementById('gmcVerifyCode').value.trim(),
        ga4Id: document.getElementById('gmcGa4Id').value.trim(),
        googleAdsConvLabel: document.getElementById('gmcAdsConvLabel').value.trim(),
        minPrice: Number(document.getElementById('gmcMinPrice').value) || 0,
        limit: Number(document.getElementById('gmcLimit').value) || 10000,
        excludeRestricted: document.getElementById('gmcExcludeRestricted').checked,
        includeOutOfStock: document.getElementById('gmcIncludeOos').checked
      })
    });
    const json = await res.json();
    if (!json.success) {
      if (msg) { msg.style.color = '#dc2626'; msg.innerText = json.error; }
      return;
    }
    if (msg) { msg.style.color = '#059669'; msg.innerText = json.message || 'Đã lưu!'; }
    loadGoogleShopping(true);
  } catch (e) {
    if (msg) { msg.style.color = '#dc2626'; msg.innerText = e.message; }
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function copyGmcFeedUrl() {
  const val = document.getElementById('gmcFeedUrl')?.value || '';
  if (!val) return;
  try { await navigator.clipboard.writeText(val); uiAlert('Đã sao chép Link Feed: ' + val); } catch (e) {}
}

async function restartServer() {
  if (!confirm('Bạn có chắc chắn muốn khởi động lại dịch vụ Store?\nHệ thống sẽ nạp lại toàn bộ mã nguồn mới nhất và sẵn sàng sau ~5 giây.')) return;
  try {
    const res = await fetch('/api/admin/restart', { method: 'POST' });
    const data = await res.json();
    alert(data.message || 'Đang khởi động lại cửa hàng...');
  } catch (e) {
    alert('Đã gửi yêu cầu khởi động lại.');
  }
  setTimeout(() => {
    location.reload();
  }, 6000);
}
